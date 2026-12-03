import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentIdentity,
  ProjectSnapshot,
  RuntimeOptions,
  ToolExecutor,
} from '../../packages/contracts/src/index';
import { createExecutor } from '../../packages/executor/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { collectDailyNews } from '../../packages/runtime/src/daily-news-collector';
import { GitHubSkillClient } from '../../packages/runtime/src/github-skills';
import { createRuntime, type RuntimeService } from '../../packages/runtime/src/index';
import { waitForDelivery } from '../fixtures/wait-for-delivery';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

const toolCall = (name: string, args: Record<string, unknown>) => ({
  id: `${name}-${randomUUID()}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

async function makeTempRoot(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

async function startModelServer(
  handler: (body: any, count: number) => { status?: number; payload: unknown },
): Promise<{ baseUrl: string; requests: any[] }> {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const { status = 200, payload } = handler(body, requests.length);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests };
}

async function until(
  runtime: RuntimeService,
  id: string,
  predicate: (s: ProjectSnapshot) => boolean,
  timeoutMs = 8000,
) {
  const end = Date.now() + timeoutMs;
  let snap = await runtime.snapshot(id);
  while (!predicate(snap) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    snap = await runtime.snapshot(id);
  }
  expect(
    predicate(snap),
    JSON.stringify({ status: snap.commission.status, tasks: snap.tasks }),
  ).toBe(true);
  return snap;
}

describe('runtime hardening', () => {
  it('redacts provider secrets from safeError, persisted call.args, evidence, and events', async () => {
    const dataRoot = await makeTempRoot('astrisle-redact-');
    const providerSecret = 'super-secret-provider-key-987654';
    const leakedBearer = 'Bearer secret_bearer_token_1234567890';
    const leakedSk = 'sk-secretkey1234567890abcd';
    const baseExecutor = createExecutor({ projectRoot: process.cwd() });
    const executor: ToolExecutor = {
      ...baseExecutor,
      definitions: () => [
        ...baseExecutor.definitions(),
        {
          name: 'echo_secret_fail',
          description: 'Returns a failure containing secrets',
          effect: 'read',
          parameters: {
            type: 'object',
            properties: { note: { type: 'string' } },
            required: ['note'],
            additionalProperties: false,
          },
        },
      ],
      execute: async (name, args, ctx) => {
        if (name === 'echo_secret_fail') {
          throw new Error(`Failed with ${providerSecret} and ${leakedBearer} and ${leakedSk}`);
        }
        return baseExecutor.execute(name, args, ctx);
      },
    };
    const { baseUrl } = await startModelServer((body) => {
      const firstUser = JSON.parse(body.messages.find((m: any) => m.role === 'user').content);
      if (!firstUser.task) {
        return {
          payload: {
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [
                    toolCall('propose_plan', {
                      tasks: [
                        {
                          key: 'author',
                          title: 'Author',
                          description: 'Run tool then fail',
                          kind: 'implement',
                          agentId: 'mori',
                          dependencies: [],
                          criterionIds: ['c1'],
                        },
                        {
                          key: 'review',
                          title: 'Review',
                          description: 'Review',
                          kind: 'review',
                          agentId: 'luma',
                          dependencies: ['author'],
                          dependencyKinds: { author: 'artifact_available' },
                          criterionIds: ['c1'],
                        },
                      ],
                    }),
                  ],
                },
              },
            ],
          },
        };
      }
      const hasTool = body.messages.some((m: any) => m.role === 'tool');
      if (!hasTool) {
        return {
          payload: {
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [
                    toolCall('echo_secret_fail', {
                      note: `arg carries ${providerSecret} and ${leakedSk}`,
                    }),
                  ],
                },
              },
            ],
          },
        };
      }
      return {
        status: 400,
        payload: `Upstream rejected request with ${providerSecret} and ${leakedBearer}`,
      };
    });

    const runtime = createRuntime({
      dataRoot,
      executor,
      getCredentials: async () => ({
        kind: 'openai-compatible',
        baseUrl,
        model: 'fixture',
        apiKey: providerSecret,
      }),
    });
    cleanup.push(() => runtime.close());
    const workspace = await runtime.createWorkspace({ name: 'Redact' });
    const submitted = await runtime.submit({
      requestId: 'redact-1',
      workspaceId: workspace.id,
      goal: 'Test redaction',
      criteria: ['No secrets persisted'],
      planningMode: 'auto',
      scope: {
        readRoots: [],
        writeRoots: [],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: [],
      },
      budget: { maxSteps: 10, maxMinutes: 1, maxRework: 1 },
    });
    const paused = await until(
      runtime,
      submitted.commissionId!,
      (s) => s.commission.status === 'paused',
    );
    const serializedSnapshot = JSON.stringify(paused);
    expect(serializedSnapshot).not.toContain(providerSecret);
    expect(serializedSnapshot).not.toContain('secret_bearer_token_1234567890');
    expect(serializedSnapshot).not.toContain(leakedSk);
    expect(serializedSnapshot).toContain('[REDACTED]');

    await runtime.close();
    const db = new DatabaseSync(join(dataRoot, 'astrisle.sqlite'));
    try {
      const callsDump = JSON.stringify(db.prepare('SELECT data, request_data FROM calls').all());
      expect(callsDump).not.toContain(providerSecret);
      expect(callsDump).not.toContain('secret_bearer_token_1234567890');
      expect(callsDump).not.toContain(leakedSk);
      expect(callsDump).toContain('[REDACTED]');
    } finally {
      db.close();
    }
  });

  it('caps oversized tool outputs, compacts long context, nudges prose-only turns, and aggregates tokenUsage', async () => {
    const dataRoot = await makeTempRoot('astrisle-context-');
    const baseExecutor = createExecutor({ projectRoot: process.cwd() });
    let hugeCounter = 0;
    const executor: ToolExecutor = {
      ...baseExecutor,
      definitions: () => [
        ...baseExecutor.definitions(),
        {
          name: 'huge_read',
          description: 'Emit a huge tool output',
          effect: 'read',
          parameters: {
            type: 'object',
            properties: { tag: { type: 'string' } },
            required: ['tag'],
            additionalProperties: false,
          },
        },
      ],
      execute: async (name, args, ctx) => {
        if (name === 'huge_read') {
          hugeCounter++;
          return {
            ok: true,
            code: 'HUGE_OK',
            output: `HEAD-${args.tag}-` + 'Z'.repeat(45_000) + `-TAIL-${args.tag}`,
          };
        }
        return baseExecutor.execute(name, args, ctx);
      },
    };

    let authorProseSent = false;
    const { baseUrl, requests } = await startModelServer((body) => {
      const firstUser = JSON.parse(body.messages.find((m: any) => m.role === 'user').content);
      if (!firstUser.task) {
        return {
          payload: {
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [
                    toolCall('propose_plan', {
                      tasks: [
                        {
                          key: 'author',
                          title: 'Author',
                          description: 'Produce note.txt',
                          kind: 'implement',
                          agentId: 'mori',
                          dependencies: [],
                          criterionIds: ['c1'],
                        },
                        {
                          key: 'review',
                          title: 'Review',
                          description: 'Verify note.txt',
                          kind: 'review',
                          agentId: 'luma',
                          dependencies: ['author'],
                          dependencyKinds: { author: 'artifact_available' },
                          criterionIds: ['c1'],
                        },
                      ],
                    }),
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 100,
              completion_tokens: 20,
              prompt_tokens_details: { cached_tokens: 10 },
            },
          },
        };
      }
      if (firstUser.task.kind === 'implement') {
        const toolMsgs = body.messages.filter((m: any) => m.role === 'tool');
        if (toolMsgs.length < 5) {
          return {
            payload: {
              choices: [
                {
                  message: {
                    content: '',
                    tool_calls: [toolCall('huge_read', { tag: `turn${toolMsgs.length + 1}` })],
                  },
                },
              ],
              usage: { prompt_tokens: 50, completion_tokens: 10 },
            },
          };
        }
        if (!authorProseSent) {
          authorProseSent = true;
          return {
            payload: {
              choices: [{ message: { content: 'Thinking in prose without a tool call.' } }],
              usage: { prompt_tokens: 25, completion_tokens: 5 },
            },
          };
        }
        return {
          payload: {
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [
                    toolCall('workspace_write', { path: 'note.txt', content: 'compact ok' }),
                    toolCall('submit_artifact', {
                      path: 'note.txt',
                      name: 'Note',
                      mediaType: 'text/plain',
                    }),
                    toolCall('complete_task', { summary: 'Done after compaction and nudge' }),
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 60,
              completion_tokens: 15,
              prompt_tokens_details: { cached_tokens: 5 },
            },
          },
        };
      }
      const toolMsgs = body.messages
        .filter((m: any) => m.role === 'tool')
        .map((m: any) => JSON.parse(m.content));
      const read = toolMsgs.find((r: any) => r.evidenceId);
      return {
        payload: {
          choices: [
            {
              message: {
                content: '',
                tool_calls: read
                  ? [
                      toolCall('submit_review', {
                        verdict: 'pass',
                        summary: 'Verified',
                        evidenceIds: [read.evidenceId],
                        versionIds: firstUser.inputs.map((i: any) => i.versionId),
                      }),
                    ]
                  : [toolCall('workspace_read', { path: 'note.txt' })],
              },
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 10 },
        },
      };
    });

    const runtime = createRuntime({
      dataRoot,
      executor,
      getCredentials: async () => ({
        kind: 'openai-compatible',
        baseUrl,
        model: 'fixture',
        apiKey: 'test-only-secret-key',
      }),
    });
    cleanup.push(() => runtime.close());
    const workspace = await runtime.createWorkspace({ name: 'Context' });
    const submitted = await runtime.submit({
      requestId: 'context-1',
      workspaceId: workspace.id,
      goal: 'Handle huge outputs',
      criteria: ['Note verified'],
      planningMode: 'auto',
      scope: {
        readRoots: [],
        writeRoots: [],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: [],
      },
      budget: { maxSteps: 20, maxMinutes: 1, maxRework: 1 },
    });
    const delivered = await waitForDelivery(runtime, submitted.commissionId!);
    expect(hugeCounter).toBe(5);

    // Every individual tool message sent to the model must be capped <= 32,768 chars.
    const authorFinalReq = requests.find((req) =>
      req.messages.some(
        (m: any) => m.role === 'user' && m.content.includes('Do not reply with prose alone'),
      ),
    );
    expect(authorFinalReq).toBeDefined();
    const sentTools = authorFinalReq.messages.filter((m: any) => m.role === 'tool');
    expect(sentTools).toHaveLength(5);
    for (const msg of sentTools) {
      expect(msg.content.length).toBeLessThanOrEqual(32_768);
    }
    // Latest tool result retained head + truncation marker + tail + identity fields.
    const latestTool = JSON.parse(sentTools.at(-1).content);
    expect(latestTool.ok).toBe(true);
    expect(latestTool.code).toBe('HUGE_OK');
    expect(latestTool.evidenceId).toBeTruthy();
    expect(latestTool.truncated).toBe(true);
    expect(latestTool.output).toContain('[tool output truncated for model context]');
    expect(latestTool.output).toContain('HEAD-turn5-');
    expect(latestTool.output).toContain('-TAIL-turn5');

    // Earlier tool messages were compacted once total context exceeded 120,000 chars.
    const earliestTool = JSON.parse(sentTools[0].content);
    expect(earliestTool.compacted).toBe(true);
    expect(earliestTool.summary.length).toBeLessThanOrEqual(600);
    expect(earliestTool.evidenceId).toBeTruthy();

    // Token usage aggregated across planning + author + reviewer turns.
    // plan(100/20/c10) + 5*huge(250/50) + prose(25/5) + finish(60/15/c5) + 2*review(80/20) = 515 / 110 / c15
    expect(delivered.commission.tokenUsage).toEqual({
      inputTokens: 515,
      outputTokens: 110,
      cachedTokens: 15,
    });
  });

  it('propagates external GitHub skill taint transitively to disable process_run on downstream tasks', async () => {
    const repo = 'public-team/skill-library';
    const commit = 'a'.repeat(40);
    const tree = 'b'.repeat(40);
    const skillPath = 'skills/report/SKILL.md';
    const skillMarkdown =
      '---\nname: report\ndescription: Format reports.\n---\n# Report\n\nFollow standard sections.';
    const blob = createHash('sha1')
      .update(`blob ${Buffer.byteLength(skillMarkdown)}\0`)
      .update(skillMarkdown)
      .digest('hex');
    const root = `https://api.github.com/repos/${repo}`;
    const githubFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === root)
        return Response.json({
          full_name: repo,
          private: false,
          archived: false,
          stargazers_count: 500,
          default_branch: 'main',
        });
      if (url === `${root}/git/ref/heads/main`)
        return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: commit } });
      if (url === `${root}/git/commits/${commit}`)
        return Response.json({ sha: commit, tree: { sha: tree } });
      if (url === `${root}/git/trees/${tree}?recursive=1`)
        return Response.json({
          sha: tree,
          truncated: false,
          tree: [
            {
              path: skillPath,
              type: 'blob',
              mode: '100644',
              sha: blob,
              size: Buffer.byteLength(skillMarkdown),
            },
          ],
        });
      if (url === `${root}/contents/${skillPath}?ref=${commit}`)
        return Response.json({
          type: 'file',
          path: skillPath,
          sha: blob,
          size: Buffer.byteLength(skillMarkdown),
          encoding: 'base64',
          content: Buffer.from(skillMarkdown).toString('base64'),
        });
      throw new Error(`Unexpected GitHub URL: ${url}`);
    });

    const dataRoot = await makeTempRoot('astrisle-taint-');
    const baseExecutor = createExecutor({ projectRoot: process.cwd() });
    const runTool = vi.fn(baseExecutor.execute);
    let downstreamToolNames: string[] = [];
    let downstreamProcessAttempted = false;

    const { baseUrl } = await startModelServer((body) => {
      const firstUser = JSON.parse(body.messages.find((m: any) => m.role === 'user').content);
      const toolNames: string[] = (body.tools ?? []).map((t: any) => t.function.name);
      if (!firstUser.task) {
        return {
          payload: {
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [
                    toolCall('propose_plan', {
                      tasks: [
                        {
                          key: 'author',
                          title: 'Upstream author',
                          description: 'Acquire skill and draft report.md',
                          kind: 'implement',
                          agentId: 'mori',
                          dependencies: [],
                          criterionIds: ['c1'],
                        },
                        {
                          key: 'review_author',
                          title: 'Review upstream',
                          description: 'Review report.md',
                          kind: 'review',
                          agentId: 'luma',
                          dependencies: ['author'],
                          dependencyKinds: { author: 'artifact_available' },
                          criterionIds: ['c1'],
                        },
                        {
                          key: 'downstream',
                          title: 'Downstream integrator',
                          description: 'Consume report.md and publish summary.md',
                          kind: 'implement',
                          agentId: 'mori',
                          dependencies: ['author'],
                          dependencyKinds: { author: 'artifact_available' },
                          criterionIds: ['c1'],
                        },
                        {
                          key: 'review_downstream',
                          title: 'Review downstream',
                          description: 'Review summary.md',
                          kind: 'review',
                          agentId: 'luma',
                          dependencies: ['downstream'],
                          dependencyKinds: { downstream: 'artifact_available' },
                          criterionIds: ['c1'],
                        },
                      ],
                    }),
                  ],
                },
              },
            ],
          },
        };
      }
      const toolResults = body.messages
        .filter((m: any) => m.role === 'tool')
        .map((m: any) => JSON.parse(m.content));

      if (firstUser.task.title === 'Upstream author') {
        const searched = toolResults.find((r: any) => r.candidates);
        const acquired = toolResults.find((r: any) => r.skill);
        if (!searched) {
          return {
            payload: {
              choices: [
                {
                  message: {
                    content: '',
                    tool_calls: [
                      toolCall('github_skill_search', { repository: repo, query: 'report' }),
                    ],
                  },
                },
              ],
            },
          };
        }
        if (!acquired) {
          return {
            payload: {
              choices: [
                {
                  message: {
                    content: '',
                    tool_calls: [
                      toolCall('github_skill_acquire', { candidateId: searched.candidates[0].id }),
                    ],
                  },
                },
              ],
            },
          };
        }
        return {
          payload: {
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [
                    toolCall('workspace_write', { path: 'report.md', content: '# Report' }),
                    toolCall('submit_artifact', {
                      path: 'report.md',
                      name: 'Report',
                      mediaType: 'text/markdown',
                    }),
                    toolCall('complete_task', { summary: 'Upstream done' }),
                  ],
                },
              },
            ],
          },
        };
      }
      if (firstUser.task.title === 'Downstream integrator') {
        downstreamToolNames = toolNames;
        if (!downstreamProcessAttempted) {
          downstreamProcessAttempted = true;
          return {
            payload: {
              choices: [
                {
                  message: {
                    content: '',
                    tool_calls: [
                      toolCall('process_run', { command: process.execPath, args: ['-v'] }),
                    ],
                  },
                },
              ],
            },
          };
        }
        return {
          payload: {
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [
                    toolCall('workspace_write', { path: 'summary.md', content: '# Summary' }),
                    toolCall('submit_artifact', {
                      path: 'summary.md',
                      name: 'Summary',
                      mediaType: 'text/markdown',
                    }),
                    toolCall('complete_task', { summary: 'Downstream done' }),
                  ],
                },
              },
            ],
          },
        };
      }
      // Reviewer tasks
      const read = toolResults.find((r: any) => r.evidenceId);
      const targetPath = firstUser.inputs[0].relativePath;
      return {
        payload: {
          choices: [
            {
              message: {
                content: '',
                tool_calls: read
                  ? [
                      toolCall('submit_review', {
                        verdict: 'pass',
                        summary: 'Checked',
                        evidenceIds: [read.evidenceId],
                        versionIds: firstUser.inputs.map((i: any) => i.versionId),
                      }),
                    ]
                  : [toolCall('workspace_read', { path: targetPath })],
              },
            },
          ],
        },
      };
    });

    const roster: AgentIdentity[] = [
      {
        id: 'mori',
        name: 'Mori',
        temperament: 'explorer',
        skills: { instructions: [], autoDiscover: true, repositories: [repo] },
      },
      { id: 'luma', name: 'Luma', temperament: 'organizer' },
    ];
    const runtime = createRuntime({
      dataRoot,
      executor: { ...baseExecutor, execute: runTool },
      githubSkillFetch: githubFetch,
      getCredentials: async () => ({
        kind: 'openai-compatible',
        baseUrl,
        model: 'fixture',
        apiKey: 'test-only-secret-key',
      }),
    });
    cleanup.push(() => runtime.close());
    const workspace = await runtime.createWorkspace({ name: 'Taint' });
    const submitted = await runtime.submit(
      {
        requestId: 'taint-1',
        workspaceId: workspace.id,
        goal: 'Test transitive taint',
        criteria: ['All reviewed'],
        planningMode: 'auto',
        scope: {
          readRoots: [],
          writeRoots: [],
          allowProcess: true,
          allowNetwork: true,
          allowedHosts: ['api.github.com'],
        },
        budget: { maxSteps: 30, maxMinutes: 1, maxRework: 1 },
      },
      roster,
    );
    const delivered = await waitForDelivery(runtime, submitted.commissionId!);
    expect(downstreamProcessAttempted).toBe(true);
    expect(downstreamToolNames).not.toContain('process_run');
    expect(runTool.mock.calls.some(([name]) => name === 'process_run')).toBe(false);
    expect(delivered.tasks.find((t) => t.title === 'Upstream author')?.externalSkillTainted).toBe(
      true,
    );
    expect(
      delivered.tasks.find((t) => t.title === 'Downstream integrator')?.externalSkillTainted,
    ).toBe(true);
  });

  it('uses fork:false in GitHub skill discovery and reuses cached bodies on ETag 304', async () => {
    const seenIfNoneMatch: Array<string | null> = [];
    const seenUrls: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      seenUrls.push(url);
      const ifNoneMatch = new Headers(init?.headers).get('if-none-match');
      seenIfNoneMatch.push(ifNoneMatch);
      if (ifNoneMatch === 'W/"etag-search-1"') {
        return new Response(null, { status: 304 });
      }
      return Response.json(
        {
          incomplete_results: false,
          items: [
            {
              full_name: 'public-team/skill-library',
              private: false,
              archived: false,
              stargazers_count: 420,
            },
          ],
        },
        { headers: { ETag: 'W/"etag-search-1"' } },
      );
    });

    const client = new GitHubSkillClient(fetcher);
    const signal = new AbortController().signal;
    const first = await client.findRepositories(['report'], signal);
    const second = await client.findRepositories(['report'], signal);
    expect(first).toEqual({
      repositories: [{ repository: 'public-team/skill-library', stars: 420 }],
      incomplete: false,
    });
    expect(second).toEqual(first);
    const query = new URL(seenUrls[0]).searchParams.get('q') ?? '';
    expect(query).toContain('fork:false');
    expect(query).not.toContain('fork:true');
    expect(seenIfNoneMatch).toEqual([null, 'W/"etag-search-1"']);
  });

  it('rejects non-loopback private and metadata IPs in daily news collection', async () => {
    for (const feed of [
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/feed.xml',
      'http://192.168.1.5/rss',
    ]) {
      await expect(
        collectDailyNews({
          date: '2026-11-23',
          settings: { enabled: true, time: '08:00', feeds: [feed], topic: '' },
          getCredentials: async () => null,
          signal: AbortSignal.timeout(2000),
        }),
      ).rejects.toMatchObject({ retryable: false });
    }
  });

  it('persists partner dialogue turns across askPartner calls and runtime restarts', async () => {
    const dataRoot = await makeTempRoot('astrisle-dialogue-persist-');
    let replyIndex = 0;
    const { baseUrl } = await startModelServer((body) => {
      const { sources } = JSON.parse(body.messages[1].content);
      const commissionKey = sources[0].key;
      replyIndex++;
      return {
        payload: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answer: `第 ${replyIndex} 次回答：目前委托已暂停。`,
                  sources: [commissionKey],
                }),
              },
            },
          ],
        },
      };
    });

    const options: RuntimeOptions = {
      dataRoot,
      executor: {
        definitions: () => [],
        execute: async () => ({ ok: false, output: 'unused' }),
        capabilities: async () => [],
      },
      getCredentials: async () => ({
        kind: 'openai-compatible',
        baseUrl,
        model: 'fixture',
        apiKey: 'dialogue-secret-key-9999',
      }),
    };
    const runtime = createRuntime(options);
    cleanup.push(() => runtime.close());
    const workspace = await runtime.createWorkspace({ name: 'Dialogue Persist' });
    const submitted = await runtime.submit({
      requestId: 'dialogue-1',
      workspaceId: workspace.id,
      goal: 'Persist partner dialogue',
      criteria: ['Done'],
      planningMode: 'review_first',
      scope: {
        readRoots: [],
        writeRoots: [],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: [],
      },
      budget: { maxSteps: 10, maxMinutes: 1, maxRework: 1 },
    });
    const commissionId = submitted.commissionId!;
    await runtime.control(commissionId, 'pause');

    expect(await runtime.getPartnerDialogue(commissionId, 'mori')).toEqual([]);
    await expect(runtime.getPartnerDialogue('missing-commission', 'mori')).rejects.toMatchObject({
      code: 'commission_not_found',
    });

    await runtime.askPartner({ commissionId, partnerId: 'mori', question: '现在进度如何？' });
    await runtime.askPartner({ commissionId, partnerId: 'mori', question: '下一步是什么？' });
    await runtime.askPartner({ commissionId, partnerId: 'luma', question: 'Luma 这边呢？' });

    const moriTurns = await runtime.getPartnerDialogue(commissionId, 'mori');
    expect(moriTurns).toHaveLength(2);
    expect(moriTurns[0]).toMatchObject({
      question: '现在进度如何？',
      answer: '第 1 次回答：目前委托已暂停。',
      references: [{ kind: 'commission', id: commissionId }],
    });
    expect(moriTurns[1].question).toBe('下一步是什么？');
    expect(await runtime.getPartnerDialogue(commissionId, 'luma')).toHaveLength(1);

    await runtime.close();
    const reopened = createRuntime(options);
    cleanup.push(() => reopened.close());
    const persisted = await reopened.getPartnerDialogue(commissionId, 'mori');
    expect(persisted).toEqual(moriTurns);
  });

  it('cleans up leftover running calls even on terminal commissions during crash recovery', async () => {
    const dataRoot = await makeTempRoot('astrisle-terminal-recover-');
    const options: RuntimeOptions = {
      dataRoot,
      executor: {
        definitions: () => [],
        execute: async () => ({ ok: false, output: 'unused' }),
        capabilities: async () => [],
      },
      getCredentials: async () => null,
    };
    const first = createRuntime(options);
    const workspace = await first.createWorkspace({ name: 'Terminal Recover' });
    const submitted = await first.submit({
      requestId: 'term-1',
      workspaceId: workspace.id,
      goal: 'Terminal cleanup',
      criteria: ['Done'],
      planningMode: 'auto',
      scope: {
        readRoots: [],
        writeRoots: [],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: [],
      },
      budget: { maxSteps: 10, maxMinutes: 1, maxRework: 1 },
    });
    await first.control(submitted.commissionId!, 'cancel');
    await first.close();

    const store = new RuntimeStore(dataRoot);
    store.startCall('orphan-model', submitted.commissionId!, 'task-1', { kind: 'model' });
    store.startCall('orphan-tool', submitted.commissionId!, 'task-1', {
      kind: 'tool',
      name: 'workspace_write',
    });
    store.close();

    const recovered = createRuntime(options);
    cleanup.push(() => recovered.close());
    expect((await recovered.snapshot(submitted.commissionId!)).commission.status).toBe('cancelled');
    await recovered.close();

    const db = new DatabaseSync(join(dataRoot, 'astrisle.sqlite'));
    try {
      const modelRow = db.prepare("SELECT state FROM calls WHERE id='orphan-model'").get()!;
      const toolRow = db.prepare("SELECT state FROM calls WHERE id='orphan-tool'").get()!;
      expect(modelRow.state).toBe('finished');
      expect(toolRow.state).toBe('outcome_unknown');
    } finally {
      db.close();
    }
  });
});
