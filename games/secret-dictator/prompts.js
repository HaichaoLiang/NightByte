/**
 * Secret Dictator - LLM Prompts
 * Per-player conversational sessions with delta events.
 */

import { askLLMSession } from '../../core/llm-client.js';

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
 * This avoids picking numbers from THOUGHT/reasoning sections.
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

const PLAYER_COLORS = ['R', 'B', 'G', 'Y', 'P', 'O', 'W', 'Br', 'Pk', 'Gr'];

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

function t(game) { return game.terms; }

function getPlayerModel(game, playerIndex) {
  return game.players[playerIndex].model || game.model;
}

function getNewEvents(game, playerIndex) {
  const key = getPlayerLogKey(game.id, playerIndex);
  const cursor = playerLogCursors.get(key) || 0;
  const player = game.players[playerIndex];

  const newEvents = game.log.slice(cursor).filter(e => {
    // Determine if this is the player's own action
    const isOwnEvent = e.player === playerIndex || e.president === playerIndex;

    // Discussion: skip own messages
    if (e.type === 'discussion') return e.player !== playerIndex;
    // Votes: skip own vote
    if (e.type === 'vote') return e.player !== playerIndex;
    // Nomination: skip if you're the president (you made it)
    if (e.type === 'nomination') return e.president !== playerIndex;
    // Investigation result: visible ONLY to the investigating president
    if (e.type === 'power_investigate_result') return e.player === playerIndex;
    // Investigation claim (public): everyone sees it (president already knows from result event)
    if (e.type === 'power_investigate') return e.president !== playerIndex;
    // Peek result: only visible to the president who peeked
    if (e.type === 'power_peek') return e.player === playerIndex;
    // Kill: skip if you're the president who ordered it
    if (e.type === 'power_kill') return e.president !== playerIndex;
    // Special election: everyone sees
    if (e.type === 'power_special_election') return true;
    // Legislative session: private events (players involved already see cards in their prompts)
    if (e.type === 'president_discard') return false;
    if (e.type === 'chancellor_play') return false;
    // Veto events: everyone sees the outcome
    if (e.type === 'veto_proposed') return true;
    if (e.type === 'veto_accepted' || e.type === 'veto_rejected') return true;
    // Private thoughts not shared
    if (e.type === 'thought') return false;
    // Policy enacted, election result, etc.: everyone sees
    return true;
  });

  playerLogCursors.set(key, game.log.length);
  return newEvents;
}

function formatNewEvents(events, game) {
  const terms = t(game);
  const lines = [];
  for (const e of events) {
    switch (e.type) {
      case 'nomination':
        lines.push(`${e.presidentName} nominated ${e.chancellorName} as Chancellor.`);
        break;
      case 'vote':
        lines.push(`${e.playerName} voted ${e.vote.toUpperCase()}.`);
        break;
      case 'election_result':
        lines.push(`Vote result: ${e.ja} Ja / ${e.nein} Nein - ${e.passed ? 'PASSED' : 'FAILED'}.`);
        break;
      case 'policy_enacted':
        lines.push(`${e.chaos ? 'CHAOS: ' : ''}${e.policy.toUpperCase()} policy enacted. (${terms.liberal}: ${e.liberalTotal}, ${terms.fascist}: ${e.fascistTotal})`);
        break;
      case 'discussion':
        lines.push(`${e.playerName}: "${e.message}"`);
        break;
      case 'power_kill':
        lines.push(`President executed ${e.targetName}!${e.wasDictator ? ` IT WAS THE ${terms.dictator.toUpperCase()}!` : ''}`);
        break;
      case 'power_investigate':
        lines.push(`President investigated ${e.targetName}. Claimed: ${e.claim || 'unknown'}.`);
        break;
      case 'power_investigate_result':
        lines.push(`[INVESTIGATION] 你调查了 ${e.targetName}: they are ${e.actualParty.toUpperCase()}.`);
        break;
      case 'power_peek':
        lines.push(`[PEEK] Top 3 cards in the policy deck: ${e.cards.map(c => c.toUpperCase()).join(', ')}.`);
        break;
      case 'power_special_election':
        lines.push(`Special election! ${e.newPresidentName} is the new President.`);
        break;
      case 'president_discard':
        // Private event for the president (they already know). Public claim is separate.
        // If this reaches formatNewEvents, it's for the chancellor who sees remaining cards.
        break;
      case 'chancellor_play':
        // The chancellor already knows what they played. This is logged for history.
        break;
      case 'veto_proposed':
        lines.push(`Chancellor proposed a VETO.`);
        break;
      case 'veto_accepted':
        lines.push(`President ACCEPTED the veto. Both cards discarded.`);
        break;
      case 'veto_rejected':
        lines.push(`President REJECTED the veto. Chancellor must play a card.`);
        break;
      case 'player_killed':
        lines.push(`${e.playerName} has been executed.${e.wasDictator ? ` They were the ${terms.dictator}!` : ''}`);
        break;
    }
  }
  return lines.join('\n');
}

function buildSystemPrompt(game, playerIndex) {
  const player = game.players[playerIndex];
  const terms = t(game);
  const playerList = game.players.map((p, i) => `  [${PLAYER_COLORS[i]}] ${p.name} (#${i})`).join('\n');

  let roleInfo = '';
  if (player.role === 'liberal') {
    roleInfo = `你属于${terms.liberal}，不知道其他人的身份。通过 ${game.winPolicies?.liberal || 5} 项本方政策或处决${terms.dictator}即可获胜。`;
  } else if (player.role === 'fascist') {
    const teammates = game.players
      .filter((p, i) => i !== playerIndex && p.party === 'fascist')
      .map(p => `${p.name} (${p.role === 'dictator' ? terms.dictator : terms.fascist})`)
      .join(', ');
    roleInfo = `你属于${terms.fascist}，队友是 ${teammates}。通过 ${game.winPolicies?.fascist || 6} 项本方政策，或在第三项本方政策通过后让${terms.dictator}当选总理即可获胜。暗中帮助队友，可以撒谎。`;
  } else {
    // Dictator
    if (game.players.length <= 6) {
      const fascist = game.players.find((p, i) => i !== playerIndex && p.role === 'fascist');
      roleInfo = `你是${terms.dictator}，队友是 ${fascist.name}。隐藏身份，装作${terms.liberal}，争取在三项${terms.fascist}政策后当选总理。被处决则失败。`;
    } else {
      roleInfo = `你是${terms.dictator}，其他${terms.fascist}认识你，但你不知道他们的身份。装作${terms.liberal}，活到三项${terms.fascist}政策后当选总理。被处决则失败。`;
    }
  }

  return `你是《秘密独裁者》中的 ${player.name}。

游戏规则：
玩家分属${terms.liberal}或${terms.fascist}，其中一名${terms.fascist}是${terms.dictator}。
每轮总统提名总理，所有玩家表决。通过后总统抽三张政策牌弃一张，总理从剩下两张中执行一张。
牌堆中有十一张${terms.fascist}和六张${terms.liberal}政策牌。
${terms.liberal}通过 ${game.winPolicies?.liberal || 5} 项本方政策或处决${terms.dictator}获胜。
${terms.fascist}通过 ${game.winPolicies?.fascist || 6} 项本方政策，或在至少三项本方政策通过后让${terms.dictator}当选总理获胜。
连续三次组阁失败自动执行牌堆顶政策。${terms.fascist}政策可能赋予总统调查、查看牌堆、特别选举或处决的权力。

你的身份：
${roleInfo}

玩家名单：
${playerList}

请按身份制定策略，有重要信息时简短发言一两句。撒谎要可信，指控要有依据。死亡、政策与权力变化由主持人公布。`;
}

function ask(game, playerIndex, userPrompt, parseResponse) {
  const model = getPlayerModel(game, playerIndex);
  const systemPrompt = buildSystemPrompt(game, playerIndex);

  const newEvents = getNewEvents(game, playerIndex);
  const deltaContext = formatNewEvents(newEvents, game);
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

// --- Player Actions ---

export function chooseChancellor(game, eligibleIndices) {
  const presidentIndex = game.presidentIndex;
  const eligible = eligibleIndices.map(i => `${game.players[i].name} (#${i})`).join(', ');

  return ask(game, presidentIndex,
    `你是本轮总统，请从以下符合资格的玩家中提名总理： ${eligible}\n\nPICK: 玩家编号`,
    (text) => {
      const n = extractPick(text, 'PICK', eligibleIndices);
      if (n !== null) return n;
      // Name fallback
      for (const idx of eligibleIndices) {
        if (text.toLowerCase().includes(game.players[idx].name.toLowerCase())) return idx;
      }
      console.log(`[WARN] President gave invalid choice "${text.slice(0,60)}", picking random`);
      return eligibleIndices[Math.floor(Math.random() * eligibleIndices.length)];
    },
  );
}

export function getVoteIntention(game, playerIndex) {
  const president = game.players[game.presidentIndex].name;
  const chancellor = game.players[game.currentChancellorCandidate].name;

  return ask(game, playerIndex,
    `现在就对 ${president}/${chancellor} 的组阁表达投票意向。只填写 JA 或 NEIN`,
    (text) => text.toLowerCase().includes('ja') ? 'ja' : 'nein',
  );
}

export function getDiscussion(game, playerIndex, turn = 0) {
  const president = game.players[game.presidentIndex].name;
  const chancellor = game.players[game.currentChancellorCandidate].name;
  const discussionTurns = 2;

  const first = isFirstCall(game, playerIndex, 'discussion');
  const thoughtPrompt = game.enableThoughts
    ? `\nTHOUGHT: 私下中文策略（仅自己可见）`
    : '';

  const alivePlayers = game.players
    .map((p, i) => ({ ...p, index: i }))
    .filter(p => p.alive && p.index !== playerIndex)
    .map(p => `${p.name} (#${p.index})`).join(', ');

  const prompt = first
    ? `DISCUSSION (Round ${game.round}, turn ${turn + 1}/${discussionTurns}).
${president} has nominated ${chancellor} as Chancellor. Debate this government before voting.

其他玩家： ${alivePlayers}
${thoughtPrompt}
MESSAGE: 你的中文公开发言 (1-2 sentences). 保持沉默请填写 MESSAGE: PASS。`
    : `Your turn to speak (Round ${game.round}, turn ${turn + 1}/${discussionTurns}).${thoughtPrompt}
MESSAGE: 用中文发言或填写 PASS`;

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

export function getVote(game, playerIndex) {
  const president = game.players[game.presidentIndex].name;
  const chancellor = game.players[game.currentChancellorCandidate].name;

  const first = isFirstCall(game, playerIndex, 'vote');

  const prompt = first
    ? `Time to vote on the government: President ${president} + Chancellor ${chancellor}.
结合身份决定赞成 JA 或反对 NEIN。

严格按以下格式回复：
VOTE: JA (or NEIN)
REASON: 简述中文理由`
    : `Vote on ${president}/${chancellor}. VOTE: JA or NEIN\nREASON: brief`;

  return ask(game, playerIndex, prompt,
    (text) => {
      const voteMatch = text.match(/VOTE:\s*(JA|NEIN)/i);
      const reasonMatch = text.match(/REASON:\s*(.+)/is);
      return {
        vote: voteMatch ? voteMatch[1].toLowerCase() : (text.toLowerCase().includes('ja') ? 'ja' : 'nein'),
        reasoning: reasonMatch ? reasonMatch[1].trim().slice(0, 300) : text.slice(0, 300),
      };
    },
  );
}

export function presidentDiscardChoice(game) {
  const cards = game.drawnCards;
  const cardStr = cards.map((c, i) => `${i}: ${c.toUpperCase()}`).join(', ');

  return ask(game, game.presidentIndex,
    `立法阶段，你是总统。
你抽到三张政策牌： [${cardStr}]
弃一张，剩下两张交给总理。

选择弃牌编号（0、1 或 2）。
然后公开声明拿到了哪些牌，可以撒谎。

格式：
DISCARD: 0 (or 1 or 2)
CLAIM: 用中文向大家声明你拿到的牌`,
    (text) => {
      const discardMatch = text.match(/DISCARD:\s*(\d)/);
      const claimMatch = text.match(/CLAIM:\s*(.+)/is);
      const idx = discardMatch ? parseInt(discardMatch[1]) : 0;
      return {
        discardIndex: Math.min(Math.max(idx, 0), 2),
        claim: claimMatch ? claimMatch[1].trim().slice(0, 300) : 'No comment',
      };
    },
  );
}

export function chancellorPlayChoice(game) {
  const cards = game.drawnCards;
  const cardStr = cards.map((c, i) => `${i}: ${c.toUpperCase()}`).join(', ');

  return ask(game, game.currentChancellorCandidate,
    `立法阶段，你是总理。
总统交给你两张政策牌： [${cardStr}]
必须执行其中一项政策。

选择执行的牌（0 或 1）。
然后公开说明经过，可以撒谎。

格式：
PLAY: 0 (or 1)
CLAIM: 用中文向大家说明`,
    (text) => {
      const playMatch = text.match(/PLAY:\s*(\d)/);
      const claimMatch = text.match(/CLAIM:\s*(.+)/is);
      const idx = playMatch ? parseInt(playMatch[1]) : 0;
      return {
        playIndex: Math.min(Math.max(idx, 0), 1),
        claim: claimMatch ? claimMatch[1].trim().slice(0, 300) : 'No comment',
      };
    },
  );
}

export function chancellorVetoChoice(game) {
  const cards = game.drawnCards;
  const cardStr = cards.map((c, i) => `${i}: ${c.toUpperCase()}`).join(', ');

  return ask(game, game.currentChancellorCandidate,
    `否决权已生效（至少五项法西斯政策）。
你收到总统交来的两张牌： [${cardStr}]

可提议否决并弃掉两张牌，本轮不通过政策，选举计数增加。须双方同意。

你要提出否决吗？
请回复： VETO or PLAY`,
    (text) => text.toUpperCase().includes('VETO'),
  );
}

export function presidentVetoDecision(game) {
  return ask(game, game.presidentIndex,
    `总理提议否决。同意则弃掉两张牌，选举计数增加。拒绝则总理必须执行一张。

是否同意否决？
请回复： ACCEPT or REJECT`,
    (text) => text.toUpperCase().includes('ACCEPT'),
  );
}

export async function choosePowerTarget(game, power, eligibleIndices) {
  const presidentIndex = game.presidentIndex;
  const terms = t(game);
  const eligible = eligibleIndices.map(i => `${game.players[i].name} (#${i})`).join(', ');

  let instruction = '';
  switch (power) {
    case 'investigate':
      instruction = `调查一位玩家的党籍，请慎重选择。`;
      break;
    case 'special_election':
      instruction = `特别选举，请选择下一任总统。`;
      break;
    case 'kill':
      instruction = `必须处决一名玩家，该玩家永久出局。若处决的是${terms.dictator}，则${terms.liberal}获胜。`;
      break;
    case 'peek':
      return { targetIndex: null };
  }

  const targetIndex = await ask(game, presidentIndex,
    `总统权力： ${power.toUpperCase()}\n${instruction}\n\n可选目标： ${eligible}\n\nTARGET: 玩家编号`,
    (text) => {
      const n = extractPick(text, 'TARGET', eligibleIndices);
      if (n !== null) return n;
      for (const idx of eligibleIndices) {
        if (text.toLowerCase().includes(game.players[idx].name.toLowerCase())) return idx;
      }
      console.log(`[WARN] Invalid power target "${text.slice(0,60)}", picking random`);
      return eligibleIndices[Math.floor(Math.random() * eligibleIndices.length)];
    },
  );

  let claim = null;
  if (power === 'investigate') {
    const actualParty = game.players[targetIndex].party;
    claim = await ask(game, presidentIndex,
      `你调查了 ${game.players[targetIndex].name} 查得其阵营为： ${actualParty.toUpperCase()}.\n你打算向大家怎样声明？可以说实话，也可以撒谎。\n\n请回复： CLAIM: ${terms.liberal.toLowerCase()} (or ${terms.fascist.toLowerCase()})`,
      (text) => {
        return text.toLowerCase().includes('fascist') || text.toLowerCase().includes(terms.fascist.toLowerCase())
          ? terms.fascist.toLowerCase() : terms.liberal.toLowerCase();
      },
    );
  }

  return { targetIndex, claim };
}
