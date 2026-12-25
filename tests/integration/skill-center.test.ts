import { randomUUID, createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { MockProviderHandler } from '../fixtures/mock-provider-server';
import type { AgentIdentity, PartnerSkillInstruction } from '../../packages/contracts/src/index';
import { createExecutor } from '../../packages/executor/src/index';
import { RuntimeStore } from '../../packages/persistence/src/index';
import { createRuntime } from '../../packages/runtime/src/index';
import { startNoteProvider } from '../fixtures/project-note-provider';
import { createCanonicalTempDir } from '../fixtures/temp-dir';
import { waitForDelivery } from '../fixtures/wait-for-delivery';
import * as contracts from '../../packages/contracts/src/index';

const local: PartnerSkillInstruction = {
  name: 'Guide',
  description: 'Format',
  content: 'PRIVATE_AUTHOR_TEXT',
  source: 'import',
  taskKinds: ['implement'],
};
const roster = (): AgentIdentity[] => [
  {
    id: 'mori',
    name: 'Same',
    temperament: 'explorer',
    skills: {
      instructions: [
        structuredClone(local),
        { name: 'Internal', enabled: false, content: 'PRIVATE_DISABLED_TEXT' },
        { name: 'Other role', content: 'PRIVATE_REVIEW_TEXT', taskKinds: ['review'] },
      ],
      autoDiscover: true,
      repositories: ['sample/skills'],
      discoveryTaskKinds: ['review'],
    },
  },
  {
    id: 'luma',
    name: 'Same',
    temperament: 'organizer',
    skills: {
      instructions: [{ name: 'Legacy', content: 'PRIVATE_LEGACY_TEXT' }],
      autoDiscover: true,
      repositories: [],
      discoveryScope: 'public',
    },
  },
];

async function setup(onWork?: MockProviderHandler) {
  const root = await createCanonicalTempDir('astrisle-skill-center-');
  const service = await startNoteProvider(undefined, onWork);
  const executor = createExecutor({ projectRoot: process.cwd() });
  const open = () =>
    createRuntime({
      dataRoot: root,
      executor,
      getCredentials: async () => ({ ...service.provider, apiKey: 'PRIVATE_KEY' }),
      githubSkillFetch: async () => {
        throw new Error('Unexpected network request');
      },
    });
  let app = open();
  onTestFinished(async () => {
    await app.close();
    await service.server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const workspace = await app.createWorkspace({ name: 'A' });
  const other = await app.createWorkspace({ name: 'B' });
  const submit = async (workspaceId: string, goal: string, agents = roster()) => {
    const created = await app.submit(
      {
        workspaceId,
        requestId: randomUUID(),
        goal,
        criteria: ['Works'],
        planningMode: 'auto',
        budget: { maxSteps: 20, maxRework: 2, maxMinutes: 5 },
        scope: {
          allowNetwork: true,
          allowedHosts: ['api.github.com'],
          allowProcess: false,
          readRoots: [],
          writeRoots: [],
        },
      },
      agents,
    );
    expect(created.ok, created.message).toBe(true);
    return created.commissionId!;
  };
  return {
    root,
    workspace,
    other,
    submit,
    work: service.work,
    get app() {
      return app;
    },
    async restart() {
      await app.close();
      app = open();
    },
  };
}

it('never interprets a configured or failed model request as successful use', async () => {
  const f = await setup((body, _req, res) => {
    if (JSON.parse(body.messages[1].content).task) {
      res.writeHead(400);
      res.end('failure marker');
    }
  });
  const id = await f.submit(f.workspace.id, 'Failed job');
  await vi.waitFor(
    async () => expect((await f.app.snapshot(id)).commission.status).toBe('paused'),
    { timeout: 10000 },
  );
  const view = await f.app.getSkillCenter({ workspaceId: f.workspace.id, commissionId: id });
  expect(view.tasks[0].local.some((l) => l.applicable)).toBe(true);
  expect(view.recent).toEqual([]);
  expect(JSON.stringify(view)).not.toContain('failure marker');
}, 20000);

it('filters disabled instructions and mismatched GitHub discovery before any tool request', async () => {
  const f = await setup();
  const id = await f.submit(f.workspace.id, 'Calculate');
  await waitForDelivery(f.app, id);
  const [planner, author, , review] = f.work;
  const read = (request: any) =>
    JSON.parse(request.messages.find((m: any) => m.role === 'user').content);
  expect(JSON.stringify(f.work)).not.toContain('PRIVATE_DISABLED_TEXT');
  expect(JSON.stringify(planner)).not.toContain('Internal');
  expect(JSON.stringify(planner)).not.toContain('PRIVATE_');
  expect(read(planner).agents[0].skills).toEqual([
    { name: 'Guide', description: 'Format', taskKinds: ['implement'] },
    { name: 'Other role', taskKinds: ['review'] },
  ]);
  expect(read(author).configuredPartnerSkills).toEqual([
    { name: 'Guide', description: 'Format', content: local.content },
  ]);
  expect(JSON.stringify(author)).not.toContain('PRIVATE_REVIEW_TEXT');
  expect(JSON.stringify(author)).not.toContain('PRIVATE_LEGACY_TEXT');
  expect(read(review).configuredPartnerSkills).toEqual([
    { name: 'Legacy', content: 'PRIVATE_LEGACY_TEXT' },
  ]);
  expect(author.tools.find((t: any) => t.function.name === 'github_skill_search')).toBeUndefined();
  expect(review.tools.some((t: any) => t.function.name === 'github_skill_find_repositories')).toBe(
    true,
  );
}, 30000);

it('shows captured, role-specific guides and the same effective tool names as work requests after restart', async () => {
  const f = await setup();
  const agents = roster();
  const id = await f.submit(f.workspace.id, 'First commission', agents);
  agents[0].skills!.instructions[0].content = 'EDITED_AFTER_SUBMISSION';
  const s = await waitForDelivery(f.app, id);
  const before = await f.app.getSkillCenter({ workspaceId: f.workspace.id, commissionId: id });
  const version = createHash('sha256')
    .update(JSON.stringify(['Guide', 'Format', 'PRIVATE_AUTHOR_TEXT']))
    .digest('hex');
  expect(before.tasks[0]).toMatchObject({
    agentId: 'mori',
    agentName: 'Same',
    discovery: 'disabled',
    local: [
      { name: 'Guide', source: 'import', applicable: true, version },
      { name: 'Internal', enabled: false, applicable: false },
      { name: 'Other role', applicable: false },
    ],
  });
  expect(before.tasks[1]).toMatchObject({
    agentId: 'luma',
    discovery: 'public',
    local: [{ name: 'Legacy', applicable: true, source: 'local' }],
  });
  expect(before.tasks[0].discoveryConfigured).toBe(true);
  for (const task of before.tasks) {
    for (const { name, label, requirement } of task.tools) {
      expect(contracts.SKILL_TOOL_CATALOG?.[name]).toMatchObject({ label, requirement });
    }
    const turns = f.work.filter(
      (body) => JSON.parse(body.messages[1].content).task?.id === task.taskId,
    );
    expect(turns.length).toBeGreaterThan(0);
    expect(
      task.tools
        .filter((t) => t.access !== 'blocked')
        .map((t) => t.name)
        .sort(),
    ).toEqual(turns[0].tools.map((t: any) => t.function.name).sort());
    expect(task.tools.find((t) => t.name === 'process_run')).toMatchObject({ access: 'blocked' });
  }
  expect(before.recent).toContainEqual(
    expect.objectContaining({
      kind: 'local',
      version,
      taskId: s.tasks[0].id,
      agentId: 'mori',
      name: 'Guide',
      status: 'success',
    }),
  );
  expect(before.recent).toContainEqual(
    expect.objectContaining({
      kind: 'tool',
      name: 'workspace_write',
      status: 'success',
      taskId: s.tasks[0].id,
    }),
  );
  expect(
    before.recent
      .filter((e) => e.kind === 'local')
      .map((e) => e.name)
      .sort(),
  ).toEqual(['Guide', 'Legacy']);
  expect(JSON.stringify(before)).not.toMatch(
    /PRIVATE_|EDITED_AFTER_SUBMISSION|apiKey|test-key|[A-Z]:\\\\/,
  );
  expect(await f.app.snapshot(id)).toEqual(s);
  await f.restart();
  expect(await f.app.getSkillCenter({ workspaceId: f.workspace.id, commissionId: id })).toEqual(
    before,
  );
  expect((await f.app.getSkillCenter({ workspaceId: f.workspace.id })).recent).toEqual(
    before.recent,
  );
}, 30000);

it('rejects mixed islands and forged filters, returning no foreign skill or tool receipts', async () => {
  const f = await setup();
  const id = await f.submit(f.workspace.id, 'ISLAND_A_ONLY');
  await waitForDelivery(f.app, id);
  await expect(
    f.app.getSkillCenter({ workspaceId: f.other.id, commissionId: id }),
  ).rejects.toThrow();
  await expect(
    f.app.getSkillCenter({
      workspaceId: f.workspace.id,
      commissionId: id,
      allowProcess: true,
    } as any),
  ).rejects.toThrow();
  await expect(f.app.getSkillCenter({ workspaceId: 'missing' })).rejects.toThrow();
  expect(await f.app.getSkillCenter({ workspaceId: f.other.id })).toEqual({
    workspaceId: f.other.id,
    tasks: [],
    recent: [],
  });
  const foreign = await f.submit(f.other.id, 'ISLAND_B_ONLY');
  await waitForDelivery(f.app, foreign);
  expect(
    JSON.stringify(await f.app.getSkillCenter({ workspaceId: f.other.id, commissionId: foreign })),
  ).not.toContain('ISLAND_A_ONLY');
}, 30000);

it('limits history to 40 recent entries and preserves failure, interruption and unknown outcomes without tool payloads', async () => {
  const f = await setup();
  const id = await f.submit(f.workspace.id, 'Tool history');
  const snapshot = await waitForDelivery(f.app, id);
  await f.app.close();
  const store = new RuntimeStore(f.root);
  const task = snapshot.tasks[0];
  try {
    store.beginRuntime();
    const stamp = {
      commissionTitle: 'Tool history',
      taskTitle: task.title,
      agentId: task.agentId,
      agentName: 'Same',
      at: '2026-12-25T03:04:05.000Z',
    };
    for (let i = 0; i < 47; i++) {
      const runId = 'action-' + i;
      store.startCall(runId, id, task.id, {
        kind: 'tool',
        name: 'workspace_read',
        args: { path: 'PRIVATE_ARGUMENT' },
        skillTrace: stamp,
      });
      if (i === 46) store.interruptCall(runId, 'outcome_unknown');
      else if (i === 45) store.interruptCall(runId, 'interrupted');
      else store.endCall(runId, { ok: i !== 44, output: 'PRIVATE_RESULT' });
    }
    store.startCall('old-receipt', id, task.id, { kind: 'tool', name: 'workspace_read' });
    store.endCall('old-receipt', { ok: true });
  } finally {
    store.close();
  }
  await f.restart();
  const { recent } = await f.app.getSkillCenter({ workspaceId: f.workspace.id });
  expect(recent).toHaveLength(40);
  expect(recent.slice(0, 4).map((r) => [r.id, r.status])).toEqual([
    ['action-46', 'unknown'],
    ['action-45', 'interrupted'],
    ['action-44', 'failed'],
    ['action-43', 'success'],
  ]);
  expect(recent.at(-1)?.id).toBe('action-7');
  expect(JSON.stringify(recent)).not.toContain('PRIVATE_');
}, 30000);

it('uses the same redacted display name in current and persisted local activity', async () => {
  const f = await setup();
  const agents = roster();
  agents[0].skills!.instructions[0].name = 'Guide C:/private-location/internal.md';
  const id = await f.submit(f.workspace.id, 'Sensitive file label');
  await waitForDelivery(f.app, id);
  const view = await f.app.getSkillCenter({ workspaceId: f.workspace.id, commissionId: id });
  const recorded = view.recent.find((r) => r.kind === 'local' && r.agentId === 'mori')!;
  expect(recorded.name).toBe(view.tasks[0].local[0].name);
  expect(JSON.stringify(view)).not.toContain('private-location');
}, 30000);
