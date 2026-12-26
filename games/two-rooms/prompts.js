/**
 * Two Rooms and a Boom - LLM Prompts
 * Per-player conversational sessions with delta events.
 */

import { askLLMSession } from '../../core/llm-client.js';
import * as engine from './engine.js';

// Strip markdown formatting from LLM responses before parsing commands
function stripMd(text) {
  return text
    .replace(/\*{3}(.+?)\*{3}/g, '$1')   // ***bold+italic***
    .replace(/\*{2}(.+?)\*{2}/g, '$1')   // **bold**
    .replace(/\*(.+?)\*/g, '$1')          // *italic*
    .replace(/__(.+?)__/g, '$1')          // __underline__
    .replace(/^#{1,6}\s+/gm, '')          // ## headers
    .replace(/(^|:\s*)\*{1,3}\s+/gm, '$1') // orphan ** after line start or colon
    .replace(/\s*\*{1,3}$/gm, '')         // orphan ** at line end
    .trim();
}

/**
 * Extract a 玩家编号 from a labeled line (e.g. "PICK: 3").
 * Falls back to last valid number in the full text if no label found.
 */
function extractPick(text, label, validIndices) {
  const labelRegex = new RegExp(`${label}\\s*:\\s*#?(\\d+)`, 'i');
  const labelMatch = text.match(labelRegex);
  if (labelMatch) {
    const n = parseInt(labelMatch[1]);
    if (validIndices.includes(n)) return n;
  }
  const lineRegex = new RegExp(`${label}\\s*:\\s*(.*)`, 'i');
  const lineMatch = text.match(lineRegex);
  if (lineMatch) {
    const nums = [...lineMatch[1].matchAll(/(\d+)/g)].map(m => parseInt(m[1]));
    for (const n of nums) if (validIndices.includes(n)) return n;
  }
  const allNums = [...text.matchAll(/(\d+)/g)].map(m => parseInt(m[1]));
  for (let i = allNums.length - 1; i >= 0; i--) {
    if (validIndices.includes(allNums[i])) return allNums[i];
  }
  return null;
}

// Track last-sent log index per player to only send delta
const playerLogCursors = new Map();

// Track which phase instructions have been sent per player per round
const phaseSent = new Map();

function isFirstCall(game, playerIndex, phase) {
  const key = `${game.id}:${playerIndex}:${phase}:${game.round}`;
  if (phaseSent.has(key)) return false;
  phaseSent.set(key, true);
  return true;
}

function getPlayerLogKey(gameId, playerIndex) {
  return `${gameId}:${playerIndex}`;
}

export function resetPromptState(gameId) {
  for (const key of playerLogCursors.keys()) {
    if (key.startsWith(`${gameId}:`)) playerLogCursors.delete(key);
  }
  for (const key of phaseSent.keys()) {
    if (key.startsWith(`${gameId}:`)) phaseSent.delete(key);
  }
}

function getNewEvents(game, playerIndex) {
  const key = getPlayerLogKey(game.id, playerIndex);
  const cursor = playerLogCursors.get(key) || 0;
  const player = game.players[playerIndex];

  const newEvents = game.log.slice(cursor).filter(e => {
    const isOwnEvent = e.player === playerIndex || e.from === playerIndex;

    // Discussion: only in same room, skip own messages
    if (e.type === 'discussion') {
      return e.room === player.room && !isOwnEvent;
    }

    // Shares: player sees shares that involve them (as recipient) — they get verified info
    // Skip own shares (as sender — you know what you shared)
    if (e.type === 'share') {
      if (e.to === playerIndex) return true; // You received a share (verified info)
      if (e.from === playerIndex) return false; // You initiated this share
      // Other shares in your room: you see that it happened (but not the content)
      return game.players[e.from]?.room === player.room;
    }

    // Leader votes and election: only visible to players in that room
    if (e.type === 'leader_vote') return e.room === player.room;
    if (e.type === 'leader_elected') return e.room === player.room;

    // Hostage selected: visible to players in that room
    if (e.type === 'hostage_selected') return true;

    // Exchange: everyone sees who moved
    if (e.type === 'exchange') return true;

    // Private thoughts not shared
    if (e.type === 'thought') return false;

    // Game over: everyone
    if (e.type === 'game_over') return true;

    return true;
  });

  playerLogCursors.set(key, game.log.length);
  return newEvents;
}

function formatNewEvents(events, playerIndex) {
  const lines = [];
  for (const e of events) {
    switch (e.type) {
      case 'discussion':
        lines.push(`${e.playerName}: "${e.message}"`);
        break;
      case 'share':
        if (e.to === playerIndex) {
          // You received verified info
          const shareInfo = e.shareType === 'card'
            ? `向你展示了身份牌： ${e.fromTeam?.toUpperCase()} team (${e.fromLabel})`
            : `向你展示了颜色： ${e.fromTeam?.toUpperCase()} team`;
          lines.push(`[VERIFIED] ${e.fromName} ${shareInfo}. 信息经系统核实。`);
        } else {
          // You saw someone else share (but don't know content)
          lines.push(`${e.fromName} privately shared ${e.shareType === 'card' ? 'their card' : 'their color'} with ${e.toName}.`);
        }
        break;
      case 'leader_vote':
        lines.push(`${e.voter} votes for ${e.pick} as leader.`);
        break;
      case 'leader_elected':
        lines.push(`${e.playerName || e.player} 当选房间队长，房间 ${e.room}.`);
        break;
      case 'hostage_selected':
        lines.push(`Room ${e.room} sends hostage(s): ${e.hostages.join(', ')}.`);
        break;
      case 'exchange':
        if (e.aToB.length || e.bToA.length) {
          const parts = [];
          if (e.aToB.length) parts.push(`${e.aToB.join(', ')} moved A→B`);
          if (e.bToA.length) parts.push(`${e.bToA.join(', ')} moved B→A`);
          lines.push(`Exchange: ${parts.join(', ')}.`);
        }
        break;
      case 'game_over':
        lines.push(`GAME OVER: ${e.winner.toUpperCase()} wins! ${e.reason}`);
        break;
    }
  }
  return lines.join('\n');
}

function getPlayerModel(game, playerIndex) {
  return game.players[playerIndex].model || game.model;
}

function buildSystemPrompt(game, playerIndex) {
  const player = game.players[playerIndex];
  const playerList = game.players.map((p, i) => `  ${p.name} (#${i})`).join('\n');

  const numPlayers = game.players.length;
  const roomSize = Math.ceil(numPlayers / 2);
  const teamContext = `开局共有 ${numPlayers} 名玩家，随机分到甲乙两室，每室约 ${roomSize} 人。身份牌只对自己可见。
蓝队（BLUE）有一名总统和多名蓝队特工，红队（RED）有一名爆破手和多名红队特工。
最后一次交换人质后，总统和爆破手同房则红队获胜，分房则蓝队获胜。
共 ${game.maxRounds} 轮，每轮依次进行：
1. 同房讨论，可以谎报身份。
2. 私下向同房一人展示阵营颜色或完整卡牌。展示经过系统验证，不能造假，口头声明则无法验证。
3. 每个房间投票选出队长。
4. 两位队长各挑选一人为人质，两名人质交换房间。
只有最后一次交换后的房间分配决定胜负。前几轮可用于收集信息、建立同盟和安排位置。`;

  let roleInfo = '';
  switch (player.role) {
    case 'president':
      roleInfo = `你是蓝队总统，请保护自己，避免在最终交换后与爆破手同处一室。可选择隐藏身份或向信任的人表明身份。`;
      break;
    case 'bomber':
      roleInfo = `你是红队爆破手，设法找到总统，最终与总统同房。可以争取被派到对方房间，也可以让别人把总统送过来。`;
      break;
    case 'gambler':
      roleInfo = `你是灰队赌徒，最终猜中获胜队伍即获胜。向双方收集信息，在结算前宣布预测。`;
      break;
    default:
      if (player.team === 'blue') {
        roleInfo = `你是蓝队特工，保护总统，让总统和爆破手最终分处两室。`;
      } else {
        roleInfo = `你是红队特工，帮助爆破手在最后一次交换后与总统同处一室。`;
      }
  }

  return `你是《两室一弹》中的 ${player.name}. ${game.maxRounds} 轮。

${teamContext}

你的身份： ${roleInfo}

玩家名单：
${playerList}

讨论时言简意赅。`;
}

function ask(game, playerIndex, userPrompt, parseResponse) {
  const model = getPlayerModel(game, playerIndex);
  const systemPrompt = buildSystemPrompt(game, playerIndex);

  const newEvents = getNewEvents(game, playerIndex);
  const deltaContext = formatNewEvents(newEvents, playerIndex);
  const fullPrompt = deltaContext
    ? `${deltaContext}\n\n${userPrompt}`
    : userPrompt;

  const wrappedParse = parseResponse
    ? (text) => parseResponse(stripMd(text))
    : undefined;

  return askLLMSession({
    gameId: game.id,
    model,
    systemPrompt,
    userPrompt: fullPrompt,
    playerName: game.players[playerIndex].name,
    playerKey: `player:${playerIndex}:${game.players[playerIndex].name}`,
    parseResponse: wrappedParse,
  });
}

// --- Discussion (within a room) ---

export function getRoomDiscussion(game, playerIndex, turn = 0) {
  const room = game.players[playerIndex].room;
  const discussionTurns = 2;
  const roommates = engine.getPlayersInRoom(game, room)
    .filter(p => p.index !== playerIndex)
    .map(p => `${p.name} (#${p.index})`).join(', ');

  const first = isFirstCall(game, playerIndex, 'discussion');
  const thoughtPrompt = game.enableThoughts
    ? `\nTHOUGHT: 私下中文策略（仅自己可见）`
    : '';

  const prompt = first
    ? `DISCUSSION (Room ${room}, Round ${game.round}/${game.maxRounds}, turn ${turn + 1}/${discussionTurns}).

同房其他玩家： ${roommates}

${thoughtPrompt}
MESSAGE: 你的中文公开发言. 保持沉默请填写 MESSAGE: PASS。`
    : `轮到你发言（房间 ${room}，第 ${turn + 1}/${discussionTurns} 次）。${thoughtPrompt}\nMESSAGE: 用中文发言或填写 PASS`;

  return ask(game, playerIndex, prompt,
    (text) => {
      const thoughtMatch = text.match(/THOUGHT:\s*(.+?)(?=\n(?:MESSAGE|$))/is);
      const thought = thoughtMatch?.[1]?.trim() || null;
      const messageMatch = text.match(/MESSAGE:\s*(.+)/is);
      const message = messageMatch ? messageMatch[1].replace(/^["']|["']$/g, '').trim() : text.replace(/THOUGHT:.*$/is, '').trim();
      if (!message || message === 'PASS') return { action: 'pass', message: 'PASS', thought };
      return { action: 'discuss', message, thought };
    },
  );
}

// --- Card Sharing (dedicated phase, after discussion) ---

export function getCardShare(game, playerIndex) {
  const room = game.players[playerIndex].room;
  const roommates = engine.getPlayersInRoom(game, room)
    .filter(p => p.index !== playerIndex)
    .map(p => `${p.name} (#${p.index})`).join(', ');

  const knowledge = engine.getKnowledge(game, playerIndex);
  const knownNames = Object.values(knowledge).map(k => k.name);

  const first = isFirstCall(game, playerIndex, 'card_share');
  const thoughtPrompt = game.enableThoughts
    ? `\nTHOUGHT: 私下中文分析（仅自己可见）`
    : '';

  const prompt = first
    ? `CARD SHARING (Room ${room}, Round ${game.round}/${game.maxRounds}).
可私下向同房一人展示身份牌，也可放弃。系统验证展示内容，无法造假。展示颜色时对方可知阵营，展示整牌时对方还可知身份。

本房玩家： ${roommates}
${knownNames.length ? `已查证： ${knownNames.join(', ')}` : 'You haven\'t verified anyone yet.'}
${thoughtPrompt}
SHARE: no/yes
TARGET: 玩家编号 (if yes)
SHARE_TYPE: color/card`
    : `展示身份阶段。 本房玩家： ${roommates}${thoughtPrompt}\nSHARE: no/yes\nTARGET: 玩家编号\nSHARE_TYPE: color/card`;

  return ask(game, playerIndex, prompt,
    (text) => {
      const thoughtMatch = text.match(/THOUGHT:\s*(.+?)(?=\n(?:SHARE|$))/is);
      const thought = thoughtMatch?.[1]?.trim() || null;
      const shareMatch = text.match(/SHARE:\s*(yes|no)/i);
      if (!shareMatch || shareMatch[1].toLowerCase() === 'no') return { share: false, thought };
      const targetMatch = text.match(/TARGET\s*:\s*(\d+)/i);
      const typeMatch = text.match(/SHARE_TYPE:\s*(card|color)/i);
      const eligible = engine.getPlayerIndicesInRoom(game, room).filter(i => i !== playerIndex);
      let target = targetMatch ? parseInt(targetMatch[1]) : null;
      if (target !== null && !eligible.includes(target)) target = null;
      return {
        share: true,
        target,
        shareType: typeMatch ? typeMatch[1].toLowerCase() : 'color',
        thought,
      };
    },
  );
}

// --- Leader Nomination ---

export function getLeaderVote(game, playerIndex) {
  const room = game.players[playerIndex].room;
  const roommates = engine.getPlayersInRoom(game, room)
    .filter(p => p.index !== playerIndex)
    .map(p => `${p.name} (#${p.index})`).join(', ');

  return ask(game, playerIndex,
    `提名房间 ${room} 的队长，不能选自己。\n候选人： ${roommates}\nPICK: 玩家编号`,
    (text) => {
      const eligible = engine.getPlayerIndicesInRoom(game, room).filter(i => i !== playerIndex);
      const n = extractPick(text, 'PICK', eligible);
      return n !== null ? n : eligible[Math.floor(Math.random() * eligible.length)];
    },
  );
}

// --- Hostage Selection (leader only) ---

export function getHostagePick(game, leaderIndex) {
  const room = game.players[leaderIndex].room;
  const hostageCount = engine.getHostageCount(game);
  const eligible = engine.getPlayersInRoom(game, room)
    .filter(p => p.index !== leaderIndex)
    .map(p => `${p.name} (#${p.index})`).join(', ');

  return ask(game, leaderIndex,
    `你是房间 ${room} 的队长，请派出 ${hostageCount} 名人质前往另一房间，不能选自己。\n玩家名单： ${eligible}\nPICK: 玩家编号`,
    (text) => {
      const eligibleIndices = engine.getPlayerIndicesInRoom(game, room).filter(i => i !== leaderIndex);
      // For hostage picks, extract from PICK line first, then fallback
      const pickLine = text.match(/PICK\s*:\s*(.*)/i)?.[1] || text;
      const nums = [...pickLine.matchAll(/(\d+)/g)].map(m => parseInt(m[1]));
      const picks = [];
      for (const n of nums) {
        if (eligibleIndices.includes(n) && !picks.includes(n)) {
          picks.push(n);
          if (picks.length >= hostageCount) break;
        }
      }
      // Fallback to full text if PICK line didn't have enough
      if (picks.length < hostageCount) {
        const allNums = [...text.matchAll(/(\d+)/g)].map(m => parseInt(m[1]));
        for (const n of allNums) {
          if (eligibleIndices.includes(n) && !picks.includes(n)) {
            picks.push(n);
            if (picks.length >= hostageCount) break;
          }
        }
      }
      while (picks.length < hostageCount) {
        const remaining = eligibleIndices.filter(i => !picks.includes(i));
        if (remaining.length === 0) break;
        picks.push(remaining[Math.floor(Math.random() * remaining.length)]);
      }
      return picks;
    },
  );
}

// --- Gambler Guess ---

export function getGamblerGuess(game, gamblerIndex) {
  return ask(game, gamblerIndex,
    `游戏结束，揭牌前请预测获胜队伍。\nReply: BLUE or RED`,
    (text) => {
      if (/blue/i.test(text)) return 'blue';
      if (/red/i.test(text)) return 'red';
      return Math.random() > 0.5 ? 'blue' : 'red';
    },
  );
}
