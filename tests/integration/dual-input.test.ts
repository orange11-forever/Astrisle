import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readArtifact } from '../../packages/artifacts/src/index';
import type { Artifact, ModelTaskProposal } from '../../packages/contracts/src/index';
import { runAcceptanceScenario } from '../acceptance/runner';
import { scenarioSchema } from '../acceptance/schema';
import { startMockProviderServer, type MockProviderBody } from '../fixtures/mock-provider-server';

const plan: ModelTaskProposal[] = [
  {
    key: 'orders',
    title: 'Sum orders',
    description: 'Read orders.json and publish income.json',
    kind: 'implement',
    agentId: 'mori',
    dependencies: [],
    criterionIds: ['c1'],
  },
  {
    key: 'refunds',
    title: 'Sum refunds',
    description: 'Read refunds.json and publish refund.json',
    kind: 'implement',
    agentId: 'luma',
    dependencies: [],
    criterionIds: ['c2'],
  },
  {
    key: 'review_orders',
    title: 'Verify orders',
    description: 'Compare income.json with orders.json',
    kind: 'review',
    agentId: 'luma',
    dependencies: ['orders'],
    criterionIds: ['c1'],
  },
  {
    key: 'review_refunds',
    title: 'Verify refunds',
    description: 'Compare refund.json with refunds.json',
    kind: 'review',
    agentId: 'mori',
    dependencies: ['refunds'],
    criterionIds: ['c2'],
  },
  {
    key: 'combine',
    title: 'Combine summaries',
    description: 'Read the pinned income.json and refund.json and publish net.json',
    kind: 'integrate',
    agentId: 'mori',
    dependencies: ['orders', 'refunds'],
    dependencyKinds: { orders: 'task_passed', refunds: 'task_passed' },
    criterionIds: ['c3'],
  },
  {
    key: 'review_net',
    title: 'Verify net income',
    description: 'Check net.json against the transaction records and verify subtraction',
    kind: 'review',
    agentId: 'luma',
    dependencies: ['combine'],
    criterionIds: ['c3'],
  },
];

const call = (name: string, args: unknown) => ({
  id: randomUUID(),
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

function scriptedCalls(body: MockProviderBody, introduceError: boolean, omitRejectedFile: boolean) {
  const messages = body.messages;
  const context = JSON.parse(messages.find((m: any) => m.role === 'user').content);
  if (!context.task) return [call('propose_plan', { tasks: plan })];

  const task = context.task;
  if (omitRejectedFile && task.title.startsWith('Rework:')) {
    const completion = messages
      .filter((m: any) => m.role === 'tool')
      .find((m: any) =>
        messages
          .flatMap((item: any) => item.tool_calls ?? [])
          .some((c: any) => c.id === m.tool_call_id && c.function.name === 'complete_task'),
      );
    if (completion) {
      const result = JSON.parse(completion.content);
      expect(result.ok).toBe(false);
      return [
        call('ask_input', {
          kind: 'input',
          title: 'Could not finish correction',
          detail: result.output,
        }),
      ];
    }
    return [
      call('workspace_write', { path: 'notes.txt', content: 'Correction notes' }),
      call('submit_artifact', {
        path: 'notes.txt',
        name: 'Correction notes',
        mediaType: 'text/plain',
      }),
      call('complete_task', { summary: 'Submitted notes only' }),
    ];
  }
  const reads = new Map<string, { output: string; evidenceId: string }>();
  for (const message of messages.filter((m: any) => m.role === 'tool')) {
    const sent = messages
      .flatMap((m: any) => m.tool_calls ?? [])
      .find((c: any) => c.id === message.tool_call_id);
    if (sent?.function.name !== 'workspace_read') continue;
    const result = JSON.parse(message.content);
    expect(result.ok).toBe(true);
    reads.set(JSON.parse(sent.function.arguments).path, result);
  }
  function read(path: string) {
    return JSON.parse(reads.get(path)!.output);
  }
  function total(path: string): number {
    return read(path).reduce((sum: number, row: { amount: number }) => sum + row.amount, 0);
  }
  if (task.kind === 'review') {
    const [artifact]: Artifact[] = context.inputs;
    const path = artifact.relativePath;
    if (path === 'notes.txt') {
      if (!reads.size) return [call('workspace_read', { path })];
      expect(reads.get(path)!.output).toBe('Correction notes');
      return [
        call('submit_review', {
          verdict: 'pass',
          summary: 'Read the correction notes',
          evidenceIds: [reads.get(path)!.evidenceId],
          versionIds: context.expectedReviewVersionIds,
        }),
      ];
    }
    const sources =
      path === 'income.json'
        ? ['orders.json']
        : path === 'refund.json'
          ? ['refunds.json']
          : ['orders.json', 'refunds.json'];
    if (!reads.size) return [path, ...sources].map((path) => call('workspace_read', { path }));
    const actual = read(path);
    const expected =
      path === 'income.json'
        ? { income: total('orders.json') }
        : path === 'refund.json'
          ? { refund: total('refunds.json') }
          : {
              income: total('orders.json'),
              refund: total('refunds.json'),
              net: total('orders.json') - total('refunds.json'),
            };
    const matches = Object.entries(expected).every(([key, value]) => actual[key] === value);
    return [
      call('submit_review', {
        verdict: matches ? 'pass' : 'changes_requested',
        summary: matches
          ? 'Matches the transaction totals'
          : `Incorrect ${path}: read ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
        evidenceIds: [...reads.values()].map((receipt) => receipt.evidenceId),
        versionIds: context.expectedReviewVersionIds,
      }),
    ];
  }

  const paths =
    task.title === 'Sum orders'
      ? ['orders.json']
      : task.title === 'Sum refunds'
        ? ['refunds.json']
        : ['income.json', 'refund.json'];
  if (!reads.size) return paths.map((path) => call('workspace_read', { path }));
  let path: string;
  let result: unknown;
  if (task.title === 'Sum orders') {
    path = 'income.json';
    result = { income: total('orders.json') };
  } else if (task.title === 'Sum refunds') {
    path = 'refund.json';
    result = { refund: total('refunds.json') };
  } else {
    path = 'net.json';
    const { income } = read('income.json');
    const { refund } = read('refund.json');
    // The initial author can make an arithmetic error. The reviewer decides using read bytes.
    const net =
      introduceError && !task.title.startsWith('Rework:') ? income + refund : income - refund;
    result = { income, refund, net };
  }
  return [
    call('workspace_write', { path, content: JSON.stringify(result) }),
    call('submit_artifact', { path, name: path, mediaType: 'application/json' }),
    call('complete_task', { summary: `Published ${path}` }),
  ];
}

it.each([
  { introduceError: false, omitRejectedFile: false },
  { introduceError: true, omitRejectedFile: false },
  { introduceError: true, omitRejectedFile: true },
])(
  'checks independent pinned inputs (initial arithmetic error: $introduceError, omit rejected file: $omitRejectedFile)',
  async ({ introduceError, omitRejectedFile }) => {
    const scenario = scenarioSchema.parse(
      JSON.parse(await readFile(join('tests', 'acceptance', 'dual-input.json'), 'utf8')),
    );
    const root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-dual-input-')));
    const server = await startMockProviderServer((body) => ({
      choices: [
        {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: scriptedCalls(body, introduceError, omitRejectedFile),
          },
        },
      ],
    }));
    try {
      const report = await runAcceptanceScenario({
        scenario,
        outputRoot: root,
        projectRoot: process.cwd(),
        mode: 'scripted',
        provider: {
          kind: 'openai-compatible',
          baseUrl: `${server.baseUrl}/v1`,
          model: 'scripted-dual-input',
          apiKey: 'test-only',
        },
        timeoutMs: 10000,
      });
      expect(report.mode).toBe('scripted');
      const stage = report.stages[0];
      if (omitRejectedFile) {
        expect(report.status, report.reason).toBe('blocked');
        const snapshot = stage.snapshot!;
        expect(snapshot.commission.acceptedArtifactIds).toEqual([]);
        const rework = snapshot.tasks.find((t) => t.title.startsWith('Rework:'))!;
        const notes = snapshot.artifacts.find(
          (a) => a.taskId === rework.id && a.relativePath === 'notes.txt',
        )!;
        expect(notes.validity).toBe('current');
        expect(snapshot.artifacts.find((a) => a.relativePath === 'net.json')?.validity).toBe(
          'stale',
        );
        expect(snapshot.requests.find((r) => r.taskId === rework.id)?.detail).toContain(
          'Republish every affected deliverable',
        );
        expect(
          snapshot.events.some((e) => e.type === 'task_completed' && e.taskId === rework.id),
        ).toBe(false);
        expect(
          snapshot.evidence.some(
            (e) => e.kind === 'review' && e.artifactVersionIds.includes(notes.versionId),
          ),
        ).toBe(false);
        expect(stage.exportHashes).toBeUndefined();
        return;
      }
      expect(report.status, report.reason).toBe('passed');
      expect(report.interventions).toBe(0);
      expect(stage.checks.every((check) => check.status === 'passed')).toBe(true);
      expect(stage.snapshot?.commission.status).toBe('accepted');
      const snapshot = stage.snapshot!;
      const current = snapshot.artifacts.filter((a) => a.validity === 'current');
      expect(current.map((a) => a.relativePath).sort()).toEqual([
        'income.json',
        'net.json',
        'refund.json',
      ]);
      const [income, refund, net] = ['income.json', 'refund.json', 'net.json'].map(
        (path) => current.find((a) => a.relativePath === path)!,
      );
      const owner = (a: Artifact) => snapshot.tasks.find((t) => t.id === a.taskId)!;
      expect(owner(income).agentId).not.toBe(owner(refund).agentId);
      const pinned = [income.versionId, refund.versionId].sort();
      for (const combined of snapshot.artifacts.filter((a) => a.relativePath === 'net.json')) {
        expect(combined.inputVersions.slice().sort()).toEqual(pinned);
        expect(owner(combined).inputVersions.slice().sort()).toEqual(pinned);
        for (const input of [income, refund]) {
          const bytes = await readArtifact(join(report.directory, 'runtime'), input);
          const receipt = snapshot.evidence.find((e) => {
            if (e.kind !== 'tool' || e.status !== 'passed' || e.taskId !== combined.taskId)
              return false;
            const detail = JSON.parse(e.detail);
            return detail.name === 'workspace_read' && detail.args.path === input.relativePath;
          })!;
          expect(receipt.artifactVersionIds.slice().sort()).toEqual(pinned);
          expect(JSON.parse(receipt.detail).result.output).toBe(bytes.toString('utf8'));
          const handoff = snapshot.events.find(
            (event) =>
              event.type === 'artifact_available' && event.artifactVersionId === input.versionId,
          )!;
          const consumed = snapshot.events.find(
            (event) => event.type === 'task_inputs' && event.taskId === combined.taskId,
          )!;
          expect(handoff.sequence).toBeLessThan(consumed.sequence);
        }
      }
      expect(
        JSON.parse(await readFile(join(report.directory, 'export-1', 'net.json'), 'utf8')),
      ).toEqual({ income: 120, refund: 20, net: 100 });
      expect(snapshot.commission.acceptedArtifactIds.sort()).toEqual(
        current.map((a) => a.id).sort(),
      );
      async function expectReviewRead(artifact: Artifact, reviewEvidenceId: string) {
        const review = snapshot.evidence.find((e) => e.id === reviewEvidenceId)!;
        const receipt = snapshot.evidence.find(
          (e) =>
            e.kind === 'tool' &&
            e.status === 'passed' &&
            e.taskId === review.taskId &&
            e.artifactVersionIds.includes(artifact.versionId) &&
            JSON.parse(review.detail).evidenceIds.includes(e.id),
        )!;
        const bytes = await readArtifact(join(report.directory, 'runtime'), artifact);
        expect(JSON.parse(receipt.detail)).toMatchObject({
          name: 'workspace_read',
          args: { path: artifact.relativePath },
          result: { output: bytes.toString('utf8') },
          verifiedInputs: [{ versionId: artifact.versionId, sha256: artifact.sha256 }],
        });
      }
      for (const artifact of current) {
        const evidence = snapshot.evidence.find(
          (e) =>
            e.kind === 'review' &&
            e.status === 'passed' &&
            e.artifactVersionIds.includes(artifact.versionId),
        )!;
        expect(evidence.artifactVersionIds).toEqual([artifact.versionId]);
        const reviewer = snapshot.tasks.find((t) => t.id === evidence.taskId)!;
        expect(reviewer.agentId).not.toBe(owner(artifact).agentId);
        expect(reviewer.inputVersions).toEqual([artifact.versionId]);
        await expectReviewRead(artifact, evidence.id);
      }

      const reworks = snapshot.events.filter((event) => event.type === 'rework_created');
      expect(reworks).toHaveLength(introduceError ? 1 : 0);
      if (introduceError) {
        const stale = snapshot.artifacts.filter((a) => a.validity === 'stale');
        expect(stale).toHaveLength(1);
        const original = stale[0];
        expect(original.relativePath).toBe('net.json');
        expect(original.versionId).not.toBe(net.versionId);
        expect(original.sha256).not.toBe(net.sha256);
        expect(
          JSON.parse(
            (await readArtifact(join(report.directory, 'runtime'), original)).toString('utf8'),
          ),
        ).toEqual({ income: 120, refund: 20, net: 140 });
        const rejected = snapshot.evidence.find(
          (e) => e.kind === 'review' && e.status === 'failed',
        )!;
        expect(rejected.artifactVersionIds).toEqual([original.versionId]);
        expect(rejected.summary).toContain('"net":140');
        expect(rejected.summary).toContain('"net":100');
        expect(JSON.parse(rejected.detail).verdict).toBe('changes_requested');
        await expectReviewRead(original, rejected.id);
        const reviewer = snapshot.tasks.find((t) => t.id === rejected.taskId)!;
        expect(reviewer.agentId).not.toBe(owner(original).agentId);
        expect(owner(net).agentId).toBe(owner(original).agentId);
        expect(owner(original).status).toBe('rework_required');
        expect(owner(net).description).toContain(rejected.summary);
        expect(reworks[0].taskId).toBe(net.taskId);
        expect(reworks[0].message).toContain(original.taskId);
        expect(owner(net).description).toContain(`Reworks task ${original.taskId}`);
        const verified = snapshot.evidence.find(
          (e) =>
            e.kind === 'review' &&
            e.status === 'passed' &&
            e.artifactVersionIds.includes(net.versionId),
        )!;
        expect(verified.id).not.toBe(rejected.id);
        expect(verified.artifactVersionIds).toEqual([net.versionId]);
        expect(JSON.parse(verified.detail).evidenceIds).not.toEqual(
          JSON.parse(rejected.detail).evidenceIds,
        );
        expect(
          snapshot.evidence.some(
            (e) =>
              e.kind === 'review' &&
              e.status === 'passed' &&
              e.artifactVersionIds.includes(original.versionId),
          ),
        ).toBe(false);
        const firstPublication = snapshot.events.find(
          (e) => e.type === 'artifact_available' && e.artifactVersionId === original.versionId,
        )!;
        const replacement = snapshot.events.find(
          (e) => e.type === 'artifact_available' && e.artifactVersionId === net.versionId,
        )!;
        expect(firstPublication.sequence).toBeLessThan(reworks[0].sequence);
        expect(reworks[0].sequence).toBeLessThan(replacement.sequence);
        expect(net.previousVersionId).toBe(original.versionId);
      }
    } finally {
      try {
        await server.close();
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  },
);
