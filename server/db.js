/**
 * ArenAI - Database (SQLite)
 * Persists games, logs, stats, providers, and models.
 */

import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, '..', 'data', 'games.db');

let db;

export function getDb(path = DB_PATH) {
  if (!db) {
    db = new Database(path);
    db.pragma('journal_mode = WAL');
    initSchema();
  }
  return db;
}

function initSchema() {
  // Provider & model configuration
  db.exec(`
    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      auth_type TEXT NOT NULL DEFAULT 'api_key',
      api_key TEXT,
      base_url TEXT,
      enabled INTEGER DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL REFERENCES providers(id),
      model_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      enabled INTEGER DEFAULT 1,
      UNIQUE(provider_id, model_id)
    );
  `);

  db.transaction(seedDefaults)();

  db.exec(`
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      player_count INTEGER NOT NULL,
      rounds INTEGER,
      winner TEXT,
      win_reason TEXT,
      players JSON NOT NULL,
      terms JSON,
      policies_liberal INTEGER DEFAULT 0,
      policies_fascist INTEGER DEFAULT 0,
      tokens_input INTEGER DEFAULT 0,
      tokens_output INTEGER DEFAULT 0,
      api_calls INTEGER DEFAULT 0,
      status TEXT DEFAULT 'running',
      created_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS game_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id TEXT NOT NULL REFERENCES games(id),
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      round INTEGER,
      data JSON NOT NULL,
      UNIQUE(game_id, seq)
    );

    CREATE INDEX IF NOT EXISTS idx_game_logs_game ON game_logs(game_id);
    CREATE INDEX IF NOT EXISTS idx_games_status ON games(status);
    CREATE INDEX IF NOT EXISTS idx_games_winner ON games(winner);
  `);

  // Migrations
  try { db.exec(`ALTER TABLE games ADD COLUMN model_liberal TEXT`); } catch {}
  try { db.exec(`ALTER TABLE games ADD COLUMN model_fascist TEXT`); } catch {}
  // Rename to generic columns (keep old for migration)
  try { db.exec(`ALTER TABLE games ADD COLUMN model_good TEXT`); } catch {}
  try { db.exec(`ALTER TABLE games ADD COLUMN model_evil TEXT`); } catch {}
  // Migrate old data
  try { db.exec(`UPDATE games SET model_good = model_liberal, model_evil = model_fascist WHERE model_good IS NULL AND model_liberal IS NOT NULL`); } catch {}
  try { db.exec(`ALTER TABLE games ADD COLUMN game_type TEXT DEFAULT 'secret-dictator'`); } catch {}

  // Migrations: add cache token columns
  const cols = db.prepare("PRAGMA table_info(games)").all().map(c => c.name);
  if (!cols.includes('tokens_cache_read')) {
    db.exec(`
      ALTER TABLE games ADD COLUMN tokens_cache_read INTEGER DEFAULT 0;
      ALTER TABLE games ADD COLUMN tokens_cache_write INTEGER DEFAULT 0;
      ALTER TABLE games ADD COLUMN tokens_total_sent INTEGER DEFAULT 0;
      ALTER TABLE games ADD COLUMN session_stats JSON;
    `);
  }
  if (!cols.includes('saved')) {
    db.exec(`ALTER TABLE games ADD COLUMN saved INTEGER DEFAULT 0;`);
  }
  db.transaction(() => {
    // Legacy Undercover rows fell back to the default model for both sides.
    const applied = db.prepare('INSERT OR IGNORE INTO catalog_updates (name) VALUES (?)').run('undercover-factions-v1');
    if (!applied.changes) return;
    const rows = db.prepare("SELECT id, players FROM games WHERE game_type = 'undercover'").all();
    const update = db.prepare('UPDATE games SET model_good = ?, model_evil = ? WHERE id = ?');
    for (const row of rows) {
      let players;
      try { players = JSON.parse(row.players); } catch { continue; }
      if (!Array.isArray(players)) continue;
      const good = players.find(p => p?.party === 'civilian')?.model;
      const evil = players.find(p => p?.party === 'undercover')?.model;
      if (good && evil) update.run(good, evil, row.id);
    }
  })();
}

function seedDefaults() {
  // Only remove legacy built-in rows once. Custom endpoints may serve older IDs.
  db.exec('CREATE TABLE IF NOT EXISTS catalog_updates (name TEXT PRIMARY KEY)');
  const applied = db.prepare('INSERT OR IGNORE INTO catalog_updates (name) VALUES (?)').run('retire-legacy-models-v1');
  if (applied.changes) {
    const retired = [
      'anthropic/claude-opus-4-5',
      'anthropic/claude-sonnet-4-5',
      'openai/gpt-5',
      'openai/gpt-5-mini',
      'google/gemini-2.5-pro',
      'google/gemini-2.5-flash',
      'xai/grok-4-0709',
      'xai/grok-4-1-fast-non-reasoning',
      'xai/grok-4.20-beta-0309-non-reasoning',
      'moonshot/kimi-k2.5',
      'moonshot/kimi-k2-thinking',
    ];
    const remove = db.prepare("DELETE FROM models WHERE id = ? AND id = provider_id || '/' || model_id");
    for (const id of retired) remove.run(id);
  }

  const removed = db.prepare('INSERT OR IGNORE INTO catalog_updates (name) VALUES (?)').run('remove-openai-5-2-5-4');
  if (removed.changes) {
    db.exec(`DELETE FROM models WHERE provider_id = 'openai'
      AND id = 'openai/' || model_id AND model_id IN ('gpt-5.2', 'gpt-5.4', 'gpt-5.4-mini')`);
  }

  const providers = [
    { id: 'deepseek', name: 'DeepSeek' },
    { id: 'dashscope', name: '通义千问' },
    { id: 'ark', name: '豆包' },
    { id: 'anthropic', name: 'Anthropic' },
    { id: 'openai', name: 'OpenAI' },
    { id: 'google', name: 'Google' },
    { id: 'xai', name: 'xAI' },
    { id: 'zhipu', name: '智谱 GLM' },
    { id: 'moonshot', name: 'Moonshot' },
  ];

  const models = [
    { provider_id: 'anthropic', model_id: 'claude-opus-4-6', display_name: 'Claude Opus 4.6' },
    { provider_id: 'anthropic', model_id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' },
    { provider_id: 'anthropic', model_id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' },
    { provider_id: 'google', model_id: 'gemini-3.5-flash-lite', display_name: 'Gemini 3.5 Flash-Lite' },
    { provider_id: 'xai', model_id: 'grok-4.3', display_name: 'Grok 4.3' },
    { provider_id: 'xai', model_id: 'grok-4.20-non-reasoning', display_name: 'Grok 4.20' },
    { provider_id: 'zhipu', model_id: 'glm-5.4', display_name: 'GLM-5.4' },
    { provider_id: 'zhipu', model_id: 'glm-4.7-flash', display_name: 'GLM-4.7-Flash' },
    { provider_id: 'moonshot', model_id: 'kimi-k3', display_name: 'Kimi K3' },
  ];

  const insertProvider = db.prepare('INSERT OR IGNORE INTO providers (id, name) VALUES (?, ?)');
  db.exec('CREATE TABLE IF NOT EXISTS removed_models (id TEXT PRIMARY KEY)');
  const insertModel = db.prepare(`
    INSERT OR IGNORE INTO models (id, provider_id, model_id, display_name, enabled)
    SELECT @id, @provider_id, @model_id, @display_name, 1
    WHERE NOT EXISTS (SELECT 1 FROM removed_models WHERE id = @id)
  `);

  for (const p of providers) insertProvider.run(p.id, p.name);
  for (const m of models) insertModel.run({ ...m, id: m.provider_id + '/' + m.model_id });
}

export function deleteModel(id) {
  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM models WHERE id = ?').run(id);
    db.prepare('INSERT OR IGNORE INTO removed_models (id) VALUES (?)').run(id);
  })();
}

// --- Provider & Model CRUD ---

export function listProviders() {
  const db = getDb();
  const providers = db.prepare('SELECT * FROM providers ORDER BY name').all();
  for (const p of providers) {
    p.models = db.prepare('SELECT * FROM models WHERE provider_id = ? ORDER BY display_name').all(p.id);
    // Mask API key for frontend
    if (p.api_key) p.has_key = true;
    delete p.api_key;
  }
  return providers;
}

export function getProviderWithKey(providerId) {
  const db = getDb();
  return db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId);
}

export function updateProvider(id, { api_key, enabled, base_url }) {
  const db = getDb();
  if (api_key !== undefined) {
    db.prepare('UPDATE providers SET api_key = ? WHERE id = ?').run(api_key, id);
  }
  if (enabled !== undefined) {
    db.prepare('UPDATE providers SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  }
  if (base_url !== undefined) {
    db.prepare('UPDATE providers SET base_url = ? WHERE id = ?').run(base_url, id);
  }
}

export function toggleModel(modelId, enabled) {
  const db = getDb();
  db.prepare('UPDATE models SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, modelId);
}

export function listEnabledModels() {
  const db = getDb();
  return db.prepare(`
    SELECT m.id, m.model_id, m.display_name, m.provider_id, p.name as provider_name
    FROM models m JOIN providers p ON m.provider_id = p.id
    WHERE m.enabled = 1 AND p.enabled = 1 AND (p.api_key IS NOT NULL OR p.auth_type = 'oauth_or_key')
    ORDER BY p.name, m.display_name
  `).all();
}

export function saveGame(game) {
  const db = getDb();
  // Publish the final game row and the matching replay together or neither.
  db.transaction(() => writeGame(db, game))();
}

function writeGame(db, game) {

  const upsert = db.prepare(`
    INSERT INTO games (id, game_type, model, model_good, model_evil, player_count, rounds, winner, win_reason, players, terms,
                       policies_liberal, policies_fascist, tokens_input, tokens_output, api_calls,
                       tokens_cache_read, tokens_cache_write, tokens_total_sent, session_stats,
                       status, created_at, finished_at)
    VALUES (@id, @gameType, @model, @modelGood, @modelEvil, @playerCount, @rounds, @winner, @winReason, @players, @terms,
            @liberal, @fascist, @tokensIn, @tokensOut, @apiCalls,
            @tokensCacheRead, @tokensCacheWrite, @tokensTotalSent, @sessionStats,
            @status, @createdAt, @finishedAt)
    ON CONFLICT(id) DO UPDATE SET
      rounds = @rounds, winner = @winner, win_reason = @winReason,
      game_type = @gameType, players = @players,
      model_good = @modelGood, model_evil = @modelEvil,
      policies_liberal = @liberal, policies_fascist = @fascist,
      tokens_input = @tokensIn, tokens_output = @tokensOut, api_calls = @apiCalls,
      tokens_cache_read = @tokensCacheRead, tokens_cache_write = @tokensCacheWrite,
      tokens_total_sent = @tokensTotalSent, session_stats = @sessionStats,
      status = @status, finished_at = @finishedAt
  `);

  // Derive faction models from player data
  const libPlayer = game.players.find(p => GOOD_WINNERS.includes(p.party) || p.team === 'blue');
  const fasPlayer = game.players.find(p => EVIL_WINNERS.includes(p.party) || p.team === 'red');

  upsert.run({
    id: game.id,
    gameType: game.gameType || 'secret-dictator',
    model: game.model,
    modelGood: libPlayer?.model || game.model,
    modelEvil: fasPlayer?.model || game.model,
    playerCount: game.players.length,
    rounds: game.round,
    winner: game.winner,
    winReason: game.winReason,
    players: JSON.stringify(game.players.map(p => game.gameType==='avalon' && game.phase!=='done'
      ? {name:p.name, model:p.model, alive:p.alive} : ({
      name: p.name, role: p.role, party: p.party, team: p.team, model: p.model, alive: p.alive,
    }))),
    terms: JSON.stringify(game.terms || null),
    tokensIn: game.tokenUsage?.input || 0,
    tokensOut: game.tokenUsage?.output || 0,
    apiCalls: game.tokenUsage?.calls || 0,
    tokensCacheRead: game.tokenUsage?.cacheRead || 0,
    tokensCacheWrite: game.tokenUsage?.cacheWrite || 0,
    tokensTotalSent: game.tokenUsage?.totalSent || 0,
    sessionStats: game.sessionStats ? JSON.stringify(game.sessionStats) : null,
    liberal: game.liberalPolicies,
    fascist: game.fascistPolicies,
    status: game.errorStatus ? 'error' : (game.phase === 'done' ? 'finished' : 'running'),
    createdAt: game.createdAt,
    finishedAt: game.phase === 'done' ? (game.finishedAt ??= new Date().toISOString()) : null,
  });

  // Save SSE events (preferred) or fallback to game.log
  const events = game._sseEvents || game.log;

  const insertLog = db.prepare(`
    INSERT OR IGNORE INTO game_logs (game_id, seq, type, round, data)
    VALUES (?, ?, ?, ?, ?)
  `);

  events.forEach((entry, i) => {
    insertLog.run(game.id, i, entry.type, entry.round || null, JSON.stringify(entry));
  });
}

export function listGames(limit = 50, offset = 0) {
  const db = getDb();
  return db.prepare(`
    SELECT id, model, game_type, player_count, rounds, winner, win_reason,
           players, policies_liberal, policies_fascist, status, saved,
           tokens_input, tokens_output, api_calls,
           tokens_cache_read, tokens_cache_write, tokens_total_sent,
           created_at, finished_at
    FROM games ORDER BY created_at DESC LIMIT ? OFFSET ?
  `).all(limit, offset).map(row => ({
    ...row,
    players: JSON.parse(row.players),
  }));
}

export function getGame(id) {
  const db = getDb();
  const game = db.prepare('SELECT * FROM games WHERE id = ?').get(id);
  if (!game) return null;
  game.players = JSON.parse(game.players);
  if (game.session_stats) game.session_stats = JSON.parse(game.session_stats);
  return game;
}

export function getGameLogs(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM game_logs WHERE game_id = ? ORDER BY seq').all(id)
    .map(row => ({ ...JSON.parse(row.data), _seq: row.seq }));
}

// Winner labels per game type
const GOOD_WINNERS = ['good', 'liberal', 'villager', 'blue', 'civilian'];
const EVIL_WINNERS = ['evil', 'fascist', 'werewolf', 'red', 'undercover'];

export function filterModels(conditions, params, excludeModels) {
  for (const model of excludeModels) {
    conditions.push(`model_good != ? AND model_evil != ? AND NOT EXISTS (
      SELECT 1 FROM json_each(games.players) WHERE json_extract(value, '$.model') = ?
    )`);
    params.push(model, model, model);
  }
}

export function getStats(gameType, { savedOnly = false, excludeModels = [] } = {}) {
  const db = getDb();
  const conditions = ['status = \'finished\''];
  const params = [];
  if (gameType) {
    conditions.push('game_type = ?');
    params.push(gameType);
  }
  if (savedOnly) conditions.push('saved = 1');
  filterModels(conditions, params, excludeModels);
  const where = conditions.join(' AND ');

  const totals = db.prepare(`
    SELECT
      COUNT(*) as total,
      AVG(rounds) as avg_rounds
    FROM games WHERE ${where}
  `).get(...params);

  const byReason = db.prepare(`
    SELECT win_reason, COUNT(*) as count
    FROM games WHERE ${where}
    GROUP BY win_reason
  `).all(...params);

  const byModelRaw = db.prepare(`
    SELECT model_good, model_evil, winner, CASE WHEN game_type IN ('werewolf','avalon') THEN players END AS roster, COUNT(*) as count
    FROM games WHERE ${where}
    GROUP BY model_good, model_evil, winner, roster
  `).all(...params);

  // Use the same faction mapping for the overview, model rows and matchups.
  totals.good_wins = 0;
  totals.evil_wins = 0;
  const modelMap = Object.create(null);
  const matchups = new Map();
  for (const row of byModelRaw) {
    const mGood = row.model_good || row.model_evil || 'unknown';
    const mEvil = row.model_evil || row.model_good || 'unknown';
    const goodWon = GOOD_WINNERS.includes(row.winner);
    const evilWon = EVIL_WINNERS.includes(row.winner);
    if (goodWon) totals.good_wins += row.count;
    if (evilWon) totals.evil_wins += row.count;

    const players = row.roster ? JSON.parse(row.roster) : [];
    const side = (party, fallback) => {
      const ids = players.filter(p => p.party === party && p.model).map(p => p.model);
      return new Set(ids.length ? ids : [fallback]);
    };
    const avalon = row.winner === 'good' || row.winner === 'evil';
    const good = side(avalon ? 'good' : 'villager', mGood);
    const evil = side(avalon ? 'evil' : 'werewolf', mEvil);
    // Repeated seats on one side count once. A model playing both sides
    // has no single outcome against its opponents in this game.
    if (goodWon || evilWon) {
      for (const ally of good) {
        if (evil.has(ally)) continue;
        for (const opponent of evil) {
          if (good.has(opponent)) continue;
          const [modelA, modelB] = [ally, opponent].sort();
          const key = JSON.stringify([modelA, modelB]);
          if (!matchups.has(key)) {
            matchups.set(key, {
              modelA, modelB, total: 0,
              aGoodWins: 0, aGoodLosses: 0, aEvilWins: 0, aEvilLosses: 0,
            });
          }
          const pair = matchups.get(key);
          pair.total += row.count;
          if (modelA === ally) {
            if (goodWon) pair.aGoodWins += row.count;
            else pair.aGoodLosses += row.count;
          } else {
            if (evilWon) pair.aEvilWins += row.count;
            else pair.aEvilLosses += row.count;
          }
        }
      }
    }
    for (const model of new Set([...good, ...evil])) {
      const entry = modelMap[model] ??= { model, played: 0, wins: 0, asGood: 0, goodWins: 0, asEvil: 0, evilWins: 0 };
      entry.played += row.count;
      if (good.has(model)) {
        entry.asGood += row.count;
        if (goodWon) entry.goodWins += row.count;
      }
      if (evil.has(model)) {
        entry.asEvil += row.count;
        if (evilWon) entry.evilWins += row.count;
      }
      if ((goodWon && good.has(model)) || (evilWon && evil.has(model))) entry.wins += row.count;
    }
  }
  const byModel = Object.values(modelMap).sort((a, b) => b.played - a.played);

  const headToHead = [...matchups.values()];

  // Game type list for tabs
  const gameTypes = db.prepare(`
    SELECT DISTINCT game_type FROM games WHERE ${where}
  `).all(...params).map(r => r.game_type);

  return { totals, byReason, byModel, headToHead, gameTypes };
}

export function toggleSaved(id) {
  const db = getDb();
  db.prepare('UPDATE games SET saved = CASE WHEN saved = 1 THEN 0 ELSE 1 END WHERE id = ?').run(id);
  return db.prepare('SELECT saved FROM games WHERE id = ?').get(id);
}

export function listSavedGames() {
  const db = getDb();
  return db.prepare(`
    SELECT * FROM games WHERE saved = 1 AND status = 'finished' ORDER BY created_at DESC
  `).all().map(row => ({
    ...row,
    players: JSON.parse(row.players),
    session_stats: row.session_stats ? JSON.parse(row.session_stats) : null,
  }));
}

export function deleteGames(ids) {
  const db = getDb();
  const removeLogs = db.prepare('DELETE FROM game_logs WHERE game_id = ?');
  const removeGame = db.prepare('DELETE FROM games WHERE id = ?');
  return db.transaction(() => {
    for (const id of ids) {
      removeLogs.run(id);
      if (!removeGame.run(id).changes) throw new Error('对局已不存在，请刷新列表。');
    }
    return ids.length;
  })();
}

export function deleteUnfinishedGames() {
  const db = getDb();
  const unfinished = db.prepare("SELECT id FROM games WHERE status != 'finished'").all();
  const ids = unfinished.map(r => r.id);
  if (ids.length === 0) return 0;
  for (const id of ids) {
    db.prepare('DELETE FROM game_logs WHERE game_id = ?').run(id);
  }
  const result = db.prepare("DELETE FROM games WHERE status != 'finished'").run();
  return result.changes;
}

// An older replay may contain just the model name. Only route an unqualified
// ID when it uniquely identifies one provider.
export function resolveModel(id) {
  const db = getDb();
  const exact = db.prepare('SELECT provider_id, model_id FROM models WHERE id = ?').get(id);
  if (exact) return exact;
  const matches = db.prepare('SELECT provider_id, model_id FROM models WHERE model_id = ? LIMIT 2').all(id);
  if (matches.length > 1) throw new Error('模型编号对应多个服务商，请按服务商重新选择。');
  return matches[0];
}

export function providerForModel(id) {
  return resolveModel(id)?.provider_id;
}
