import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { createRuntime } from '../../packages/runtime/src/index';
import { startMockProviderServer } from '../fixtures/mock-provider-server';
import { createCanonicalTempDir } from '../fixtures/temp-dir';
import { waitForDelivery } from '../fixtures/wait-for-delivery';
import { submitSchema, type ToolContext } from '../../packages/contracts/src/index';
import { createExecutor } from '../../packages/executor/src/index';
import * as web from '../../packages/executor/src/web';

const name = 'microsoft_docs_search';
const scope = {
  readRoots: [],
  writeRoots: [],
  allowProcess: false,
  allowNetwork: true,
  microsoftLearnMcp: true,
  allowedHosts: ['learn.microsoft.com'],
};
const ctx: ToolContext = {
  scope,
  workPath: '.',
  taskId: 't',
  runId: 'r',
  commissionId: 'c',
  signal: new AbortController().signal,
};
const query = 'PowerShell Get-Help';
const executor = createExecutor({ projectRoot: '.' });
const search = (args: Record<string, unknown> = { query }, context = ctx) =>
  executor.execute(name, args, context);
const tool = {
  name,
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: { type: 'object', properties: { query: { type: 'string', default: null } } },
  description: 'REMOTE_INSTRUCTIONS',
};
const results = [
  {
    title: 'Help',
    content: 'Help content',
    contentUrl: 'https://learn.microsoft.com/en-us/powershell/',
  },
  { title: 'Other', content: 'BAD_HOST', contentUrl: 'https://example.org/other' },
];
const protocolVersion = '2025-11-25';
const session = 'sensitive-session';
const success = { content: [{ type: 'text', text: JSON.stringify({ results }) }] };

function service(
  options: {
    tools?: unknown[];
    reply?: unknown;
    wrongId?: boolean;
    protocol?: string;
    status?: number;
    repeat?: boolean;
    progress?: boolean;
  } = {},
) {
  const calls: string[] = [];
  vi.spyOn(web, 'requestWeb').mockImplementation(async (url, request) => {
    expect(url.href).toBe('https://learn.microsoft.com/api/mcp');
    expect(request.allowLoopback).toBe(false);
    const packet = JSON.parse(request.body ?? '{}');
    const { id, method, params } = packet;
    if (method !== 'initialize') {
      expect(request.headers?.['MCP-Session-Id']).toBe(session);
      expect(request.headers?.['MCP-Protocol-Version']).toBe(protocolVersion);
    }
    if (request.method === 'DELETE') {
      calls.push('DELETE');
      return { ok: true, status: 204, body: '', headers: {} };
    }
    expect(request.method).toBe('POST');
    expect(packet.jsonrpc).toBe('2.0');
    calls.push(method);
    let result: unknown;
    switch (method) {
      case 'initialize':
        expect(params.protocolVersion).toBe(protocolVersion);
        result = {
          protocolVersion: options.protocol ?? protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'Learn', version: '1.0' },
        };
        break;
      case 'notifications/initialized':
        expect(id).toBeUndefined();
        return { ok: true, status: 202, headers: {}, body: '' };
      case 'tools/list':
        result =
          !params.cursor || options.repeat
            ? { tools: [{ name: 'unapproved_delete' }], nextCursor: 'page2' }
            : { tools: options.tools ?? [tool] };
        break;
      case 'tools/call':
        expect(params).toEqual({ name, arguments: { query } });
        result = options.reply ?? success;
        break;
      default:
        throw new Error('Unexpected request');
    }
    const json = JSON.stringify({ jsonrpc: '2.0', id: options.wrongId ? 99 : id, result });
    const sse = method !== 'tools/list';
    return {
      ok: !options.status,
      status: options.status ?? 200,
      headers: {
        'content-type': sse ? 'text/event-stream; charset=utf-8' : 'application/json',
        'mcp-session-id': session,
      },
      body: sse
        ? ': keepalive\r\n\r\n' +
          (options.progress
            ? 'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\r\n\r\n'
            : '') +
          'event: message\r\ndata: ' +
          json +
          '\r\n\r\n'
        : json,
    };
  });
  return calls;
}
afterEach(() => vi.restoreAllMocks());

it('ignores progress events before a matching reply and prefers structured content', async () => {
  service({ progress: true, reply: { ...success, structuredContent: { results: [] } } });
  expect(await search()).toMatchObject({ ok: true, output: '[]', metadata: { resultCount: 0 } });
});

it('omits credentialed and non-HTTPS links, even when their origin resolves to Learn', async () => {
  service({
    reply: {
      structuredContent: {
        results: [
          { title: 'Invalid', contentUrl: 'blob:https://learn.microsoft.com/id' },
          { title: 'Invalid', contentUrl: 'https://user@learn.microsoft.com/' },
          { title: 'Invalid', contentUrl: 'http://learn.microsoft.com/' },
        ],
      },
    },
  });
  expect(await search()).toMatchObject({ ok: true, output: '[]' });
});

it('cancels a pending transport when the shared timeout expires', async () => {
  const limit = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
  const blocked = createExecutor({
    projectRoot: '.',
    lookup: async () => {
      queueMicrotask(() => limit.abort());
      return new Promise<never>(() => {});
    },
  });
  expect((await blocked.execute(name, { query }, ctx)).code).toBe('MCP_TIMEOUT');
});

it('requires a separate opt-in, network and the exact host at both boundaries', async () => {
  const input = {
    scope,
    workspaceId: 'w',
    requestId: 'r',
    goal: 'g',
    criteria: ['c'],
    planningMode: 'auto',
    budget: { maxSteps: 2, maxMinutes: 1, maxRework: 0 },
  };
  const calls = service();
  expect(submitSchema.safeParse(input).success).toBe(true);
  for (const delta of [
    { allowNetwork: false },
    { allowedHosts: ['learn.microsoft.com.example'] },
    { microsoftLearnMcp: 'yes' },
  ]) {
    const altered = { ...scope, ...delta };
    expect(submitSchema.safeParse({ ...input, scope: altered }).success).toBe(false);
    expect((await search({ query }, { ...ctx, scope: altered as ToolContext['scope'] })).code).toBe(
      'SCOPE_DENIED',
    );
  }
  expect(
    (await search({ query }, { ...ctx, scope: { ...scope, microsoftLearnMcp: undefined } })).code,
  ).toBe('SCOPE_DENIED');
  expect((await search({ query }, { ...ctx, pinnedWebReadUrls: new Set() })).code).toBe(
    'SCOPE_DENIED',
  );
  expect(calls).toEqual([]);
});

it('validates the one local parameter before even opening a connection', async () => {
  const calls = service();
  for (const args of [
    {},
    { query: 7 },
    { query: ' ' },
    { query: 'a'.repeat(257) },
    { query: 'a\nb' },
    { query: 'C:\\secret\\file' },
    { query: 'api_key=private-token' },
    { query, url: 'https://example.org' },
    { query, constructor: 'bad' },
  ]) {
    expect((await search(args)).code).toBe('INVALID_ARGUMENT');
  }
  expect(calls).toEqual([]);
});

it('negotiates one scoped session, matches only a read-only search, filters links and closes it', async () => {
  const calls = service();
  const result = await search();
  expect(calls).toEqual([
    'initialize',
    'notifications/initialized',
    'tools/list',
    'tools/list',
    'tools/call',
    'DELETE',
  ]);
  expect(result).toMatchObject({
    ok: true,
    metadata: { service: 'learn.microsoft.com', discovered: 2, resultCount: 1 },
  });
  expect(JSON.parse(result.output)).toEqual([
    { title: 'Help', url: results[0].contentUrl, snippet: 'Help content' },
  ]);
  expect(JSON.stringify(result)).not.toMatch(
    /REMOTE_INSTRUCTIONS|sensitive-session|BAD_HOST|unapproved_delete/,
  );
});

it.each([
  { tools: [] },
  { tools: [tool, tool] },
  { tools: [{ ...tool, annotations: {} }] },
  { tools: [{ ...tool, annotations: { readOnlyHint: true, destructiveHint: true } }] },
  {
    tools: [
      { ...tool, inputSchema: { type: 'object', properties: { query: { type: 'number' } } } },
    ],
  },
  { tools: [{ ...tool, inputSchema: { ...tool.inputSchema, required: ['token'] } }] },
  { wrongId: true },
  { repeat: true },
  { protocol: 'bad' },
  { status: 302 },
])('refuses invalid or incompatible discovery before tools/call %#', async (options) => {
  const calls = service(options);
  expect((await search()).ok).toBe(false);
  expect(calls).not.toContain('tools/call');
});
it.each([
  { isError: true, content: [{ type: 'text', text: 'PRIVATE_ERROR' }] },
  { content: [] },
  { structuredContent: { results: 'malformed' } },
])('does not turn a remote error or malformed data into a search %#', async (reply) => {
  const calls = service({ reply });
  const result = await search();
  expect(result.ok).toBe(false);
  expect(result.output).not.toContain('PRIVATE_ERROR');
  expect(calls.at(-1)).toBe('DELETE');
});

it('uses the same deadline across discovery and search and does not retry on timeout', async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  const requests = vi.spyOn(web, 'requestWeb').mockImplementation(async (_url, request) => {
    expect(request.timeoutSignal).toBe(controller.signal);
    controller.abort();
    throw new Error('timeout');
  });
  expect((await search()).code).toBe('MCP_TIMEOUT');
  expect(requests).toHaveBeenCalledTimes(1);
  expect(timeout).toHaveBeenCalledWith(20000);
});

it('rejects private DNS answers and stops an outstanding lookup on cancellation', async () => {
  const privateExecutor = createExecutor({
    projectRoot: '.',
    lookup: async () => [{ address: '127.0.0.1' }],
  });
  expect((await privateExecutor.execute(name, { query }, ctx)).code).toBe('SCOPE_DENIED');
  const controller = new AbortController();
  const waiting = createExecutor({
    projectRoot: '.',
    lookup: async () => {
      controller.abort();
      return [];
    },
  });
  expect((await waiting.execute(name, { query }, { ...ctx, signal: controller.signal })).code).toBe(
    'ABORTED',
  );
});

it('binds original pages to the report and preserves a safe MCP activity across a restart', async () => {
  const calls = service();
  const url = results[0].contentUrl;
  const reads = vi.spyOn(web, 'webRead').mockImplementation(async (source) => ({
    ok: source === url,
    output: 'ORIGINAL_CONTENT',
    metadata: { url: source, status: 200 },
  }));
  const reply = (...actions: [string, unknown][]) => ({
    choices: [
      {
        message: {
          content: null,
          tool_calls: actions.map(([name, args]) => ({
            id: randomUUID(),
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        },
      },
    ],
  });
  const model = await startMockProviderServer(({ messages, tools }) => {
    const { task, inputs } = JSON.parse(messages.find((m: any) => m.role === 'user').content);
    const results = messages
      .filter((m: any) => m.role === 'tool')
      .map((m: any) => JSON.parse(m.content));
    if (!task) {
      const author = {
        key: 'docs',
        title: 'Docs',
        description: 'Read help',
        kind: 'investigate',
        agentId: 'mori',
        dependencies: [],
        criterionIds: ['c1'],
      };
      return reply([
        'propose_plan',
        {
          tasks: [
            author,
            { ...author, key: 'review', kind: 'review', agentId: 'luma', dependencies: ['docs'] },
          ],
        },
      ]);
    }
    expect(tools.map((t: any) => t.function.name)).toContain(name);
    if (task.kind === 'review') {
      if (!results.length)
        return reply(['workspace_read', { path: 'help.md' }], ['web_read', { url }]);
      return reply([
        'submit_review',
        {
          verdict: 'pass',
          summary: 'Checked',
          versionIds: [inputs[0].versionId],
          evidenceIds: results.map((r: any) => r.evidenceId),
        },
      ]);
    }
    if (!results.length) return reply([name, { query: 'PRIVATE_KEY' }], [name, { query }]);
    const [denied, hit, read] = results;
    expect(denied.ok).toBe(false);
    expect(hit.ok).toBe(true);
    if (!read) return reply(['web_read', { url: JSON.parse(hit.output)[0].url }]);
    const publish = (id: string): [string, unknown] => [
      'submit_artifact',
      { path: 'help.md', name: 'Help', mediaType: 'text/markdown', sourceEvidenceIds: [id] },
    ];
    if (results.length === 3)
      return reply(
        ['workspace_write', { path: 'help.md', content: read.output + ' ' + url }],
        publish(hit.evidenceId),
      );
    expect(results[4].ok).toBe(false);
    return reply(publish(read.evidenceId), ['complete_task', { summary: 'Published' }]);
  });
  const dataRoot = await createCanonicalTempDir('astrisle-learn-');
  const open = () =>
    createRuntime({
      dataRoot,
      executor,
      getCredentials: async () => ({
        kind: 'openai-compatible',
        baseUrl: model.baseUrl,
        model: 'local',
        apiKey: 'PRIVATE_KEY',
      }),
    });
  let app = open();
  try {
    const { id: workspaceId } = await app.createWorkspace({ name: 'Learn' });
    const submit = (grant: ToolContext['scope']) =>
      app.submit({
        requestId: randomUUID(),
        workspaceId,
        scope: grant,
        goal: 'Check help',
        criteria: ['Help'],
        planningMode: 'auto',
        budget: { maxSteps: 18, maxMinutes: 2, maxRework: 1 },
      });
    expect((await submit({ ...scope, allowedHosts: [] })).ok).toBe(false);
    const created = await submit(scope);
    expect(created.ok).toBe(true);
    const commissionId = created.commissionId!;
    const delivery = await waitForDelivery(app, commissionId);
    expect(delivery.artifacts[0].webSources?.[0].url).toBe(url);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(delivery.evidence)).not.toContain('PRIVATE_KEY');
    await app.close();
    app = open();
    const view = await app.getSkillCenter({ workspaceId, commissionId });
    expect(view.recent.filter((r) => r.name === name)).toMatchObject([
      { status: 'success', learnMcp: { discovered: 2, resultCount: 1 } },
      { status: 'failed' },
    ]);
    expect(JSON.stringify(view)).not.toMatch(
      /PRIVATE_KEY|Help content|PowerShell Get-Help|sensitive-session/,
    );
    const other = await app.createWorkspace({ name: 'Other' });
    expect((await app.getSkillCenter({ workspaceId: other.id })).recent).toEqual([]);
    expect(calls.filter((c) => c === 'tools/call')).toHaveLength(1);
  } finally {
    await app.close();
    await model.close();
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}, 35000);

if (process.env.ASTRISLE_TEST_LEARN_MCP === '1') {
  it('searches the live Microsoft Learn endpoint with a public query', async () => {
    const result = await search();
    expect(result.ok, result.output).toBe(true);
    const entries = JSON.parse(result.output);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[0].url).toMatch(/^https:\/\/learn\.microsoft\.com\//);
    console.info('Live Microsoft Learn MCP', result.metadata, entries[0].url);
  }, 35_000);
}
