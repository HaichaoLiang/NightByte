/**
 * ArenAI - Web Server
 * Express API + Vue static frontend
 * Supports multiple game plugins via /games/
 */

import express, { Router } from 'express';
import { EventEmitter } from 'events';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import * as db from './db.js';
import { runGame, pauseGame, resumeGame, stopGame, listRunningGames } from '../core/game-runner.js';
import { invalidateProvider, setKeyLookup } from '../core/llm-client.js';
import { getGameSessions } from '../core/session-manager.js';
import * as elo from './elo.js';
import { getTokenStats, getTokenGameTypes } from './token-stats.js';

// Wire DB key lookup into LLM client
setKeyLookup((providerId) => db.getProviderWithKey(providerId), db.resolveModel);

// Game plugins
import * as secretDictator from '../games/secret-dictator/index.js';
import * as avalon from '../games/avalon/index.js';
import * as werewolf from '../games/werewolf/index.js';
import * as twoRooms from '../games/two-rooms/index.js';
import * as undercover from '../games/undercover/index.js';

const GAME_PLUGINS = {
  [avalon.id]: avalon,
  [werewolf.id]: werewolf,
  [twoRooms.id]: twoRooms,
  [undercover.id]: undercover,
  [secretDictator.id]: secretDictator,
};

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8085;

const app = express();
const api = Router();

app.use(express.json());

// Active game streams: gameId -> { emitter, events[], game }
const activeGames = new Map();

function checkpoint(game) {
  try {
    db.saveGame(game);
    return true;
  } catch (err) {
    console.error('[recording] 对局写入失败', game.id, err.message);
    return false;
  }
}

function completionData(game) {
  const tokens = game.tokenUsage || {};
  return {
    id: game.id,
    status: game.errorStatus ? 'error' : 'finished',
    gameType: game.gameType,
    winner: game.winner,
    winReason: game.winReason,
    rounds: game.round,
    players: game.players.map(p => ({ name: p.name, alive: p.alive, role: p.role, party: p.party, team: p.team, model: p.model, word: p.word })),
    tokensInput: tokens.input,
    tokensOutput: tokens.output,
    tokensCacheRead: tokens.cacheRead || 0,
    tokensCacheWrite: tokens.cacheWrite || 0,
    tokensTotalSent: tokens.totalSent || 0,
    apiCalls: tokens.calls,
    providerError: game.providerError,
  };
}

function attachRecording(entry, game) {
  entry.gameRef = game;
  if (game.gameType !== 'werewolf' && game.gameType !== 'avalon') return;
  try {
    entry.opening = elo.getRecordingForm(game.id, game.players, {created_at:game.createdAt,game_type:game.gameType});
  } catch (error) {
    console.error('[recording] 无法载入赛前战绩', game.id, error.message);
  }
}

function finishRecording(entry, game, interval, error) {
  clearInterval(interval);
  if (!game) {
    console.error('[recording] 对局初始化失败', error?.message);
    return;
  }
  if (error) {
    console.error('[recording] 对局异常', game.id, error.message);
    game.errorStatus = true;
  }
  game.finishedAt ??= new Date().toISOString();
  const done = completionData(game);
  if (!checkpoint(game)) {
    done.saveError = '对局写入数据库失败。回放和会话暂存在内存中，请在重启服务前重试保存。';
  }
  entry.finished = true;
  entry.doneData = done;
  entry.emitter.emit('done', done);
  if (done.saveError) return;
  if (entry.stopped) activeGames.delete(game.id);
  else setTimeout(() => activeGames.delete(game.id), 5 * 60 * 1000).unref();
}

function unsavedRecording(id) {
  const entry = activeGames.get(id);
  if (!entry?.doneData?.saveError) return null;
  const { gameRef:game, doneData:done } = entry;
  return {
    id, game_type:game.gameType, model:game.model, player_count:game.players.length,
    created_at:game.createdAt, finished_at:game.finishedAt, rounds:game.round, players:done.players, winner:game.winner,
    win_reason:game.winReason, status:done.status, saveError:done.saveError,
    tokens_input:done.tokensInput, tokens_output:done.tokensOutput, api_calls:done.apiCalls,
    tokens_cache_read:done.tokensCacheRead, tokens_cache_write:done.tokensCacheWrite,
    tokens_total_sent:done.tokensTotalSent,
  };
}


// --- API Routes ---

api.get('/gametypes', (req, res) => {
  res.json(Object.values(GAME_PLUGINS).map(g => ({
    id: g.id,
    name: g.name,
    description: g.description,
    defaultConfig: g.defaultConfig,
  })));
});

api.get('/token-estimates', (req, res) => {
  try {
  // Average tokens per game type, per model (from finished games)
  const rawDb = db.getDb();
  const games = rawDb.prepare(`
    SELECT game_type, players, session_stats,
           tokens_input, tokens_output,
           tokens_cache_read, tokens_cache_write
    FROM games WHERE status = 'finished'
  `).all();

  // Accumulate: { gameType -> { model -> { totalTokens, count } } }
  const acc = {};
  for (const g of games) {
    const gt = g.game_type;
    if (!acc[gt]) acc[gt] = {};
    const players = JSON.parse(g.players || '[]');
    const sessionStats = g.session_stats ? JSON.parse(g.session_stats) : null;

    if (sessionStats) {
      for (const [key, stats] of Object.entries(sessionStats)) {
        if (!stats.tokens) continue;
        const match = key.match(/^player:(\d+):/);
        if (!match) continue;
        const player = players[parseInt(match[1])];
        if (!player?.model) continue;
        const model = player.model;
        if (!acc[gt][model]) acc[gt][model] = { total: 0, input: 0, output: 0, count: 0 };
        const t = stats.tokens;
        acc[gt][model].input += (t.input || 0);
        acc[gt][model].output += (t.output || 0);
        acc[gt][model].total += (t.input || 0) + (t.output || 0);
      }
      // Count once per model per game
      const seen = new Set();
      for (const p of players) {
        if (p.model && !seen.has(p.model)) {
          seen.add(p.model);
          if (acc[gt][p.model]) acc[gt][p.model].count++;
        }
      }
    } else if (g.tokens_input || g.tokens_output) {
      const modelCounts = {};
      for (const p of players) {
        if (p.model) modelCounts[p.model] = (modelCounts[p.model] || 0) + 1;
      }
      const totalP = Object.values(modelCounts).reduce((a, b) => a + b, 0);
      for (const [model, cnt] of Object.entries(modelCounts)) {
        if (!acc[gt][model]) acc[gt][model] = { total: 0, input: 0, output: 0, count: 0 };
        const ratio = cnt / totalP;
        acc[gt][model].input += Math.round((g.tokens_input || 0) * ratio);
        acc[gt][model].output += Math.round((g.tokens_output || 0) * ratio);
        acc[gt][model].total += Math.round(((g.tokens_input || 0) + (g.tokens_output || 0)) * ratio);
        acc[gt][model].count++;
      }
    }
  }

  // Format: { gameType: { model: { avgTotal, avgInput, avgOutput, gamesPlayed } } }
  const result = {};
  for (const [gt, models] of Object.entries(acc)) {
    result[gt] = {};
    for (const [model, data] of Object.entries(models)) {
      if (data.count === 0) continue;
      result[gt][model] = {
        avgTotal: Math.round(data.total / data.count),
        avgInput: Math.round(data.input / data.count),
        avgOutput: Math.round(data.output / data.count),
        gamesPlayed: data.count,
      };
    }
  }
  res.json(result);
  } catch (err) {
    console.error('token-estimates error:', err);
    res.status(500).json({ error: err.message });
  }
});

api.get('/elo', (req, res) => {
  const excludeModels = req.query.excludeModels ? req.query.excludeModels.split(',') : [];
  res.json(elo.getEloRankings({ excludeModels }));
});
api.get('/elo/:model', (req, res) => res.json(elo.getEloHistory(decodeURIComponent(req.params.model))));
api.get('/stats', (req, res) => {
  const excludeModels = req.query.excludeModels ? req.query.excludeModels.split(',') : [];
  res.json(db.getStats(req.query.gameType, { excludeModels }));
});

api.get('/token-stats', (req, res) => {
  const excludeModels = req.query.excludeModels ? req.query.excludeModels.split(',') : [];
  const gameTypes = getTokenGameTypes({ excludeModels });
  const all = getTokenStats(null, { excludeModels });
  const byGame = {};
  for (const gt of gameTypes) {
    byGame[gt] = getTokenStats(gt, { excludeModels });
  }
  res.json({ ...all, byGame, gameTypes });
});

api.get('/status', (req, res) => {
  const running = listRunningGames();
  res.json({
    running: running.length,
    games: running,
    dbGames: db.listGames(1).length > 0,
  });
});

api.get('/games', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 100, 1000);
  const offset = parseInt(req.query.offset) || 0;
  const rows = db.listGames(limit, offset).map(row => unsavedRecording(row.id) || row);
  if (offset === 0) {
    // Even the initial insert may have failed, leaving no row to open.
    for (const [id,entry] of activeGames) {
      if (entry.doneData?.saveError && !rows.some(row => row.id === id)) rows.unshift(unsavedRecording(id));
    }
  }
  res.json(rows);
});

api.get('/games/:id', (req, res) => {
  const game = unsavedRecording(req.params.id) || db.getGame(req.params.id);
  if (game?.saveError) game.session_stats = activeGames.get(req.params.id).gameRef.sessionStats;
  if (!game) return res.status(404).json({ error: '找不到对局' });
  res.json(game);
});

api.get('/games/:id/form', (req, res) => {
  const entry = activeGames.get(req.params.id);
  const opening = entry?.opening;
  if (opening && !entry.finished) return res.json(opening);
  const game = unsavedRecording(req.params.id) || db.getGame(req.params.id);
  if (!['werewolf','avalon'].includes(game?.game_type)) return res.status(404).json({error:'找不到对局战绩'});
  const scores = elo.getRecordingForm(game.id, game.players, game);
  if (opening) {
    for (const [id, row] of Object.entries(scores)) {
      if (opening[id]) Object.assign(row, {rating:opening[id].rating, form:opening[id].form});
    }
  }
  res.json(scores);
});

api.get('/games/:id/logs', (req, res) => {
  const entry = activeGames.get(req.params.id);
  const logs = entry?.doneData?.saveError
    ? entry.events.map((event, _seq) => ({...event, _seq}))
    : db.getGameLogs(req.params.id);
  if (!logs.length) return res.status(404).json({ error: '找不到对局' });
  res.json(logs);
});

// SSE stream for a game (live or replay buffered events)
api.get('/games/:id/stream', (req, res) => {
  const id = req.params.id;
  const active = activeGames.get(id);
  // A stopped game may be replayed after process restart or cache eviction.
  const stored = !active && db.getGame(id);
  if (!active && (!stored || stored.status === 'running')) {
    return res.status(404).json({ error: '找不到可回放的对局' });
  }
  const events = active ? active.events : db.getGameLogs(id);
  const done = active ? active.doneData : {
    id, status: stored.status, gameType: stored.game_type, providerError: events.find(e=>e.type==='provider_error'),
    winner: stored.winner, winReason: stored.win_reason, rounds: stored.rounds,
    players: stored.players, tokensInput: stored.tokens_input, tokensOutput: stored.tokens_output,
    tokensCacheRead: stored.tokens_cache_read, tokensCacheWrite: stored.tokens_cache_write,
    tokensTotalSent: stored.tokens_total_sent, apiCalls: stored.api_calls,
  };
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
    'Connection': 'keep-alive',
  });
  res.flushHeaders();

  // Event IDs let native EventSource reconnect without duplicating the log.
  const last = Number(req.get('Last-Event-ID'));
  let cursor = Number.isSafeInteger(last) && last > 0 && last <= events.length ? last : 0;
  const send = (event, data) => {
    if (res.destroyed || res.writableEnded) return;
    const seq = event === 'game' ? 'id: ' + (++cursor) + '\n' : '';
    res.write(seq + 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  };
  for (const event of events.slice(cursor)) send('game', event);
  if (!active || active.finished) {
    send('done', done);
    res.end();
    return;
  }

  // SSE comments keep the socket active without adding a frame to recordings.
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': heartbeat\n\n');
  }, 15000);
  heartbeat.unref();
  const onEvent = event => send('game',event);
  const onDone = data => { send('done',data); res.end(); };
  const onError = data => { send('error',data); res.end(); };
  active.emitter.on('event', onEvent);
  active.emitter.once('done', onDone);
  active.emitter.once('error', onError);

  const cleanup = () => {
    clearInterval(heartbeat);
    active.emitter.off('event', onEvent);
    active.emitter.off('done', onDone);
    active.emitter.off('error', onError);
  };
  res.once('close', cleanup);
  res.once('finish', cleanup);
});

// Start a new game (returns gameId immediately)
// Seat order is fixed before any role is drawn. Never send a faction mapping.
function seatConfig(body) {
  const isAvalon = body.gameType === 'avalon'
  if (!isAvalon && body.gameType !== 'werewolf') return {}
  if (isAvalon && !Array.isArray(body.playerModels)) throw new Error('阿瓦隆须逐座选择模型')
  const { playerCount = 7, playerModels, variant, witchSelf, electMayor, intervalMs, names } = body
  const plugin = isAvalon ? avalon : werewolf
  const config = { playerModels, intervalMs,
    tokenBudget: body.tokenBudget ?? plugin.defaultTokenBudget(playerCount),
    historyRounds: body.historyRounds ?? plugin.defaultHistoryRounds }
  if (isAvalon) {
    Object.assign(config, {
      includeLady:body.includeLady===undefined ? avalon.defaultConfig.includeLady : body.includeLady,
      includeMordred:body.includeMordred, includeOberon:body.includeOberon,
      discussionRounds:body.discussionRounds === undefined ? avalon.defaultConfig.discussionRounds : body.discussionRounds,
      enableThoughts:body.enableThoughts === undefined ? avalon.defaultConfig.enableThoughts : body.enableThoughts,
    })
    if (body.tokenBudget===null || body.historyRounds===null) throw new Error('预算与历史轮次须为整数')
  } else {
    const {enableDigest=werewolf.defaultConfig.enableDigest,enableFactCheck=werewolf.defaultConfig.enableFactCheck}=body
    if (typeof enableDigest!=='boolean' || typeof enableFactCheck!=='boolean') throw new Error('局势板与事实校验开关须为布尔值')
    Object.assign(config,{variant,witchSelf,electMayor,enableDigest,enableFactCheck})
  }
  plugin.validateOptions({...config,playerCount,names})
  if (playerModels) {
    const enabled = db.listEnabledModels()
    const selected = playerModels.map(id => {
      const exact = enabled.find(m => m.id === id)
      if (exact) return exact
      const matches = enabled.filter(m => m.model_id === id)
      if (matches.length !== 1) throw new Error('模型未启用或编号对应多个渠道，请刷新后重新选择。')
      return matches[0]
    })
    config.playerModels = selected.map(m => m.id)
    config.modelLabels = selected.map(m => m.display_name)
  }
  return config
}

api.post('/games/run', async (req, res) => {
  const {
    gameType = 'secret-dictator',
    playerCount = gameType==='avalon' ? avalon.defaultConfig.playerCount : 7,
    model = 'claude-sonnet-4-6',
    modelGood,
    modelEvil,
    names,
    terms,
    enableThoughts = gameType === 'werewolf' && werewolf.defaultConfig.enableThoughts,
    winPolicies,
    discussionRounds,
  } = req.body;

  console.log(`[game] New ${gameType}: model=${model}, modelGood=${modelGood}, modelEvil=${modelEvil}, players=${playerCount}`);

  let seatOptions
  try {
    seatOptions = seatConfig({ ...req.body, gameType, playerCount })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }

  const plugin = GAME_PLUGINS[gameType];
  if (!plugin) {
    return res.status(400).json({ error: `未知游戏类型: ${gameType}` });
  }

  if (gameType === 'werewolf' && !req.body.playerModels && (modelGood || modelEvil)) {
    return res.status(400).json({ error: '狼人杀已改为按座号分配模型，请刷新后重新开局。' });
  }

  const minPlayers = gameType === 'undercover' ? 4 : 5;
  const maxPlayers = gameType === 'werewolf' ? 12 : 10;
  if (playerCount < minPlayers || playerCount > maxPlayers) {
    return res.status(400).json({ error: `玩家人数必须为 ${minPlayers}-${maxPlayers}` });
  }

  const runningCount = listRunningGames().length;
  if (runningCount >= 20) {
    return res.status(429).json({ error: '同时进行的对局最多为 20 局' });
  }

  // Create emitter for this game
  const emitter = new EventEmitter();
  emitter.setMaxListeners(20);

  let gameRef = null;
  let saveInterval = null;

  const activeGame = {
    emitter,
    events: [],
    finished: false,
    doneData: null,
  };

  // We need the gameId before the game starts running.
  // runGame calls plugin.setup() which creates the game with an ID.
  // We'll capture it from the game_start event.

  const gamePromise = runGame(plugin, {
    playerCount,
    model: seatOptions.playerModels?.[0] || model,
    modelGood,
    modelEvil,
    names,
    terms,
    enableThoughts,
    winPolicies,
    discussionRounds,
    ...seatOptions,
    onStop: () => {
      clearInterval(saveInterval);
      activeGame.stopped = true;
    },
    onEvent: (event) => {
      // Capture gameId from game_start
      if (event.type === 'game_start' && event.gameId) {
        activeGames.set(event.gameId, activeGame);
      }
      activeGame.events.push(event);
      emitter.emit('event', event);
    },
    onGameRef: (game) => {
      gameRef = game;

      // Store game ref for session inspector
      attachRecording(activeGame, game);

      // Link SSE events to game for DB storage
      game._sseEvents = activeGame.events;

      // Save to DB immediately
      checkpoint(game);

      // Register in activeGames with the real ID
      activeGames.set(game.id, activeGame);

      // Periodic save every 10 seconds
      saveInterval = setInterval(() => {
        if (gameRef) checkpoint(gameRef);
      }, 10000);
    },
  });

  gamePromise.then(
    game => finishRecording(activeGame, game, saveInterval),
    err => finishRecording(activeGame, gameRef, saveInterval, err),
  );

  // Wait a tick for the game to be set up and get an ID
  // The game starts running asynchronously
  await new Promise(resolve => setTimeout(resolve, 100));

  const gameId = gameRef?.id;
  if (!gameId) {
    // Game failed to start
    return res.status(500).json({ error: '启动对局失败' });
  }

  // Return gameId immediately (game runs in background)
  res.json({ gameId });
});

// Battle mode: launch N games with alternating roles
api.post('/games/battle', async (req, res) => {
  const {
    gameType = 'werewolf',
    playerCount = gameType==='avalon' ? avalon.defaultConfig.playerCount : 7,
    modelA,
    modelB,
    count = 10,
    enableThoughts = gameType === 'werewolf' && werewolf.defaultConfig.enableThoughts,
    terms,
    winPolicies,
    discussionRounds,
  } = req.body;

  if (gameType === 'werewolf' && !req.body.playerModels) {
    return res.status(400).json({ error: '狼人杀批量对战需要按座号选择模型' });
  }
  if (gameType !== 'werewolf' && gameType !== 'avalon' && (!modelA || !modelB)) {
    return res.status(400).json({ error: '请选择两个模型' });
  }
  if (!Number.isInteger(count) || count < 2 || count > 50) {
    return res.status(400).json({ error: '对局数量应为 2 至 50 局' });
  }

  let seatOptions
  try {
    seatOptions = seatConfig({ ...req.body, gameType, playerCount })
  } catch (err) {
    return res.status(400).json({ error: err.message })
  }

  const plugin = GAME_PLUGINS[gameType];
  if (!plugin) {
    return res.status(400).json({ error: `未知游戏类型: ${gameType}` });
  }

  const runningCount = listRunningGames().length;
  if (runningCount + count > 20) {
    return res.status(429).json({ error: `最多同时运行 20 局，已有 ${runningCount} 局。` });
  }

  console.log(`[battle] ${modelA} vs ${modelB}, ${count} games of ${gameType}`);

  const gameIds = [];

  for (let i = 0; i < count; i++) {
    // Other games alternate factions; Werewolf draws a fresh deck each game.
    const sides = i % 2 === 0 ? [modelA, modelB] : [modelB, modelA];
    const models = seatOptions.playerModels
      ? { model: seatOptions.playerModels[0] }
      : { model: sides[0], modelGood: sides[0], modelEvil: sides[1] };

    const emitter = new EventEmitter();
    emitter.setMaxListeners(20);

    let gameRef = null;
    let saveInterval = null;

    const activeGame = {
      emitter,
      events: [],
      finished: false,
      doneData: null,
    };

    const gamePromise = runGame(plugin, {
      playerCount,
      ...models,
      enableThoughts,
      terms,
      winPolicies,
      discussionRounds,
      ...seatOptions,
      onStop: () => {
        clearInterval(saveInterval);
        activeGame.stopped = true;
      },
      onEvent: (event) => {
        if (event.type === 'game_start' && event.gameId) {
          activeGames.set(event.gameId, activeGame);
        }
        activeGame.events.push(event);
        emitter.emit('event', event);
      },
      onGameRef: (game) => {
        gameRef = game;
        attachRecording(activeGame, game);
        game._sseEvents = activeGame.events;
        checkpoint(game);
        activeGames.set(game.id, activeGame);
        saveInterval = setInterval(() => {
          if (gameRef) checkpoint(gameRef);
        }, 10000);
      },
    });

    gamePromise.then(
      game => finishRecording(activeGame, game, saveInterval),
      err => finishRecording(activeGame, gameRef, saveInterval, err),
    );

    // Wait for game to initialize
    await new Promise(resolve => setTimeout(resolve, 150));

    if (gameRef?.id) {
      gameIds.push(gameRef.id);
    }
  }

  res.json({ gameIds, count: gameIds.length });
});

// Game controls
api.post('/games/:id/pause', (req, res) => {
  pauseGame(req.params.id);
  res.json({ ok: true, action: 'paused' });
});

api.post('/games/:id/resume', (req, res) => {
  resumeGame(req.params.id);
  res.json({ ok: true, action: 'resumed' });
});

api.post('/games/:id/stop', (req, res) => {
  stopGame(req.params.id);
  res.json({ ok: true, action: 'stopped' });
});

api.post('/games/:id/retry-save', (req, res) => {
  const entry = activeGames.get(req.params.id);
  if (!entry?.doneData?.saveError) return res.status(409).json({error:'本局没有待重试的存档。'});
  if (!checkpoint(entry.gameRef)) return res.status(503).json({error:entry.doneData.saveError});
  activeGames.delete(req.params.id);
  res.json({ok:true});
});

// Bulk save: set saved=1 for all given IDs (must be before :id/save)
api.put('/games/bulk-save', (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: '请选择对局' });
  const stmt = db.getDb().prepare('UPDATE games SET saved = 1 WHERE id = ? AND status = ?');
  let count = 0;
  for (const id of ids) {
    const r = stmt.run(id, 'finished');
    count += r.changes;
  }
  res.json({ ok: true, count });
});

api.put('/games/:id/save', (req, res) => {
  const result = db.toggleSaved(req.params.id);
  if (!result) return res.status(404).json({ error: '找不到对局' });
  res.json({ ok: true, saved: result.saved });
});

function removeRecordings(ids, res) {
  const running = new Set(listRunningGames().map(game => game.id));
  const lookup = db.getDb().prepare('SELECT saved FROM games WHERE id = ?');
  for (const id of ids) {
    if (running.has(id)) return res.status(400).json({error:'请先停止正在运行的对局。'});
    const entry = activeGames.get(id);
    if (entry && !entry.finished) return res.status(409).json({error:'正在保存对局，请稍后重试。'});
    if (entry?.doneData?.saveError) return res.status(409).json({error:'请先在回放页重试保存。'});
    const row = lookup.get(id);
    if (!row) return res.status(404).json({error:'对局不存在，请刷新列表。'});
    if (ids.length > 1 && row.saved) return res.status(409).json({error:'所选对局中有已收藏记录，请刷新后单独操作。'});
  }
  try {
    const deleted = db.deleteGames(ids);
    for (const id of ids) activeGames.delete(id);
    res.json({ok:true, deleted});
  } catch (err) {
    console.error('[recording] 删除对局失败', err.message);
    res.status(500).json({error:'删除失败，本次选择的对局均已保留。'});
  }
}

api.delete('/games/:id', (req, res) => removeRecordings([req.params.id], res));

api.post('/games/bulk-delete', (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some(id => typeof id !== 'string' || !id.trim())) {
    return res.status(400).json({error:'请一次选择 1–100 局。'});
  }
  removeRecordings([...new Set(ids)], res);
});

// Delete all unfinished games
api.delete('/games', (req, res) => {
  if (req.query.status !== 'unfinished') {
    return res.status(400).json({ error: '清理未完成对局需要指定状态' });
  }
  // Don't delete running games
  const running = listRunningGames();
  if (running.length > 0) {
    return res.status(400).json({ error: `${running.length} 局正在进行，请先停止。` });
  }
  if ([...activeGames.values()].some(game => !game.finished)) {
    return res.status(409).json({error:'正在保存对局，请稍后重试。'});
  }
  if ([...activeGames.values()].some(game => game.doneData?.saveError)) {
    return res.status(409).json({error:'有对局尚未写入数据库，请先重试保存。'});
  }
  const count = db.deleteUnfinishedGames();
  for (const id of activeGames.keys()) if (!db.getGame(id)) activeGames.delete(id);
  res.json({ ok: true, deleted: count });
});

// Session inspector: get all player sessions for a game
api.get('/games/:id/sessions', (req, res) => {
  const active = activeGames.get(req.params.id);
  
  // Never expose Avalon private clues or unredacted in-flight decisions.
  if (active?.gameRef?.gameType==='avalon') return res.json({sessions:{}, players:[]})
  // Try live sessions first
  const liveSessions = getGameSessions(req.params.id);
  if (Object.keys(liveSessions).length > 0) {
    // Add player info from game ref
    const players = active?.gameRef?.players || [];
    return res.json({ sessions: liveSessions, players: players.map((p, i) => ({
      index: i, name: p.name, role: p.role, party: p.party, team: p.team, alive: p.alive, model: p.model, word: p.word,
    }))});
  }
  
  // Try finished game sessions stored on game object
  if (active?.gameRef?.sessions || active?.gameRef?.sessionStats) {
    const players = active.gameRef.players || [];
    return res.json({ sessions: active.gameRef.sessions || active.gameRef.sessionStats, players: players.map((p, i) => ({
      index: i, name: p.name, role: p.role, party: p.party, team: p.team, alive: p.alive, model: p.model, word: p.word,
    }))});
  }
  
  const saved = db.getGame(req.params.id);
  if (saved) {
    const players = saved.players.map((p,index) => ({...p,index}));
    return res.json({sessions:saved.session_stats || {}, players});
  }
  res.json({ sessions: {}, players: [] });
});

// --- Provider & Model Settings ---

api.get('/providers', (req, res) => {
  res.json(db.listProviders());
});

api.put('/providers/:id', (req, res) => {
  const { api_key, enabled, base_url } = req.body;
  db.updateProvider(req.params.id, { api_key, enabled, base_url });
  invalidateProvider(req.params.id);
  res.json({ ok: true });
});

api.delete('/models/:id', (req, res) => {
  const { id } = req.params;
  const model = db.getDb().prepare('SELECT model_id FROM models WHERE id = ?').get(id);
  if (!model) return res.status(404).json({ error: '该模型已删除，请刷新列表。' });
  for (const game of activeGames.values()) {
    if (!game.finished && game.gameRef?.players.some(p => p.model === id || p.model === model.model_id)) {
      return res.status(409).json({ error: '该模型正在对局中，请在对局结束后删除。' });
    }
  }
  db.deleteModel(id);
  res.json({ ok: true });
});

api.put('/models/:id/toggle', (req, res) => {
  const { enabled } = req.body;
  db.toggleModel(req.params.id, enabled);
  res.json({ ok: true });
});

api.get('/models/enabled', (req, res) => {
  res.json(db.listEnabledModels());
});

api.post('/models', (req, res) => {
  const { provider, model, label, url } = req.body || {};
  if (![provider, model, label, url].every(value => typeof value === 'string' && value.length <= 512)
      || !/^[a-z0-9_-]{1,40}$/.test(provider) || !model.trim() || /\s/.test(model)) {
    return res.status(400).json({ error: '请检查服务商和模型编号' });
  }
  const conn = db.getDb();
  if (conn.prepare('SELECT 1 FROM models WHERE provider_id = ? AND model_id = ?').get(provider,model)) return res.status(409).json({ error: '模型编号已存在，请使用不同的编号' });
  if (!db.getProviderWithKey(provider)) {
    if (!provider.startsWith('custom-') || !URL.canParse(url) || !/^https?:\/\//.test(url)) {
      return res.status(400).json({ error: '请填写有效的接口地址' });
    }
  }
  conn.transaction(() => {
    conn.prepare('INSERT OR IGNORE INTO providers (id, name, base_url) VALUES (?, ?, ?)').run(provider, provider.slice(7), url.replace(/\/+$/, ''));
    conn.prepare('INSERT INTO models (id, provider_id, model_id, display_name, enabled) VALUES (?, ?, ?, ?, 1)')
      .run(provider + '/' + model, provider, model, label || model);
  })();
  res.status(201).json({ ok: true });
});

api.post('/models/test', async (req, res) => {
  const { modelId } = req.body || {};
  if (typeof modelId !== 'string' || !modelId.trim()) return res.status(400).json({ error: '请填写模型编号' });
  if (!db.getDb().prepare('SELECT 1 FROM models WHERE id = ? OR model_id = ?').get(modelId,modelId)) {
    return res.status(404).json({ error: '模型已移除，请刷新设置页。' });
  }
  const { askLLM, clearTokenUsage } = await import('../core/llm-client.js');
  const question = '晴天的天空是什么颜色？请只回答颜色。';
  try {
    const answer = await askLLM({
      gameId: '_test_',
      model: modelId,
      systemPrompt: '这是连接测试，请简短回答。',
      userPrompt: question,
      playerName: 'Test',
      maxTokens: 1024,
      retries: 1,
    });
    if (!answer?.trim()) {
      return res.json({ ok: false, question, error: '模型未返回有效文本，请检查模型是否支持对话。' });
    }
    res.json({ ok: true, question, answer });
  } catch (err) {
    const message = String(err.message || '连接失败');
    let error = message.slice(0, 300);
    if (message.startsWith('moonshot API error (401)')) {
      error = 'Kimi 认证失败（401），请确认密钥与所选接口地区一致，并重新保存对应平台的 API Key。';
    } else if (message.startsWith('moonshot API error (403)')) {
      error = 'Kimi 拒绝访问（403），请核对密钥的模型访问策略、IP 白名单和账号状态。';
    } else if (message.startsWith('ark API error (404)')) {
      error = '当前账号尚未开通该模型服务，请前往火山方舟控制台的「开通管理」开通后重试。' + message;
    } else if (message.startsWith('ark API error (404)')) {
      const hint = message.includes('InvalidEndpointOrModel')
        ? '请在方舟控制台核对当前项目可调用的模型或推理接入点 ID。'
        : '请核对方舟接口地址和模型 ID。'
      error = hint + ' ' + message
    } else if (/429|RESOURCE_EXHAUSTED/.test(message)) error = '请求过于频繁或额度不足，请检查配额后重试。';
    else if (/401|403|API key|密钥/i.test(message)) error = '请检查服务商密钥和模型访问权限。';
    else if (/404|model_not_found/.test(message)) error = '找不到模型，请核对模型 ID 和接口地址。';
    res.json({ ok: false, question, error });
  } finally {
    clearTokenUsage('_test_');
  }
});

// Mount API before static
app.use('/api', api);

// Static files (Vue build)
// Assets have content hash in filename — cache forever
// HTML must never be cached (to pick up new asset hashes)
app.use('/assets', express.static(join(__dirname, '..', 'public', 'assets'), {
  maxAge: '1y',
  immutable: true,
}));
app.use(express.static(join(__dirname, '..', 'public'), {
  setHeaders: (res, path) => {
    if (path.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  }
}));
app.get('/{*splat}', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(join(__dirname, '..', 'public', 'index.html'));
});

export { app };

// Importing the application for tests should not bind the normal recording port.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ArenAI running on http://localhost:${PORT}`);
    console.log(`Available games: ${Object.keys(GAME_PLUGINS).join(', ')}`);
    db.getDb();
  });
}
