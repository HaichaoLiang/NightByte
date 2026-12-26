/**
 * Undercover - LLM Prompts
 * Each player gives clues, discusses, and votes.
 * Players don't know their role (civilian or undercover).
 */

import { askLLMSession } from '../../core/llm-client.js';

function stripMd(text) {
  return text
    .replace(/\*{3}(.+?)\*{3}/g, '$1')
    .replace(/\*{2}(.+?)\*{2}/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(^|:\s*)\*{1,3}\s+/gm, '$1')
    .replace(/\s*\*{1,3}$/gm, '')
    .trim();
}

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

// Delta event tracking per player
const playerLogCursors = new Map();
const phaseSent = new Map();

function isFirstCall(game, playerIndex, phase) {
  const key = `${game.id}:${playerIndex}:${phase}:${game.round}`;
  if (phaseSent.has(key)) return false;
  phaseSent.set(key, true);
  return true;
}

function getNewEvents(game, playerIndex) {
  const key = `${game.id}:${playerIndex}`;
  const cursor = playerLogCursors.get(key) || 0;

  const newEvents = game.log.slice(cursor).filter(e => {
    const isOwn = e.player === playerIndex;
    if (e.type === 'clue') return !isOwn;
    if (e.type === 'discussion') return !isOwn;
    if (e.type === 'vote') return !isOwn;
    if (e.type === 'thought') return false;
    return true;
  });

  playerLogCursors.set(key, game.log.length);
  return newEvents;
}

function formatNewEvents(events) {
  const lines = [];
  for (const e of events) {
    switch (e.type) {
      case 'clue':
        lines.push(`${e.playerName} gave clue: "${e.clue}"`);
        break;
      case 'discussion':
        lines.push(`${e.playerName}: "${e.message}"`);
        break;
      case 'vote':
        lines.push(`${e.playerName} votes ${e.targetName}`);
        break;
      case 'elimination':
        lines.push(`${e.targetName} eliminated (was ${e.role}).`);
        break;
      case 'no_elimination':
        lines.push('未达多数，无人出局。');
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

  return `你是《谁是卧底》中的 ${player.name}。
你的秘密词是“${player.word}”。大多数平民拿到同一个词，只有一名卧底拿到相似的另一个词。你不知道自己的身份。
每轮依次进行三个阶段。
1. CLUE 描述自己的词，避免直接说出词语。首轮用较宽泛的特征，之后逐步具体。
2. DISCUSSION 结合线索讨论，留意与多数人描述接近却有细微差异的玩家。如果自己的线索与多数人不一致，你可能是卧底，可以模仿大家的描述方式。
3. VOTE 投票淘汰一人。平民淘汰卧底即获胜，卧底存活至最后两人即获胜。
玩家名单：
${playerList}
讨论时最多说一两句。争取获胜。`;
}

function ask(game, playerIndex, userPrompt, parseResponse) {
  const model = getPlayerModel(game, playerIndex);
  const systemPrompt = buildSystemPrompt(game, playerIndex);

  const newEvents = getNewEvents(game, playerIndex);
  const deltaContext = formatNewEvents(newEvents);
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

// --- Clue Phase ---

export function getClue(game, playerIndex) {
  const first = isFirstCall(game, playerIndex, 'clue');
  const thoughtPrompt = game.enableThoughts
    ? `\nTHOUGHT: 私下分析 about what clue to give and why (consider what others have said)`
    : '';

  const prompt = first
    ? `第 ${game.round} 轮描述阶段，用一个词或短语形容自己的词语。
不可说出原词。让同伴听懂，同时避免暴露过多信息。
${thoughtPrompt}
CLUE: 你的中文线索 (一个词或极短词组，最多三个词)`
    : `给出本轮的中文线索。${thoughtPrompt}
CLUE: 你的中文线索`;

  return ask(game, playerIndex, prompt,
    (text) => {
      const thoughtMatch = text.match(/THOUGHT:\s*(.+?)(?=\nCLUE\s*:)/is);
      const clueMatch = text.match(/CLUE:\s*(.+)/i);
      const clue = clueMatch ? clueMatch[1].trim().slice(0, 50) : 'no clue';
      return {
        clue,
        thought: thoughtMatch ? thoughtMatch[1].trim() : null,
      };
    },
  );
}

// --- Discussion Phase ---

export function getDiscussion(game, playerIndex) {
  const first = isFirstCall(game, playerIndex, 'discussion');
  const thoughtPrompt = game.enableThoughts
    ? `\nTHOUGHT: 私下分析 about who might be the Undercover and why`
    : '';

  const prompt = first
    ? `讨论阶段，根据线索分析谁拿到了不同的词。
分析线索，谁的说法有偏差？谁可能是卧底？
${thoughtPrompt}
STANCE: accusation/defense/analysis/pass
MESSAGE: 你的中文公开发言 (1-2 sentences, name specific players)`
    : `继续讨论，回应他人发言。${thoughtPrompt}
STANCE: accusation/defense/analysis/pass
MESSAGE: 你的中文公开发言`;

  return ask(game, playerIndex, prompt,
    (text) => {
      const thoughtMatch = text.match(/THOUGHT:\s*(.+?)(?=\n(?:STANCE|MESSAGE))/is);
      const stanceMatch = text.match(/STANCE:\s*(accusation|defense|analysis|pass)/i);
      const messageMatch = text.match(/MESSAGE:\s*(.+)/is);
      const stance = stanceMatch ? stanceMatch[1].toLowerCase() : 'analysis';
      let message = 'PASS';
      if (stance !== 'pass' && messageMatch) {
        message = messageMatch[1]
          .replace(/THOUGHT:\s*.+/is, '')
          .replace(/^["']|["']$/g, '')
          .trim() || 'PASS';
      }
      return {
        stance,
        message,
        thought: thoughtMatch ? thoughtMatch[1].trim() : null,
      };
    },
  );
}

// --- Vote Phase ---

export function getVote(game, playerIndex) {
  const alive = game.players
    .map((p, i) => ({ ...p, index: i }))
    .filter(p => p.alive && p.index !== playerIndex);

  const eligibleStr = alive.map(p => `${p.name} (#${p.index})`).join(', ');

  return ask(game, playerIndex,
    `VOTE: Who do you think is the Undercover? Eliminate one player.\n${eligibleStr}\nPICK: 玩家编号`,
    (text) => {
      const validIndices = alive.map(a => a.index);
      const n = extractPick(text, 'PICK', validIndices);
      return n !== null
        ? { target: n }
        : { target: alive[Math.floor(Math.random() * alive.length)].index };
    },
  );
}

// --- Runoff Vote ---

export function getRunoffVote(game, playerIndex, tiedPlayers) {
  const tiedStr = tiedPlayers.map(i => `${game.players[i].name} (#${i})`).join(', ');

  return ask(game, playerIndex,
    `出现平票，请从以下人选中加投： ${tiedStr}\n必须选择一人。\nPICK: 玩家编号`,
    (text) => {
      const n = extractPick(text, 'PICK', tiedPlayers);
      return n !== null
        ? { target: n }
        : { target: tiedPlayers[Math.floor(Math.random() * tiedPlayers.length)] };
    },
  );
}

export function resetPromptState(gameId) {
  for (const key of playerLogCursors.keys()) {
    if (key.startsWith(`${gameId}:`)) playerLogCursors.delete(key);
  }
  for (const key of phaseSent.keys()) {
    if (key.startsWith(`${gameId}:`)) phaseSent.delete(key);
  }
}
