import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { trimContext, contextMessages } from './session-manager.js';
import { ProviderFailure, limitsFor, BudgetExceeded } from './game-limits.js';
/**
 * Core LLM Client - Multi-provider
 * Supports Anthropic, OpenAI, Google, xAI, Moonshot.
 * Game plugins use askLLM() to get player decisions.
 */

import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import { getSession, addUserMessage, addAssistantMessage, trackSessionTokens } from './session-manager.js';

// --- Non-retryable provider configuration errors ---

export class FatalLLMError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FatalLLMError';
    this.fatal = true;
  }
}

const FATAL_STATUS_CODES = [401];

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

function clientKey(provider, key) {
  return provider + ':' + createHash('sha256').update(key).digest('hex');
}

export function invalidateProvider(provider) {
  for (const key of clients.keys()) {
    if (key.startsWith(provider + ':')) clients.delete(key);
  }
}

function getAnthropicClient(apiKey) {
  const key = clientKey('anthropic', apiKey);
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
  // OpenAI-compatible and Google prompt counts already include cached input.
  current.totalSent += inputTokens + (usage.cache_read_input_tokens || 0) + cacheWrite;
  if (usage.estimated) current.estimated = true;
  current.calls += 1;
  gameTokens.set(gameId, current);
}

// --- Google Gemini native client ---

function getGeminiClient() {
  const apiKey = getApiKey('google');
  if (!apiKey) throw new FatalLLMError('尚未配置 Google 密钥，请前往设置添加。');
  const key = clientKey('google', apiKey);
  if (clients.has(key)) return clients.get(key);
  const client = new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 1 } } });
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

  const usage = response.usageMetadata || {};
  return {
    get text() { return (response.text || '').trim(); },
    usage: {
      input_tokens: usage.promptTokenCount || 0,
      output_tokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
      total_tokens: usage.totalTokenCount,
      prompt_tokens_details: {cached_tokens: usage.cachedContentTokenCount || 0},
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
  }, { signal, maxRetries: 0 });

  return {
    get text() { return anthropicText(response, model, playerName); },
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
    const error = chatError(provider, response, err);
    error.status = response.status;
    error.requestId = response.headers.get('x-request-id') || response.headers.get('request-id');
    // Persist selected error fields only. Never serialize the response or headers.
    if (response.status === 403 && /concurren|rate[_ -]?limit|content[_ -]?(?:filter|policy|moderation)|safety|quota|并发|审核|限流|配额/i.test(err)) {
      error.transient = true;
    }
    error.headers = response.headers;
    try {
      const data = JSON.parse(err);
      error.usage = data?.usage;
      error.code = data?.error?.code ?? data?.error?.type ?? data?.code;
      error.providerMessage = data?.error?.message ?? data?.message ?? data?.detail ??
        (typeof data?.error === 'string' ? data.error : undefined);
      error.requestId ||= data?.request_id ?? data?.error?.request_id;
    } catch {
      // Ignore proxy HTML and truncated JSON instead of saving raw bodies.
      if (!/^\s*[<{\[]/.test(err)) error.providerMessage = err;
    }
    throw error;
  }

  const data = await response.json();
  const msg = data.choices?.[0]?.message;
  // reasoning_content is private and is never a substitute for the answer.
  const text = typeof msg?.content === 'string' ? msg.content.trim() : '';
  return {
    text,
    usage: data.usage,
    hiddenLength: typeof msg?.reasoning_content === 'string' ? msg.reasoning_content.length : 0,
  };
}

// --- OpenAI-compatible call (OpenAI, Google, xAI, Moonshot) ---

// Bound even an SDK that ignores abort signals. Cancel the underlying HTTP
// request too, and prevent a late result from entering a finished session.
async function bounded(signal, request) {
  signal.throwIfAborted();
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, {once:true});
  });
  try {
    return await Promise.race([aborted, request()]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function backoff(err) {
  const value = err.headers?.get?.('retry-after') ?? err.headers?.['retry-after'];
  const ms = value == null ? NaN : Number.isFinite(Number(value)) ? Number(value)*1000 : Date.parse(value)-Date.now();
  return (Number.isFinite(ms) ? Math.max(0,ms) : 1000) + Math.floor(Math.random()*400);
}

// SDKs may wrap the original gateway payload several levels deep.
function errorSources(error) {
  return [error, error.error, error.error?.error, error.response?.data,
    error.response?.data?.error, error.cause, error.cause?.error].filter(Boolean);
}

function providerDiagnostic(error, provider) {
  const sources = errorSources(error);
  const status = sources.flatMap(d=>[d.status,d.statusCode,d.response?.status,d.code])
    .map(Number).find(n=>n>=400 && n<=599);
  if (!status) return;
  const headers = error.headers || error.response?.headers;
  const header = name => headers?.get?.(name) ?? headers?.[name];
  let key;
  try { key = getApiKey(provider); } catch { return {status}; }
  function safe(value, size = 500) {
    if (!['string','number'].includes(typeof value)) return;
    let text = String(value);
    if (key) text = text.replaceAll(key, '[已隐藏]');
    return text
      .replace(/(?:bearer|basic)\s+\S+|\bsk-[\w-]+/gi, '[已隐藏]')
      .replace(/(?:api[_-]?key|access_token|authorization|secret|password)\s*["']?\s*[:=]\s*["']?[^\s"',&]+/gi, '[已隐藏]')
      .replace(/[\x00-\x1f]+/g,' ').trim().slice(0,size) || undefined;
  }
  // Gemini can return a JSON envelope inside the SDK error message.
  const wrapped = !error.providerMessage && error.message?.match?.(/\{[\s\S]*\}/)?.[0];
  if (wrapped) {
    try {
      const data = JSON.parse(wrapped);
      sources.push(data.error || data);
    } catch { /* Keep the structured SDK fields. */ }
  }
  const detail = sources.slice(1).reverse().find(d=>d?.message || d?.code || d?.type);
  const code = detail?.code ?? detail?.status ?? error.code ?? detail?.type ?? error.type;
  const message = error.providerMessage ?? detail?.message ??
    (!error.message?.startsWith(provider+' API error') ? error.message : undefined);
  return {
    status,
    providerCode: safe(code,100),
    providerMessage: safe(message),
    requestId: safe(error.requestId ?? error.request_id ?? header('x-request-id') ?? header('request-id') ?? detail?.request_id,128),
    retryAfter: safe(header('retry-after'),80),
  };
}

function fatalStatus(error) {
  const details = errorSources(error);
  const description = details.flatMap(d => [d.code,d.type,d.message,d.providerMessage,
    typeof d === 'string' ? d : '']).join(' ');
  const code = details.flatMap(d => [d.status,d.statusCode,d.response?.status,d.code])
    .map(Number).find(n => n >= 400 && n <= 599) ||
    Number(description.match(/\b(400|401|403|404|422|429)\b/)?.[1]);
  if (code === 403 && (error.transient || /concurren|rate[_ -]?limit|content[_ -]?filter|safety|并发|审核|限流/i.test(error.message))) return 0;
  if ([401,403,404].includes(code)) return code;
  const missingModel = /model(?:[\s:=]+["'`]?[\w./:-]+["'`]?)?[_\s-]*(?:not[_\s-]*found|does[_\s-]*not[_\s-]*exist)|(?:no[_\s-]*such|unknown|invalid)[_\s-]+model\b|InvalidEndpointOrModel/i;
  if ((!code || code === 400 || code === 422) && missingModel.test(description)) return code || 404;
  if (code >= 400 && code <= 599) return 0;
  if (/model_not_found|not_found_error|InvalidEndpointOrModel/i.test(error.message)) return 404;
  if (error instanceof FatalLLMError || isFatalError(error)) return 401;
  return 0;
}

// OpenAI-style completion_tokens includes reasoning. Only add it to *visible*
// output when the provider omits that aggregate, or recover it from total_tokens.
function meter(usage, inputChars, text = '', hiddenChars = 0) {
  const bill = {...usage};
  const total = Number(bill.total_tokens) || 0;
  const reasoning = Number(bill.completion_tokens_details?.reasoning_tokens ||
    bill.output_tokens_details?.reasoning_tokens || bill.reasoning_tokens) || 0;
  const cached = (bill.cache_read_input_tokens || 0) + (bill.cache_creation_input_tokens || 0);
  let input = Number(bill.input_tokens || bill.prompt_tokens || 0);
  let output = Number(bill.output_tokens || bill.completion_tokens || 0);
  const estimate = chars => Math.ceil(chars / 1.5);

  if (total) {
    // Preserve the authoritative total even for gateways reporting only a total.
    if (!input && !output) {
      output = Math.min(total, estimate(text.length) + (reasoning || estimate(hiddenChars)));
    }
    if (!input) input = Math.max(0,total-output-cached);
    output = Math.max(output,total-input-cached);
  } else {
    if (!input && !cached) {
      input = estimate(inputChars);
      bill.estimated = true;
    }
    if (!output) {
      output = estimate(text.length) + (reasoning || estimate(hiddenChars));
      if (text || hiddenChars) bill.estimated = true;
    }
  }
  bill.input_tokens = input;
  bill.output_tokens = Math.max(output,reasoning);
  return bill;
}

async function requestDecision({gameId, model, systemPrompt, messages, playerName, playerKey,
  parseResponse, retries, signal, maxTokens, session, sessionReply}) {
  const control = limitsFor(gameId);
  const stop = control?.controller.signal;
  const external = signal && stop ? AbortSignal.any([signal,stop]) : signal || stop;
  const resolved = modelProvider?.(model);
  if (typeof resolved === 'object' && resolved) {
    model = resolved.model_id;
  }
  const provider = resolved?.provider_id || resolved || getProviderForModel(model);
  const record = (usage, text, hiddenLength, checkBudget = true) => {
    const inputChars = messages.reduce((n,m)=>n+m.content.length, systemPrompt.length);
    const counted = meter(usage, inputChars, text, hiddenLength);
    if (session) trackSessionTokens(session, counted);
    trackTokens(gameId, counted);
    const totals = getTokenUsage(gameId);
    if (checkBudget && !external?.aborted) control?.account(totals.totalSent + totals.output, !!totals.estimated);
  };
  const convId = gameId + ':' + (playerKey || playerName);
  for (let attempt = 0; ; ) {
    if (control?.paused) await control.waitForResume();
    external?.throwIfAborted();
    const deadline = AbortSignal.timeout(90_000);
    const pause = control?.pauseController.signal;
    const attemptSignal = AbortSignal.any([external, pause, deadline].filter(Boolean));
    const params = {signal:attemptSignal, model, provider, systemPrompt, messages, maxTokens, convId, playerName};
    let accounted = false;
    let result;
    try {
      result = await bounded(attemptSignal, () => {
        if (provider === 'anthropic') return callAnthropicSession(params);
        if (provider === 'google') return callGeminiSession(params);
        return callOpenAISession(params);
      });
      attemptSignal.throwIfAborted();
      // Bill each returned attempt once, including empty and malformed replies.
      accounted = true;
      let text;
      try {
        text = result.text;
      } finally {
        record(result.usage, text || '', result.hiddenLength);
      }
      external?.throwIfAborted();
      if (!text) {
        const error = new Error('回复正文为空，请保留足够的正文输出空间。');
        error.correction = error.message;
        throw error;
      }
      const parsed = parseResponse(text);
      control?.failures.delete(provider);
      if (session) addAssistantMessage(session, sessionReply ? sessionReply(parsed) : text);
      return parsed;
    } catch (err) {
      if (err instanceof BudgetExceeded || err instanceof ProviderFailure) throw err;
      external?.throwIfAborted();
      // A paused decision restarts with the same prompt and retry allowance.
      if (pause?.aborted) continue;
      if (control && err instanceof FatalLLMError) throw new ProviderFailure(provider, model, 0);
      if (control?.onProviderFailure && !accounted) {
        const detail = providerDiagnostic(err, provider);
        if (detail) {
          err.providerDetail = detail;
          control.onProviderFailure({provider, model, player:playerName, attempt:attempt+1, ...detail});
        }
      }
      const status = fatalStatus(err);
      const failures = status && control ? (control.failures.get(provider) || 0) + 1 : 0;
      if (failures) control.failures.set(provider, failures);
      if (!accounted && !(err instanceof FatalLLMError)) {
        const usage = err.usage ?? err.error?.usage;
        const reported = usage && (usage.total_tokens || usage.input_tokens || usage.prompt_tokens ||
          usage.output_tokens || usage.completion_tokens || usage.cache_read_input_tokens || usage.cache_creation_input_tokens);
        if (status && !reported) {
          // Gateway rejection: count the HTTP call, with no inferred model work.
          trackTokens(gameId, {});
        } else {
          record(usage, '', 0, failures < 2);
        }
      }
      if (failures >= 2) {
        const failure = new ProviderFailure(provider, model, status);
        failure.providerDetail = err.providerDetail;
        throw failure;
      }
      if (attempt >= Math.min(1,retries) || (!control && status !== 403 && isFatalError(err))) throw err;
      attempt++;
      if (err.correction) {
        const last = messages.at(-1);
        messages = [...messages.slice(0,-1), {...last, content:last.content+'\n上次输出错误：'+err.correction+'。请纠正，只输出合法 JSON。'}];
      } else if (!deadline.aborted && ![400,401,404,422].includes(status)) {
        const ms = backoff(err);
        if (ms > 90000) throw Object.assign(new Error('服务商要求等待超过90秒，本次跳过。'), {providerDetail:err.providerDetail});
        const waitSignal = pause ? AbortSignal.any([external,pause].filter(Boolean)) : external;
        try {
          await delay(ms, undefined, {signal:waitSignal});
        } catch (abort) {
          external?.throwIfAborted();
          if (!pause?.aborted) throw abort;
          // Resume at the pending retry, without charging another attempt.
        }
      }
    }
  }
}

export async function askLLMSession({
  gameId,
  model,
  systemPrompt,
  userPrompt,
  playerName = 'Player',
  playerKey,
  parseResponse = (text) => text,
  sessionReply,
  retries = 1,
  round,
  historyRounds = 3,
  signal,
  maxTokens = 2048,
}) {
  systemPrompt += '\n请全程使用简体中文进行游戏。公开发言要自然简洁，像在和同桌玩家说话。所有解释、线索和私下分析都用中文。严格保留规定的英文字段名、动作代码、枚举值、数字编号和换行格式。';
  const session = getSession(gameId, playerKey || playerName, systemPrompt);
  trimContext(session, round, historyRounds);
  addUserMessage(session, userPrompt);
  try {
    const result = await requestDecision({gameId, model, systemPrompt:session.systemPrompt,
      messages:contextMessages(session), playerName, playerKey, parseResponse, retries, signal, maxTokens, session, sessionReply});
    if (Number.isInteger(round)) session.turns.push(round);
    return result;
  } catch (err) {
    session.messages.pop();
    throw err;
  }
}

export async function askLLM({
  gameId,
  model,
  systemPrompt,
  userPrompt,
  playerName = 'Player',
  parseResponse = (text) => text,
  retries = 1,
  signal,
  maxTokens = 2048,
}) {
  systemPrompt += '\n请全程使用简体中文进行游戏。公开发言要自然简洁，像在和同桌玩家说话。所有解释、线索和私下分析都用中文。严格保留规定的英文字段名、动作代码、枚举值、数字编号和换行格式。';
  return requestDecision({gameId, model, systemPrompt, messages:[{role:'user',content:userPrompt}],
    playerName, parseResponse, retries, signal, maxTokens});
}
