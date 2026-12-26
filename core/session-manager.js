/**
 * Session Manager - Per-player conversational sessions
 * 
 * Maintains a messages[] array per player per game.
 * The system prompt is sent once. Each subsequent call appends
 * a user message (delta context + question) and stores the
 * assistant response. Prompt caching handles the rest.
 * 
 * ADR: docs/adr-001-player-sessions.md
 */

// Active sessions: Map<gameId, Map<playerKey, Session>>
const gameSessions = new Map();

/**
 * @typedef {Object} Session
 * @property {string} systemPrompt
 * @property {Array<{role: string, content: string}>} messages
 * @property {boolean} closed
 */

/**
 * Get or create a session for a player in a game.
 * The system prompt is set once on first call.
 */
export function getSession(gameId, playerKey, systemPrompt) {
  if (!gameSessions.has(gameId)) {
    gameSessions.set(gameId, new Map());
  }
  const sessions = gameSessions.get(gameId);
  
  if (!sessions.has(playerKey)) {
    sessions.set(playerKey, {
      systemPrompt,
      messages: [],
      closed: false,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 },
    });
  }
  
  return sessions.get(playerKey);
}

// Only the owner of the session sees summaries. Keep one bounded note per
// older round, drawn from information actually delivered to that seat.
export function trimContext(session, round, keep = 3) {
  if (!Number.isInteger(round)) return
  const turns = session.turns ??= []
  const notes = session.notes ??= []
  while (turns.length && (turns[0] <= round - keep || turns.length >= 24)) {
    const old = turns.shift()
    const [user, assistant] = session.messages.splice(0, 2)
    const facts = user.content.split('\n')
      .filter(line => /【仅你可见】|被放逐|当选警长|昨夜出局|开枪带走|自爆出局|投给|投\d+号|退水|警徽/.test(line))
      .map(line => line.slice(0, 100)).join('；').slice(0, 360)
    if (notes.at(-1)?.round !== old) notes.push({round:old, text:''})
    const note = notes.at(-1)
    note.text = (note.text + ' ' + facts + ' 决策：' + assistant.content.slice(0,160)).slice(-780)
  }
  if (notes.length > 15) notes.splice(0, notes.length - 15)
}

// Keep summary text out of stored turns so it is never recursively summarized.
export function contextMessages(session) {
  if (!session.notes?.length) return session.messages.slice()
  const summary = session.notes.map(n => '第' + n.round + '轮 ' + n.text).join('\n')
  const [first,...rest] = session.messages
  return [{...first, content:'【更早轮次摘要，仅作回顾】\n'+summary+'\n'+first.content}, ...rest]
}

export function addUserMessage(session, content) {
  session.messages.push({ role: 'user', content });
  return session.messages;
}

/**
 * Record the assistant's response in the session.
 */
export function addAssistantMessage(session, content) {
  session.messages.push({ role: 'assistant', content });
}

/**
 * Track token usage for a session.
 */
export function trackSessionTokens(session, usage) {
  session.tokens.input += usage.input_tokens || usage.prompt_tokens || 0;
  session.tokens.output += usage.output_tokens || usage.completion_tokens || 0;
  // Cache read: Anthropic (cache_read_input_tokens), OpenAI/xAI (prompt_tokens_details.cached_tokens), DeepSeek (prompt_cache_hit_tokens)
  session.tokens.cacheRead += usage.cache_read_input_tokens || usage.prompt_tokens_details?.cached_tokens || usage.prompt_cache_hit_tokens || 0;
  session.tokens.cacheWrite += usage.cache_creation_input_tokens || 0;
  session.tokens.calls += 1;
}

/**
 * Close a player session (e.g., when they die).
 */
export function closeSession(gameId, playerKey) {
  const sessions = gameSessions.get(gameId);
  if (sessions?.has(playerKey)) {
    const session = sessions.get(playerKey);
    session.closed = true;
  }
}

/**
 * Clean up all sessions for a game.
 */
export function clearGameSessions(gameId) {
  gameSessions.delete(gameId);
}

/**
 * Get all sessions for a game (for debugging / prompt inspector).
 */
export function getGameSessions(gameId) {
  const sessions = gameSessions.get(gameId);
  if (!sessions) return {};
  const result = {};
  for (const [key, session] of sessions) {
    result[key] = {
      systemPrompt: session.systemPrompt,
      summary: session.notes || [],
      messages: session.messages,
      closed: session.closed,
      messageCount: session.messages.length,
      tokens: session.tokens,
    };
  }
  return result;
}
