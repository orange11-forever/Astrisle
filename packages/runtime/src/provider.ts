import { randomUUID } from 'node:crypto';
import type { ProviderInput, TokenUsage, ToolDefinition } from '../../contracts/src/index';
import { redact } from '../../executor/src/process';

export const MAX_PROVIDER_RESPONSE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_PROVIDER_TIMEOUT_MS = 120_000;
const MAX_ERROR_SNIPPET_CHARS = 512;
const MAX_ERROR_SNIPPET_BYTES = 4096;
const MAX_RETRY_AFTER_MS = 5_000;
const RETRY_BASE_DELAYS_MS = [200, 500, 1000] as const;

export interface CompleteOptions {
  /** Rebuild transient context for each network attempt without mutating conversation history. */
  prepareMessages?: (messages: Message[], signal: AbortSignal) => Promise<Message[]>;
  /** Paid one-shot requests opt out of the ordinary work retry policy. */
  maxAttempts?: 1 | 3;
  timeoutMs?: number;
  maxResponseBytes?: number;
}
export interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
}
export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  calls?: Call[];
  callId?: string;
  name?: string;
  native?: unknown;
}
export interface ModelResult {
  text: string;
  calls: Call[];
  native?: unknown;
  usage?: TokenUsage;
  /** Work can still accumulate the known side, but cost summaries must not infer a zero. */
  usageIncomplete?: boolean;
}
type Kind = ProviderInput['kind'];
type Json = Record<string, any>;
function obj(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Provider returned an invalid object');
  return value as Json;
}
function array(value: unknown): any[] {
  if (!Array.isArray(value)) throw new Error('Provider returned an invalid array');
  return value;
}
function args(value: unknown): Record<string, unknown> {
  return obj(typeof value === 'string' ? JSON.parse(value) : value);
}
function call(id: unknown, name: unknown, input: unknown): Call {
  if (typeof name !== 'string' || !name) throw new Error('Invalid tool call name');
  return {
    id: typeof id === 'string' ? id : randomUUID(),
    name,
    args: args(input),
  };
}
export function validateEndpoint(baseUrl: string): URL {
  const u = new URL(baseUrl);
  if (u.username || u.password || u.hash || u.search)
    throw new Error('Provider URL cannot contain credentials, query, or fragment');
  if (
    u.protocol !== 'https:' &&
    !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
  )
    throw new Error('Provider requires HTTPS (loopback HTTP is allowed)');
  return u;
}
function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}
function parseUsage(
  inputTokens: unknown,
  outputTokens: unknown,
  cachedTokens?: unknown,
): Pick<ModelResult, 'usage' | 'usageIncomplete'> {
  const input = nonNegativeInt(inputTokens);
  const output = nonNegativeInt(outputTokens);
  if (input === undefined && output === undefined) return {};
  const cached = nonNegativeInt(cachedTokens);
  return {
    usage: {
      inputTokens: input ?? 0,
      outputTokens: output ?? 0,
      ...(cached !== undefined ? { cachedTokens: cached } : {}),
    },
    ...((input === undefined || output === undefined) && { usageIncomplete: true }),
  };
}
function extractOpenAIText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (part): part is { type: string; text: string } =>
        Boolean(part) &&
        typeof part === 'object' &&
        (part as Json).type === 'text' &&
        typeof (part as Json).text === 'string',
    )
    .map((part) => part.text)
    .join('\n');
}
export function normalizeResponse(kind: Kind, payload: unknown): ModelResult {
  const p = obj(payload);
  if (p.error) throw new Error('Provider returned an error');
  if (kind === 'openai-compatible') {
    const m = obj(array(p.choices)[0]?.message);
    const usage = parseUsage(
      p.usage?.prompt_tokens,
      p.usage?.completion_tokens,
      p.usage?.prompt_tokens_details?.cached_tokens,
    );
    return {
      text: extractOpenAIText(m.content),
      calls: (m.tool_calls == null ? [] : array(m.tool_calls)).map((c) =>
        call(c.id, c.function?.name, c.function?.arguments),
      ),
      native: m,
      ...usage,
    };
  }
  if (kind === 'openai-responses') {
    const blocks = array(p.output);
    const usage = parseUsage(
      p.usage?.input_tokens,
      p.usage?.output_tokens,
      p.usage?.input_tokens_details?.cached_tokens,
    );
    return {
      text: blocks
        .filter((b) => b.type === 'message')
        .flatMap((b) => b.content ?? [])
        .filter((b) => b.type === 'output_text')
        .map((b) => b.text)
        .join('\n'),
      calls: blocks
        .filter((b) => b.type === 'function_call')
        .map((c) => call(c.call_id, c.name, c.arguments)),
      native: blocks,
      ...usage,
    };
  }
  if (kind === 'anthropic') {
    const blocks = array(p.content);
    const usage = parseUsage(
      p.usage?.input_tokens,
      p.usage?.output_tokens,
      p.usage?.cache_read_input_tokens,
    );
    return {
      text: blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n'),
      calls: blocks.filter((b) => b.type === 'tool_use').map((c) => call(c.id, c.name, c.input)),
      native: blocks,
      ...usage,
    };
  }
  if (kind === 'gemini') {
    const parts = array(array(p.candidates)[0]?.content?.parts);
    const usage = parseUsage(
      p.usageMetadata?.promptTokenCount,
      p.usageMetadata?.candidatesTokenCount,
      p.usageMetadata?.cachedContentTokenCount,
    );
    return {
      text: parts
        .filter((b) => typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n'),
      calls: parts
        .filter((b) => b.functionCall)
        .map((c) => call(c.functionCall.id, c.functionCall.name, c.functionCall.args)),
      native: parts,
      ...usage,
    };
  }
  throw new Error('Unsupported provider protocol');
}
export function buildRequest(
  settings: ProviderInput & {
    apiKey: string;
  },
  messages: Message[],
  tools: ToolDefinition[],
): {
  url: string;
  headers: Record<string, string>;
  body: Json;
} {
  validateEndpoint(settings.baseUrl);
  if (!settings.model.trim()) throw new Error('A provider model is required');
  const base = settings.baseUrl.replace(/\/$/, ''),
    headers: Record<string, string> = {
      'content-type': 'application/json',
    };
  const functions = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
  if (settings.kind === 'openai-compatible') {
    headers.authorization = `Bearer ${settings.apiKey}`;
    return {
      url: `${base}/chat/completions`,
      headers,
      body: {
        model: settings.model,
        messages: messages.map((m) => ({
          role: m.role,
          content: m.content,
          ...(m.role === 'assistant' &&
          m.native &&
          typeof m.native === 'object' &&
          'reasoning_content' in m.native &&
          typeof m.native.reasoning_content === 'string'
            ? { reasoning_content: m.native.reasoning_content }
            : {}),
          ...(m.calls?.length
            ? {
                tool_calls: m.calls.map((c) => ({
                  id: c.id,
                  type: 'function',
                  function: {
                    name: c.name,
                    arguments: JSON.stringify(c.args),
                  },
                })),
              }
            : {}),
          ...(m.callId
            ? {
                tool_call_id: m.callId,
              }
            : {}),
        })),
        ...(tools.length
          ? {
              tools: functions.map((f) => ({
                type: 'function',
                function: f,
              })),
              tool_choice: 'auto',
            }
          : {}),
      },
    };
  }
  if (settings.kind === 'openai-responses') {
    headers.authorization = `Bearer ${settings.apiKey}`;
    const input = messages.flatMap((m) =>
      m.role === 'tool'
        ? [
            {
              type: 'function_call_output',
              call_id: m.callId,
              output: m.content,
            },
          ]
        : m.role === 'assistant' && m.native
          ? (m.native as any[])
          : [
              {
                role: m.role,
                content: m.content,
              },
            ],
    );
    return {
      url: `${base}/responses`,
      headers,
      body: {
        model: settings.model,
        input,
        ...(tools.length
          ? {
              tools: functions.map((f) => ({
                type: 'function',
                ...f,
                strict: false,
              })),
            }
          : {}),
      },
    };
  }
  if (settings.kind === 'anthropic') {
    headers['x-api-key'] = settings.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    const conversation: Array<{ role: string; content: unknown }> = [];
    let previousWasTool = false;
    for (const m of messages) {
      if (m.role === 'system') continue;
      if (m.role === 'tool') {
        const block = {
          type: 'tool_result',
          tool_use_id: m.callId,
          content: m.content,
        };
        if (previousWasTool) {
          (conversation[conversation.length - 1].content as unknown[]).push(block);
        } else {
          conversation.push({ role: 'user', content: [block] });
          previousWasTool = true;
        }
      } else {
        previousWasTool = false;
        conversation.push(
          m.role === 'assistant' && m.native
            ? {
                role: 'assistant',
                content: m.native,
              }
            : {
                role: m.role,
                content: m.content,
              },
        );
      }
    }
    return {
      url: `${base}/messages`,
      headers,
      body: {
        model: settings.model,
        max_tokens: 8192,
        system: messages
          .filter((m) => m.role === 'system')
          .map((m) => m.content)
          .join('\n'),
        messages: conversation,
        ...(tools.length
          ? {
              tools: tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters,
              })),
            }
          : {}),
      },
    };
  }
  if (settings.kind === 'gemini') {
    headers['x-goog-api-key'] = settings.apiKey;
    const contents: Array<{ role: string; parts: unknown }> = [];
    let previousWasTool = false;
    for (const m of messages) {
      if (m.role === 'system') continue;
      if (m.role === 'tool') {
        const part = {
          functionResponse: {
            name: m.name,
            id: m.callId,
            response: {
              output: m.content,
            },
          },
        };
        if (previousWasTool) {
          (contents[contents.length - 1].parts as unknown[]).push(part);
        } else {
          contents.push({ role: 'user', parts: [part] });
          previousWasTool = true;
        }
      } else {
        previousWasTool = false;
        contents.push({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts:
            m.role === 'assistant' && m.native
              ? m.native
              : [
                  {
                    text: m.content,
                  },
                ],
        });
      }
    }
    return {
      url: `${base}/models/${encodeURIComponent(settings.model)}:generateContent`,
      headers,
      body: {
        contents,
        systemInstruction: {
          parts: [
            {
              text: messages
                .filter((m) => m.role === 'system')
                .map((m) => m.content)
                .join('\n'),
            },
          ],
        },
        ...(tools.length
          ? {
              tools: [
                {
                  functionDeclarations: functions,
                },
              ],
            }
          : {}),
      },
    };
  }
  throw new Error('Unsupported provider protocol');
}
/** Throws on unknown arguments before any side effects. Supports the tool registry's JSON Schema subset. */
export function validateArguments(
  value: unknown,
  schema: Record<string, unknown>,
  path = 'arguments',
): void {
  const s = schema as Json;
  if (s.enum && !s.enum.includes(value)) throw new Error(`${path}: invalid enum`);
  if (s.type === 'object') {
    const v = obj(value);
    for (const key of s.required ?? [])
      if (!(key in v)) throw new Error(`${path}.${key}: required`);
    for (const [key, item] of Object.entries(v)) {
      if (s.properties?.[key]) validateArguments(item, s.properties[key], `${path}.${key}`);
      else if (s.additionalProperties === false) throw new Error(`${path}.${key}: unknown`);
    }
  }
  if (s.type === 'array') {
    if (!Array.isArray(value)) throw new Error(`${path}: expected array`);
    if (typeof s.minItems === 'number' && value.length < s.minItems)
      throw new Error(`${path}: expected at least ${s.minItems} items`);
    if (typeof s.maxItems === 'number' && value.length > s.maxItems)
      throw new Error(`${path}: expected at most ${s.maxItems} items`);
    for (const item of value) validateArguments(item, s.items ?? {}, path);
  }
  if (s.type === 'string') {
    if (typeof value !== 'string') throw new Error(`${path}: expected string`);
    if (typeof s.maxLength === 'number' && value.length > s.maxLength)
      throw new Error(`${path}: expected length at most ${s.maxLength}`);
  }
  if (s.type === 'boolean' && typeof value !== 'boolean')
    throw new Error(`${path}: expected boolean`);
  if (
    ['number', 'integer'].includes(s.type) &&
    (typeof value !== 'number' ||
      !Number.isFinite(value) ||
      (s.type === 'integer' && !Number.isInteger(value)))
  )
    throw new Error(`${path}: expected number`);
}
function redactText(text: string, extraSecrets?: readonly string[]): string {
  let cleaned = redact(text, extraSecrets);
  if (extraSecrets) {
    for (const secret of extraSecrets) {
      if (secret.length >= 8) cleaned = cleaned.replaceAll(secret, '[REDACTED]');
    }
  }
  return cleaned;
}
function parseRetryAfterMs(headers: Headers): number | undefined {
  const raw = headers.get('retry-after')?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    return Math.min(Math.max(0, Number(raw) * 1000), MAX_RETRY_AFTER_MS);
  }
  const timestamp = Date.parse(raw);
  if (Number.isFinite(timestamp)) {
    return Math.min(Math.max(0, timestamp - Date.now()), MAX_RETRY_AFTER_MS);
  }
  return undefined;
}
function retryDelayMs(attempt: number, headers?: Headers): number {
  const retryAfter = headers ? parseRetryAfterMs(headers) : undefined;
  if (retryAfter !== undefined) return retryAfter;
  const base = RETRY_BASE_DELAYS_MS[Math.min(attempt, RETRY_BASE_DELAYS_MS.length - 1)];
  const jitter = Math.floor(Math.random() * 50);
  return base + jitter;
}
async function readBoundedText(
  response: Response,
  limit: number,
  signal: AbortSignal,
): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && Number(contentLength) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Provider response exceeded ${limit} byte limit`);
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > limit) {
      throw new Error(`Provider response exceeded ${limit} byte limit`);
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(`Provider response exceeded ${limit} byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}
async function readErrorSnippet(
  response: Response,
  extraSecrets: readonly string[] | undefined,
  signal: AbortSignal,
): Promise<string> {
  try {
    let raw = '';
    if (!response.body) {
      raw = (await response.text()).slice(0, MAX_ERROR_SNIPPET_BYTES);
    } else {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (total < MAX_ERROR_SNIPPET_BYTES) {
          if (signal.aborted) break;
          const { done, value } = await reader.read();
          if (done) break;
          const remaining = MAX_ERROR_SNIPPET_BYTES - total;
          const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
          chunks.push(slice);
          total += slice.byteLength;
          if (total >= MAX_ERROR_SNIPPET_BYTES) {
            await reader.cancel().catch(() => {});
            break;
          }
        }
      } finally {
        reader.releaseLock();
      }
      raw = Buffer.concat(chunks, total).toString('utf8');
    }
    const compact = raw.replace(/\s+/g, ' ').trim();
    if (!compact) return '';
    return redactText(compact, extraSecrets).slice(0, MAX_ERROR_SNIPPET_CHARS);
  } catch {
    return '';
  }
}
export async function complete(
  settings: ProviderInput & {
    apiKey: string;
  },
  messages: Message[],
  tools: ToolDefinition[],
  signal: AbortSignal,
  options: CompleteOptions = {},
): Promise<ModelResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_PROVIDER_RESPONSE_BYTES;
  const extraSecrets = settings.apiKey.length >= 8 ? [settings.apiKey] : undefined;
  const maxAttempts = options.maxAttempts ?? 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    signal.throwIfAborted();
    const attemptTimeout = AbortSignal.timeout(timeoutMs);
    const attemptSignal = AbortSignal.any([signal, attemptTimeout]);
    const outgoing = options.prepareMessages
      ? await options.prepareMessages(messages, attemptSignal)
      : messages;
    attemptSignal.throwIfAborted();
    const request = buildRequest(settings, outgoing, tools);
    try {
      const response = await fetch(request.url, {
        method: 'POST',
        headers: request.headers,
        body: JSON.stringify(request.body),
        signal: attemptSignal,
        redirect: 'error',
      });
      if (!response.ok) {
        if ((response.status === 429 || response.status >= 500) && attempt + 1 < maxAttempts) {
          await response.body?.cancel().catch(() => {});
          await delay(retryDelayMs(attempt, response.headers), signal);
          continue;
        }
        const snippet = await readErrorSnippet(response, extraSecrets, attemptSignal);
        throw new Error(
          snippet
            ? `Provider HTTP ${response.status}: ${snippet}`
            : `Provider HTTP ${response.status}`,
        );
      }
      const raw = await readBoundedText(response, maxResponseBytes, attemptSignal);
      return normalizeResponse(settings.kind, JSON.parse(raw));
    } catch (e) {
      if (signal.aborted) throw e;
      const isTimeout = attemptTimeout.aborted || (e instanceof Error && e.name === 'TimeoutError');
      // No tool calls have escaped normalization when response JSON is malformed.
      if (
        attempt + 1 < maxAttempts &&
        (e instanceof TypeError || e instanceof SyntaxError || isTimeout)
      ) {
        await delay(retryDelayMs(attempt), signal);
        continue;
      }
      throw e;
    }
  }
  throw new Error('Provider retry limit reached');
}
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, {
      once: true,
    });
  });
}
