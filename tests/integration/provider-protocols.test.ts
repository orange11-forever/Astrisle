import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_PROVIDER_RESPONSE_BYTES,
  buildRequest,
  complete,
  normalizeResponse,
  validateArguments,
  type Message,
} from '../../packages/runtime/src/provider';
import type { ToolDefinition } from '../../packages/contracts/src/index';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

const sampleTool: ToolDefinition = {
  name: 'workspace_read',
  description: 'Read a workspace file',
  effect: 'read',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
};

async function startServer(handler: RequestListener): Promise<{ baseUrl: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1` };
}

describe('provider protocol normalization & request building', () => {
  it('coalesces consecutive tool messages into a single user message for Anthropic', () => {
    const messages: Message[] = [
      { role: 'system', content: 'System prompt' },
      { role: 'user', content: 'Read two files' },
      {
        role: 'assistant',
        content: '',
        native: [
          { type: 'tool_use', id: 'tu-1', name: 'workspace_read', input: { path: 'a.txt' } },
          { type: 'tool_use', id: 'tu-2', name: 'workspace_read', input: { path: 'b.txt' } },
        ],
      },
      { role: 'tool', callId: 'tu-1', name: 'workspace_read', content: '{"ok":true,"output":"A"}' },
      { role: 'tool', callId: 'tu-2', name: 'workspace_read', content: '{"ok":true,"output":"B"}' },
      { role: 'assistant', content: 'Done reading' },
      { role: 'tool', callId: 'tu-3', name: 'workspace_read', content: '{"ok":true,"output":"C"}' },
    ];
    const req = buildRequest(
      {
        kind: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-test',
        apiKey: 'test-key-12345678',
      },
      messages,
      [sampleTool],
    );
    expect(req.body.messages).toHaveLength(5);
    expect(req.body.messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tu-1', content: '{"ok":true,"output":"A"}' },
        { type: 'tool_result', tool_use_id: 'tu-2', content: '{"ok":true,"output":"B"}' },
      ],
    });
    expect(req.body.messages[4]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu-3', content: '{"ok":true,"output":"C"}' }],
    });
  });

  it('coalesces consecutive tool messages into a single user turn for Gemini', () => {
    const messages: Message[] = [
      { role: 'system', content: 'System prompt' },
      { role: 'user', content: 'Read two files' },
      {
        role: 'assistant',
        content: '',
        native: [
          { functionCall: { id: 'fc-1', name: 'workspace_read', args: { path: 'a.txt' } } },
          { functionCall: { id: 'fc-2', name: 'workspace_read', args: { path: 'b.txt' } } },
        ],
      },
      { role: 'tool', callId: 'fc-1', name: 'workspace_read', content: '{"ok":true,"output":"A"}' },
      { role: 'tool', callId: 'fc-2', name: 'workspace_read', content: '{"ok":true,"output":"B"}' },
    ];
    const req = buildRequest(
      {
        kind: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-test',
        apiKey: 'test-key-12345678',
      },
      messages,
      [sampleTool],
    );
    expect(req.body.contents).toHaveLength(3);
    expect(req.body.contents[2]).toEqual({
      role: 'user',
      parts: [
        {
          functionResponse: {
            name: 'workspace_read',
            id: 'fc-1',
            response: { output: '{"ok":true,"output":"A"}' },
          },
        },
        {
          functionResponse: {
            name: 'workspace_read',
            id: 'fc-2',
            response: { output: '{"ok":true,"output":"B"}' },
          },
        },
      ],
    });
  });

  it('joins OpenAI-compatible array content parts instead of dropping to empty string', () => {
    const normalized = normalizeResponse('openai-compatible', {
      choices: [
        {
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Part one.' },
              { type: 'image_url', image_url: { url: 'https://example.com/x.png' } },
              { type: 'text', text: 'Part two.' },
            ],
          },
        },
      ],
    });
    expect(normalized.text).toBe('Part one.\nPart two.');
  });

  it('parses normalized token usage across all four protocols', () => {
    const openai = normalizeResponse('openai-compatible', {
      choices: [{ message: { content: 'ok' } }],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 45,
        prompt_tokens_details: { cached_tokens: 30 },
      },
    });
    expect(openai.usage).toEqual({ inputTokens: 120, outputTokens: 45, cachedTokens: 30 });

    const responses = normalizeResponse('openai-responses', {
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
      usage: {
        input_tokens: 200,
        output_tokens: 80,
        input_tokens_details: { cached_tokens: 50 },
      },
    });
    expect(responses.usage).toEqual({ inputTokens: 200, outputTokens: 80, cachedTokens: 50 });

    const anthropic = normalizeResponse('anthropic', {
      content: [{ type: 'text', text: 'ok' }],
      usage: {
        input_tokens: 300,
        output_tokens: 90,
        cache_read_input_tokens: 100,
      },
    });
    expect(anthropic.usage).toEqual({ inputTokens: 300, outputTokens: 90, cachedTokens: 100 });

    const gemini = normalizeResponse('gemini', {
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      usageMetadata: {
        promptTokenCount: 400,
        candidatesTokenCount: 110,
        cachedContentTokenCount: 60,
      },
    });
    expect(gemini.usage).toEqual({ inputTokens: 400, outputTokens: 110, cachedTokens: 60 });
  });

  it('enforces minItems, maxItems, and maxLength in validateArguments', () => {
    const schema = {
      type: 'object',
      properties: {
        tags: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', maxLength: 5 } },
        note: { type: 'string', maxLength: 10 },
      },
      required: ['tags', 'note'],
      additionalProperties: false,
    };
    expect(() => validateArguments({ tags: ['ok'], note: '1234567890' }, schema)).not.toThrow();
    expect(() => validateArguments({ tags: [], note: 'ok' }, schema)).toThrow(/at least 1 items/);
    expect(() => validateArguments({ tags: ['a', 'b', 'c'], note: 'ok' }, schema)).toThrow(
      /at most 2 items/,
    );
    expect(() => validateArguments({ tags: ['toolong'], note: 'ok' }, schema)).toThrow(
      /length at most 5/,
    );
    expect(() => validateArguments({ tags: ['ok'], note: '01234567890' }, schema)).toThrow(
      /length at most 10/,
    );
  });
});

describe('provider transport resilience & diagnostics', () => {
  it('rejects response bodies exceeding the 16 MiB cap', async () => {
    expect(MAX_PROVIDER_RESPONSE_BYTES).toBe(16 * 1024 * 1024);
    const { baseUrl } = await startServer((req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      const chunk = Buffer.alloc(1024 * 1024, 'a');
      res.write('{"choices":[{"message":{"content":"');
      for (let i = 0; i < 17; i++) res.write(chunk);
      res.end('"}}]}');
    });
    await expect(
      complete(
        { kind: 'openai-compatible', baseUrl, model: 'fixture', apiKey: 'test-key-12345678' },
        [{ role: 'user', content: 'hi' }],
        [],
        new AbortController().signal,
      ),
    ).rejects.toThrow(/byte limit/i);
  });

  it('retries HTTP 429 respecting Retry-After and retries TimeoutError unless caller aborted', async () => {
    let attempts = 0;
    const { baseUrl } = await startServer(async (req, res) => {
      for await (const _chunk of req) {
        /* drain */
      }
      attempts++;
      if (attempts === 1) {
        res.writeHead(429, { 'retry-after': '0', 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'rate limited' }));
        return;
      }
      if (attempts === 2) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (!res.writableEnded) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: 'too late' } }] }));
        }
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'recovered' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      );
    });

    const result = await complete(
      { kind: 'openai-compatible', baseUrl, model: 'fixture', apiKey: 'test-key-12345678' },
      [{ role: 'user', content: 'hello' }],
      [],
      new AbortController().signal,
      { timeoutMs: 80 },
    );
    expect(attempts).toBe(3);
    expect(result.text).toBe('recovered');
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });

    // Caller abort must not retry.
    let abortAttempts = 0;
    const { baseUrl: abortUrl } = await startServer((req, res) => {
      req.resume();
      abortAttempts++;
      setTimeout(() => {
        if (!res.writableEnded) res.end('{}');
      }, 500);
    });
    const caller = new AbortController();
    setTimeout(() => caller.abort(new Error('caller cancelled')), 30);
    await expect(
      complete(
        {
          kind: 'openai-compatible',
          baseUrl: abortUrl,
          model: 'fixture',
          apiKey: 'test-key-12345678',
        },
        [{ role: 'user', content: 'hello' }],
        [],
        caller.signal,
        { timeoutMs: 5000 },
      ),
    ).rejects.toThrow(/caller cancelled/i);
    expect(abortAttempts).toBe(1);
  });

  it('includes a bounded redacted snippet on non-2xx HTTP errors', async () => {
    const providerKey = 'custom-provider-secret-9999';
    const { baseUrl } = await startServer(async (req, res) => {
      for await (const _chunk of req) {
        /* drain */
      }
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end(
        `Invalid request using Bearer tok_1234567890abcdef and key ${providerKey} and sk-live1234567890ab ` +
          'x'.repeat(1000),
      );
    });
    let message = '';
    try {
      await complete(
        { kind: 'openai-compatible', baseUrl, model: 'fixture', apiKey: providerKey },
        [{ role: 'user', content: 'hi' }],
        [],
        new AbortController().signal,
      );
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toMatch(/^Provider HTTP 400: /);
    expect(message).toContain('[REDACTED]');
    expect(message).not.toContain('tok_1234567890abcdef');
    expect(message).not.toContain(providerKey);
    expect(message).not.toContain('sk-live1234567890ab');
    expect(message.length).toBeLessThanOrEqual('Provider HTTP 400: '.length + 512);
  });
});
