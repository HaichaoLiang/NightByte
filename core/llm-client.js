/**
 * Core LLM Client - Multi-provider
 * Supports Anthropic, OpenAI, Google, xAI, Moonshot.
 * Game plugins use askLLM() to get player decisions.
 */

import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import { getSession, addUserMessage, addAssistantMessage, trackSessionTokens } from './session-manager.js';

// --- Fatal errors (no retry, stop game immediately) ---

export class FatalLLMError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FatalLLMError';
    this.fatal = true;
  }
}

const FATAL_STATUS_CODES = [401, 403];

function isFatalError(err) {
  if (err instanceof FatalLLMError) return true;
  if (err.fatal) return true;
  const msg = err.message || '';
  return FATAL_STATUS_CODES.some(code => msg.includes(`(${code})`)) ||
    /authentication_error|invalid.*api.key|no.*api.*key.*configured/i.test(msg);
}

// --- Provider detection ---

function getProviderForModel(model) {
  if (model.startsWith('claude')) return 'anthropic';
  if (model.startsWith('gpt-') || model.startsWith('o1') || model.startsWith('o3') || model.startsWith('o4')) return 'openai';
  if (model.startsWith('gemini')) return 'google';
  if (model.startsWith('grok')) return 'xai';
  if (model.startsWith('glm-')) return 'zhipu';
  if (model.startsWith('kimi')) return 'moonshot';
  return 'anthropic'; // fallback
}

// OpenAI-compatible base URLs
const PROVIDER_URLS = {
  deepseek: 'https://api.deepseek.com/v1',
  dashscope: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  ark: 'https://ark.cn-beijing.volces.com/api/v3',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta/openai',
  xai: 'https://api.x.ai/v1',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  moonshot: 'https://api.moonshot.cn/v1',
};

// --- Client cache ---
const clients = new Map();

function isAnthropicOAuthToken(key) {
  return typeof key === 'string' && key.includes('sk-ant-oat');
}

function getAnthropicClient(apiKey) {
  const key = `anthropic:${apiKey?.slice(-8) || 'default'}`;
  if (clients.has(key)) return clients.get(key);
  
  let client;
  if (isAnthropicOAuthToken(apiKey)) {
    // OAuth tokens (sk-ant-oat...) need authToken + Bearer auth, not x-api-key.
    // They also require Claude Code identity in the system prompt (added in call functions)
    // and the claude-code beta header.
    client = new Anthropic({
      apiKey: null,
      authToken: apiKey,
      dangerouslyAllowBrowser: true,
      defaultHeaders: {
        'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
      },
    });
  } else {
    client = new Anthropic({ apiKey });
  }
  
  clients.set(key, client);
  return client;
}

// --- DB key lookup (lazy import to avoid circular deps) ---
let _getProviderWithKey = null;

let modelProvider;
export function setKeyLookup(fn, resolveProvider) {
  modelProvider = resolveProvider;
  _getProviderWithKey = fn;
}

function getApiKey(providerId) {
  if (_getProviderWithKey) {
    const p = _getProviderWithKey(providerId);
    if (p?.api_key) return p.api_key;
  }
  // Env var fallback
  const envMap = {
    anthropic: 'ANTHROPIC_API_KEY',
    openai: 'OPENAI_API_KEY',
    google: 'GOOGLE_API_KEY',
    xai: 'XAI_API_KEY',
    zhipu: 'ZHIPU_API_KEY',
    moonshot: 'MOONSHOT_API_KEY',
  };
  return process.env[envMap[providerId]] || null;
}

function getBaseUrl(providerId) {
  if (_getProviderWithKey) {
    const p = _getProviderWithKey(providerId);
    if (p?.base_url) return p.base_url;
  }
  return PROVIDER_URLS[providerId] || null;
}

// --- Token tracking per game ---
const gameTokens = new Map();

export function getTokenUsage(gameId) {
  return gameTokens.get(gameId) || { input: 0, output: 0, calls: 0 };
}

export function clearTokenUsage(gameId) {
  gameTokens.delete(gameId);
}

function trackTokens(gameId, usage) {
  const current = gameTokens.get(gameId) || { input: 0, output: 0, calls: 0, cacheRead: 0, cacheWrite: 0, totalSent: 0 };
  const inputTokens = usage.input_tokens || usage.prompt_tokens || 0;
  // Cache read tokens by provider:
  // - Anthropic: cache_read_input_tokens
  // - OpenAI/xAI: prompt_tokens_details.cached_tokens
  // - DeepSeek: prompt_cache_hit_tokens
  const cacheRead = usage.cache_read_input_tokens || usage.prompt_tokens_details?.cached_tokens || usage.prompt_cache_hit_tokens || 0;
  // Cache write tokens (Anthropic only, other providers don't charge extra for writes)
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  current.input += inputTokens;
  current.output += usage.output_tokens || usage.completion_tokens || 0;
  current.cacheRead += cacheRead;
  current.cacheWrite += cacheWrite;
  current.totalSent += inputTokens + cacheRead + cacheWrite;
  current.calls += 1;
  gameTokens.set(gameId, current);
}

// --- Google Gemini native client ---

function getGeminiClient() {
  const key = 'gemini';
  if (clients.has(key)) return clients.get(key);
  const apiKey = getApiKey('google');
  if (!apiKey) throw new FatalLLMError('尚未配置 Google 密钥，请前往设置添加。');
  const client = new GoogleGenAI({ apiKey });
  clients.set(key, client);
  return client;
}

// --- Google Gemini session call (native API with implicit caching) ---

async function callGeminiSession({ model, systemPrompt, messages, maxTokens, signal }) {
  const ai = getGeminiClient();

  // Convert messages from OpenAI format to Gemini format
  const geminiContents = messages.map(msg => ({
    role: msg.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: msg.content }],
  }));

 const response = await ai.models.generateContent({
    model,
    contents: geminiContents,
    config: {
        ...(signal ? { abortSignal: signal } : {}),
        maxOutputTokens: maxTokens,
        systemInstruction: systemPrompt,

        // Only apply thinkingBudget to Gemini 2.5 models.
        ...(model.startsWith('gemini-2.5-')
            ? {
                thinkingConfig: {
                    thinkingBudget: model.includes('pro') ? 1024 : 0
                }
            }
            : {}),
    },
});

  const text = response.text || '';
  const usage = response.usageMetadata || {};

  // Map Gemini usage to our unified format
  return {
    text: text.trim(),
    usage: {
      input_tokens: usage.promptTokenCount || 0,
      output_tokens: usage.candidatesTokenCount || 0,
      // Gemini implicit caching: cachedContentTokenCount
      cache_read_input_tokens: usage.cachedContentTokenCount || 0,
    },
  };
}

// --- Anthropic: build system blocks with OAuth identity prefix if needed ---

function buildAnthropicSystem(apiKey, systemPrompt, cacheControl) {
  const blocks = [];
  // OAuth tokens (Claude Max) require Claude Code identity as first system block
  if (isAnthropicOAuthToken(apiKey)) {
    blocks.push({ type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." });
  }
  blocks.push({
    type: 'text',
    text: systemPrompt,
    ...(cacheControl ? { cache_control: cacheControl } : {}),
  });
  return blocks;
}

// --- Anthropic call ---

function anthropicText(response, model, playerName) {
  const blocks = Array.isArray(response.content) ? response.content : [];
  const text = blocks
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
    .trim();
  if (text) return text;

  const types = blocks.map(block => block?.type || 'unknown').join(', ') || 'empty';
  throw new Error(`${playerName}（${model}）未返回可用正文，停止原因：${response.stop_reason || 'unknown'}，内容类型：${types}`);
}

async function callAnthropic({ model, systemPrompt, userPrompt, maxTokens, playerName }) {
  const apiKey = getApiKey('anthropic');
  if (!apiKey) throw new FatalLLMError('尚未配置 Anthropic 密钥，请前往设置添加。');
  const client = getAnthropicClient(apiKey);

  const response = await client.messages.create({
    model,
    max_tokens: maxTokens,
    system: buildAnthropicSystem(apiKey, systemPrompt, { type: 'ephemeral' }),
    messages: [{ role: 'user', content: userPrompt }],
  });

  return {
    text: anthropicText(response, model, playerName),
    usage: response.usage,
  };
}

// --- Anthropic session call (multi-turn) ---

async function callAnthropicSession({ model, systemPrompt, messages, maxTokens, playerName, signal }) {
  const apiKey = getApiKey('anthropic');
  if (!apiKey) throw new FatalLLMError('尚未配置 Anthropic 密钥，请前往设置添加。');
  const client = getAnthropicClient(apiKey);

  // Top-level automatic caching (Anthropic's recommended approach for multi-turn).
  // Anthropic auto-places a cache breakpoint on the last cacheable block.
  // Cache activates once total content exceeds minimum threshold:
  //   - 4096 tokens: Opus 4.6, Opus 4.5, Haiku 4.5
  //   - 2048 tokens: Sonnet 4.6
  //   - 1024 tokens: Sonnet 4.5, Opus 4.1, Opus 4, Sonnet 4
  // Cache TTL: 5 minutes. Reads cost 90% less, writes cost 25% more.
  // See docs/prompt-cache-analysis.md for detailed analysis.
  const response = await client.messages.create({
    model,
    max_tokens: maxTokens,
    cache_control: { type: 'ephemeral' },
    system: buildAnthropicSystem(apiKey, systemPrompt),
    messages,
  }, signal ? {signal, maxRetries: 0} : undefined);

  return {
    text: anthropicText(response, model, playerName),
    usage: response.usage,
  };
}

// --- OpenAI-compatible session call (multi-turn) ---

function chatError(provider, response, body) {
  if (provider !== 'ark') return new Error(`${provider} API error (${response.status}): ${body.slice(0, 200)}`);
  let payload;
  try { payload = JSON.parse(body); } catch { /* Proxy may return HTML. */ }
  const code = payload?.error?.code;
  const requestId = response.headers.get('x-request-id') || payload?.request_id;
  const details = [code, requestId].filter(v => typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(v));
  return new Error([`ark API error (${response.status})`, ...details].join(' · '));
}

async function callOpenAISession({ provider, model, systemPrompt, messages, maxTokens, convId, signal }) {
  const apiKey = getApiKey(provider);
  if (!apiKey) throw new FatalLLMError(`尚未配置 ${provider} 密钥，请前往设置添加。`);
  const baseUrl = getBaseUrl(provider);
  const tokenParam = provider === 'openai' ? 'max_completion_tokens' : 'max_tokens';

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
  };

  // xAI: use x-grok-conv-id header to improve cache hit rate by routing
  // consecutive calls for the same player to the same server cluster.
  if (provider === 'xai' && convId) {
    headers['x-grok-conv-id'] = convId;
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    signal,
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      [tokenParam]: maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages,
      ],
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw chatError(provider, response, err);
  }

  const data = await response.json();
  const msg = data.choices[0].message;
  const text = (msg.content || '').trim() || (msg.reasoning_content || '').trim();
  return {
    text,
    usage: data.usage || { prompt_tokens: 0, completion_tokens: 0 },
  };
}

// --- OpenAI-compatible call (OpenAI, Google, xAI, Moonshot) ---

async function callOpenAICompatible({ provider, model, systemPrompt, userPrompt, maxTokens }) {
  const apiKey = getApiKey(provider);
  if (!apiKey) throw new FatalLLMError(`尚未配置 ${provider} 密钥，请前往设置添加。`);
  const baseUrl = getBaseUrl(provider);

  // OpenAI GPT-5+ uses max_completion_tokens, others use max_tokens
  const tokenParam = provider === 'openai' ? 'max_completion_tokens' : 'max_tokens';

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      [tokenParam]: maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw chatError(provider, response, err);
  }

  const data = await response.json();
  const msg = data.choices[0].message;
  // Moonshot Kimi thinking models return reasoning in reasoning_content and answer in content.
  // If content is empty but reasoning_content exists, use reasoning_content as fallback.
  const text = (msg.content || '').trim() || (msg.reasoning_content || '').trim();
  return {
    text,
    usage: data.usage || { prompt_tokens: 0, completion_tokens: 0 },
  };
}

// --- Session-based entry point ---

/**
 * Ask an LLM using a persistent per-player session.
 * The system prompt is sent once; subsequent calls append to the conversation.
 */
export async function askLLMSession({
  gameId,
  model,
  systemPrompt,
  userPrompt,
  playerName = 'Player',
  playerKey,
  parseResponse = (text) => text,
  retries = 2,
  signal,
  maxTokens = 4096,
}) {
  const provider = modelProvider?.(model) || getProviderForModel(model);
  systemPrompt += '\n请全程使用简体中文进行游戏。公开发言要自然简洁，像在和同桌玩家说话。所有解释、线索和私下分析都用中文。严格保留规定的英文字段名、动作代码、枚举值、数字编号和换行格式。';
  const session = getSession(gameId, playerKey || playerName, systemPrompt);

  // Append user message to session
  const messages = addUserMessage(session, userPrompt);

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      console.log(`[${playerName}] calling ${model} session (${messages.length} msgs, attempt ${attempt})...`);

      let result;
      if (provider === 'anthropic') {
        result = await callAnthropicSession({ signal, model, systemPrompt: session.systemPrompt, messages, maxTokens, playerName });
      } else if (provider === 'google') {
        result = await callGeminiSession({ signal, model, systemPrompt: session.systemPrompt, messages, maxTokens });
      } else {
        // For xAI: use gameId+playerKey as stable conversation ID for cache routing
        const convId = `${gameId}:${playerKey || playerName}`;
        result = await callOpenAISession({ signal, provider, model, systemPrompt: session.systemPrompt, messages, maxTokens, convId });
      }

      // Record assistant response and tokens in session
      addAssistantMessage(session, result.text);
      trackSessionTokens(session, result.usage);

      trackTokens(gameId, result.usage);
      const cached = result.usage.cache_read_input_tokens || result.usage.prompt_tokens_details?.cached_tokens || 0;
      const cacheCreated = result.usage.cache_creation_input_tokens || 0;
      const uncached = result.usage.input_tokens || result.usage.prompt_tokens || 0;
      console.log(`[${playerName}] OK (in:${uncached} out:${result.usage.output_tokens || result.usage.completion_tokens || '?'} cache_read:${cached} cache_write:${cacheCreated})`);
      if (process.env.DEBUG_LLM) console.log(`[${playerName}] RAW: ${result.text.slice(0, 200)}`);
      return parseResponse(result.text);
    } catch (err) {
      if (signal?.aborted) {
        session.messages.pop();
        throw signal.reason;
      }
      if (isFatalError(err)) {
        console.error(`FATAL LLM error for ${playerName}: ${err.message}`);
        throw new FatalLLMError(err.message);
      }
      if (attempt === retries) {
        // Remove the failed user message so session stays clean
        session.messages.pop();
        console.error(`LLM error for ${playerName}:`, err.message);
        throw err;
      }
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}

// --- Legacy one-shot entry point ---

/**
 * Ask an LLM a question in the context of a game.
 */
export async function askLLM({
  gameId,
  model,
  systemPrompt,
  userPrompt,
  playerName = 'Player',
  parseResponse = (text) => text,
  retries = 2,
  maxTokens = 4096,
}) {
  const provider = modelProvider?.(model) || getProviderForModel(model);
  systemPrompt += '\n请全程使用简体中文进行游戏。公开发言要自然简洁，像在和同桌玩家说话。所有解释、线索和私下分析都用中文。严格保留规定的英文字段名、动作代码、枚举值、数字编号和换行格式。';

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      console.log(`[${playerName}] calling ${model} (attempt ${attempt})...`);

      let result;
      if (provider === 'anthropic') {
        result = await callAnthropic({ model, systemPrompt, userPrompt, maxTokens, playerName });
      } else if (provider === 'google') {
        result = await callGeminiSession({
          model,
          systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
          maxTokens,
        });
      } else {
        result = await callOpenAICompatible({ provider, model, systemPrompt, userPrompt, maxTokens });
      }

      trackTokens(gameId, result.usage);
      console.log(`[${playerName}] OK (${result.usage.input_tokens || result.usage.prompt_tokens || '?'}in/${result.usage.output_tokens || result.usage.completion_tokens || '?'}out)`);
      if (process.env.DEBUG_LLM) console.log(`[${playerName}] RAW: ${result.text.slice(0, 200)}`);
      return parseResponse(result.text);
    } catch (err) {
      if (isFatalError(err)) {
        console.error(`FATAL LLM error for ${playerName}: ${err.message}`);
        const fatal = new FatalLLMError(err.message);
        throw fatal;
      }
      if (attempt === retries) {
        console.error(`LLM error for ${playerName}:`, err.message);
        throw err;
      }
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}
