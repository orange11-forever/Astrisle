import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import type { Artifact, ProjectSnapshot, Task } from '../../packages/contracts/src/index';
import { createRuntime, type RuntimeService } from '../../packages/runtime/src/index';
import { sha256 } from '../acceptance/checks';
import { checkCurrentPaths, checkRenderHandoffs } from '../acceptance/handoff';
import { runAcceptanceScenario } from '../acceptance/runner';
import { scenarios } from '../acceptance/scenarios';
import { scenarioSchema, type AcceptanceScenario } from '../acceptance/schema';

vi.mock('../../packages/runtime/src/index', () => ({ createRuntime: vi.fn() }));
vi.mock('../../packages/executor/src/index', () => ({
  createExecutor: () => ({ capabilities: async () => [] }),
}));

const roots: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function task(id: string, dependencies: string[] = [], inputVersions: string[] = []): Task {
  return {
    id,
    commissionId: 'commission',
    agentId: id === 'review' ? 'luma' : 'mori',
    title: id,
    description: id,
    kind: id === 'review' ? 'review' : 'implement',
    status: 'passed',
    dependencies,
    criterionIds: ['c1'],
    inputVersions,
    outputArtifactIds: [],
    step: 'completed',
    attempts: 1,
    createdAt: '',
    updatedAt: '',
  };
}
function file(
  versionId: string,
  taskId: string,
  relativePath: string,
  bytes: string,
  extra: Partial<Artifact> = {},
) {
  return {
    bytes,
    artifact: {
      id: `artifact-${versionId}`,
      versionId,
      commissionId: 'commission',
      taskId,
      name: relativePath,
      relativePath,
      mediaType: 'text/plain',
      sha256: sha256(Buffer.from(bytes)),
      size: Buffer.byteLength(bytes),
      createdAt: '',
      inputVersions: [],
      validity: 'current',
      ...extra,
    } satisfies Artifact,
  };
}
type FileFixture = ReturnType<typeof file>;

const handoffs = [
  { path: 'brief.docx', source: 'brief.md', pinnedSources: ['brief.md', 'budget.csv'] },
  { path: 'deck.pptx', source: 'brief.md', pinnedSources: ['brief.md', 'budget.csv'] },
  { path: 'budget.xlsx', source: 'budget.csv', pinnedSources: ['brief.md', 'budget.csv'] },
];
function officeFixture(
  mode: 'correct' | 'republished' | 'partial-pin' | 'unrelated-dependency' | 'redundant',
) {
  const upstream = task('upstream');
  const review = task('review', [upstream.id], ['md-v1', 'csv-v1']);
  const renderer = task(
    'render',
    mode === 'correct' || mode === 'partial-pin' || mode === 'redundant'
      ? ['upstream', 'review']
      : ['review'],
    mode === 'republished' ? [] : mode === 'partial-pin' ? ['md-v1'] : ['md-v1', 'csv-v1'],
  );
  const files = [
    file('md-v1', upstream.id, 'brief.md', 'markdown', {
      validity: mode === 'republished' ? 'stale' : 'current',
    }),
    file('csv-v1', upstream.id, 'budget.csv', 'csv', {
      validity: mode === 'republished' ? 'stale' : 'current',
    }),
  ];
  if (mode === 'republished' || mode === 'redundant') {
    files.push(file('md-v2', renderer.id, 'brief.md', 'markdown'));
    files.push(file('csv-v2', renderer.id, 'budget.csv', 'csv'));
  }
  const md = mode === 'republished' ? 'md-v2' : 'md-v1';
  const csv = mode === 'republished' ? 'csv-v2' : 'csv-v1';
  files.push(
    file('docx', renderer.id, 'brief.docx', 'converted word', {
      renderedFromVersionId: md,
      inputVersions: [...renderer.inputVersions],
    }),
    file('pptx', renderer.id, 'deck.pptx', 'converted slides', {
      renderedFromVersionId: md,
      inputVersions: [...renderer.inputVersions],
    }),
    file('xlsx', renderer.id, 'budget.xlsx', 'converted sheet', {
      renderedFromVersionId: csv,
      inputVersions: [...renderer.inputVersions],
    }),
  );
  return {
    artifacts: files.map(({ artifact }) => artifact),
    tasks: [upstream, review, renderer],
    files,
  };
}

it.each([
  ['same', 'Same-byte duplicate registration'],
  ['different', 'Conflicting bytes'],
])('rejects duplicate Windows current paths with %s bytes', (kind, detail) => {
  const artifacts = [
    file('one', 'author', 'Folder/RESULT.txt', 'same').artifact,
    file('two', 'another', 'folder/result.TXT', kind === 'same' ? 'same' : 'changed').artifact,
  ];
  expect(checkCurrentPaths(artifacts)).toMatchObject({
    name: 'current-paths',
    status: 'failed',
    detail: expect.stringContaining(detail),
  });
});

it('allows retained stale history with one current version at the path', () => {
  const previous = file('first', 'author', 'Result.txt', 'wrong', { validity: 'stale' }).artifact;
  const current = file('second', 'rework', 'result.txt', 'correct', {
    previousVersionId: previous.versionId,
  }).artifact;
  expect(checkCurrentPaths([previous, current])).toMatchObject({
    name: 'current-paths',
    status: 'passed',
  });
});

it('verifies each declared output actually uses the correct source version pinned by the renderer', () => {
  const fixture = officeFixture('correct');
  expect(checkRenderHandoffs(fixture, handoffs).map(({ name, status }) => [name, status])).toEqual([
    ['upstream-render:brief.docx', 'passed'],
    ['upstream-render:deck.pptx', 'passed'],
    ['upstream-render:budget.xlsx', 'passed'],
  ]);
  const wrongSource = structuredClone(fixture);
  wrongSource.artifacts.find(
    ({ relativePath }) => relativePath === 'brief.docx',
  )!.renderedFromVersionId = 'csv-v1';
  expect(checkRenderHandoffs(wrongSource, handoffs).map(({ status }) => status)).toEqual([
    'failed',
    'passed',
    'passed',
  ]);
});

it('separates duplicate registrations from correctly pinned upstream rendering', () => {
  const fixture = officeFixture('redundant');
  expect(checkCurrentPaths(fixture.artifacts)).toMatchObject({
    status: 'failed',
    detail: expect.stringContaining('Same-byte duplicate registration'),
  });
  expect(checkRenderHandoffs(fixture, handoffs).map(({ status }) => status)).toEqual([
    'passed',
    'passed',
    'passed',
  ]);

  const misleading = structuredClone(fixture);
  // The same bytes are present and the real upstream version is pinned, but Word used the renderer's own duplicate.
  const word = misleading.artifacts.find(({ relativePath }) => relativePath === 'brief.docx')!;
  word.renderedFromVersionId = 'md-v2';
  word.inputVersions.push('md-v2');
  misleading.tasks.find(({ id }) => id === 'render')!.inputVersions.push('md-v2');
  expect(checkRenderHandoffs(misleading, handoffs).map(({ status }) => status)).toEqual([
    'failed',
    'passed',
    'passed',
  ]);

  const missingAdditionalSource = structuredClone(fixture);
  missingAdditionalSource.tasks.find(({ id }) => id === 'render')!.inputVersions = [
    'md-v1',
    'csv-v2',
  ];
  expect(
    checkRenderHandoffs(missingAdditionalSource, handoffs).map(({ status }) => status),
  ).toEqual(['failed', 'failed', 'failed']);
});

it('requires the exact rendered source in the immutable output input version list', () => {
  const fixture = officeFixture('correct');
  const word = fixture.artifacts.find(({ relativePath }) => relativePath === 'brief.docx')!;
  word.inputVersions = ['csv-v1'];
  const records = checkRenderHandoffs(fixture, handoffs);
  expect(records.map(({ status }) => status)).toEqual(['failed', 'passed', 'passed']);
  expect(records[0].detail).toContain('md-v1');
});

it.each(['republished', 'partial-pin', 'unrelated-dependency'] as const)(
  'rejects an invalid direct handoff even when exported bytes are correct: %s',
  (mode) => {
    const fixture = officeFixture(mode);
    expect(checkCurrentPaths(fixture.artifacts).status).toBe('passed');
    expect(checkRenderHandoffs(fixture, handoffs).map(({ status }) => status)).toEqual([
      'failed',
      'failed',
      'failed',
    ]);
  },
);

it('declares both editions of the built-in scenario without changing content checks or original preservation', () => {
  const publishing = scenarios.find(({ id }) => id === 'source-publishing')!;
  expect(publishing.stages.map(({ checks }) => checks.length)).toEqual([5, 10]);
  expect(publishing.stages[1].preserveFromPrevious).toHaveLength(5);
  for (const [index, stage] of publishing.stages.entries()) {
    const suffix = index === 0 ? '' : '-updated';
    expect(stage.renderHandoffs).toEqual([
      {
        path: `brief${suffix}.docx`,
        source: `brief${suffix}.md`,
        pinnedSources: [`brief${suffix}.md`, `budget${suffix}.csv`],
      },
      {
        path: `deck${suffix}.pptx`,
        source: `brief${suffix}.md`,
        pinnedSources: [`brief${suffix}.md`, `budget${suffix}.csv`],
      },
      {
        path: `budget${suffix}.xlsx`,
        source: `budget${suffix}.csv`,
        pinnedSources: [`brief${suffix}.md`, `budget${suffix}.csv`],
      },
    ]);
  }
  expect(
    scenarioSchema.safeParse({
      ...publishing,
      stages: [
        { ...publishing.stages[0], renderHandoffs: [{ path: '../bad.docx', source: 'brief.md' }] },
      ],
    }).success,
  ).toBe(false);
});

async function runnerFixture(
  files: FileFixture[],
  tasks: Task[],
  specification: AcceptanceScenario['stages'][number],
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-handoff-')));
  roots.push(root);
  const workspace = {
    id: 'workspace',
    name: 'fixture',
    sourcePath: '',
    workPath: root,
    createdAt: '',
  };
  const artifacts = files.map(({ artifact }) => artifact);
  const snapshot: ProjectSnapshot = {
    workspace,
    tasks,
    artifacts,
    agents: [],
    events: [],
    requests: [],
    lastSequence: 0,
    commission: {
      id: 'commission',
      workspaceId: workspace.id,
      title: 'fixture',
      goal: specification.goal,
      status: 'awaiting_acceptance',
      criteria: [],
      scope: {
        readRoots: [],
        writeRoots: [],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: [],
      },
      budget: { maxSteps: 40, maxMinutes: 5, maxRework: 2 },
      revision: 1,
      planningMode: 'auto',
      stepsUsed: 0,
      createdAt: '',
      updatedAt: '',
      acceptedArtifactIds: [],
      summary: 'Ready',
    },
    evidence: artifacts.map((artifact) => ({
      id: `review-${artifact.versionId}`,
      kind: 'review',
      taskId: 'review',
      summary: 'Checked exact bytes',
      detail: '',
      status: artifact.validity === 'current' ? 'passed' : 'failed',
      artifactVersionIds: [artifact.versionId],
      createdAt: '',
    })),
  };
  const blobPaths = new Map<string, string>();
  for (const { artifact, bytes } of files) {
    const path = join(root, artifact.id);
    await writeFile(path, bytes);
    blobPaths.set(artifact.id, path);
  }
  const runtime = {
    createWorkspace: vi.fn(async () => workspace),
    submit: vi.fn(async (_input: unknown) => ({ ok: true, commissionId: snapshot.commission.id })),
    snapshot: vi.fn(async () => structuredClone(snapshot)),
    exportWorkspace: vi.fn(async (_id: string, dest: string) => {
      await mkdir(dest);
      for (const { artifact, bytes } of files) {
        if (artifact.validity !== 'current') continue;
        const path = join(dest, artifact.relativePath);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, bytes);
      }
      return { ok: true };
    }),
    resolveArtifactPath: vi.fn(async (id: string) => blobPaths.get(id)!),
    accept: vi.fn(async (_id: string, ids: string[]) => {
      snapshot.commission.acceptedArtifactIds = ids;
      snapshot.commission.status = 'accepted';
      return { ok: true };
    }),
    control: vi.fn(async () => ({ ok: true })),
    close: vi.fn(async () => {}),
  };
  vi.mocked(createRuntime).mockReturnValue(runtime as unknown as RuntimeService);
  const report = await runAcceptanceScenario({
    scenario: { id: 'independent-fixture', title: 'Fixture', seed: {}, stages: [specification] },
    outputRoot: root,
    projectRoot: process.cwd(),
    mode: 'scripted',
    provider: {
      kind: 'openai-compatible',
      model: 'no-network-fixture',
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
    },
  });
  expect(runtime.submit).toHaveBeenCalledWith(
    expect.objectContaining({ goal: specification.goal, criteria: specification.criteria }),
  );
  expect(runtime.submit.mock.calls[0][0]).not.toHaveProperty('renderHandoffs');
  return { report, runtime };
}
const stage: AcceptanceScenario['stages'][number] = {
  goal: 'Write and review result.txt',
  criteria: ['Fixed result'],
  checks: [{ kind: 'text', path: 'result.txt', equals: 'correct' }],
};

it.each([
  ['correct', 'Same-byte duplicate registration'],
  ['wrong', 'Conflicting bytes'],
])(
  'rejects duplicate current artifacts before invoking runtime.accept: %s',
  async (bytes, detail) => {
    const { report, runtime } = await runnerFixture(
      [file('one', 'author', 'result.txt', 'correct'), file('two', 'second', 'RESULT.txt', bytes)],
      [task('author'), task('second'), task('review')],
      stage,
    );
    expect(report.status, report.reason).toBe('failed');
    expect(report.stages[0].checks).toContainEqual(
      expect.objectContaining({
        name: 'current-paths',
        status: 'failed',
        detail: expect.stringContaining(detail),
      }),
    );
    expect(report.stages[0].snapshot?.commission.acceptedArtifactIds).toEqual([]);
    expect(runtime.accept).not.toHaveBeenCalled();
  },
);

it('exports and accepts one current rework version while retaining old review evidence', async () => {
  const stale = file('first', 'author', 'result.txt', 'wrong', { validity: 'stale' });
  const current = file('second', 'rework', 'result.txt', 'correct', {
    previousVersionId: stale.artifact.versionId,
  });
  const { report, runtime } = await runnerFixture(
    [stale, current],
    [task('author'), task('rework'), task('review')],
    stage,
  );
  expect(report.status, report.reason).toBe('passed');
  expect(report.stages[0].exportHashes).toEqual({ 'result.txt': current.artifact.sha256 });
  expect(report.stages[0].snapshot?.artifacts).toEqual([stale.artifact, current.artifact]);
  expect(report.stages[0].snapshot?.evidence.map(({ status }) => status)).toEqual([
    'failed',
    'passed',
  ]);
  expect(runtime.accept).toHaveBeenCalledOnce();
  expect(runtime.accept).toHaveBeenCalledWith('commission', [current.artifact.id]);
});

it.each(['correct', 'republished'] as const)(
  'gates acceptance on declared render handoffs: %s',
  async (mode) => {
    const fixture = officeFixture(mode);
    const { report, runtime } = await runnerFixture(fixture.files, fixture.tasks, {
      goal: 'Publish the sources and render independently',
      criteria: ['Match the independent result'],
      checks: [{ kind: 'text', path: 'brief.docx', equals: 'converted word' }],
      renderHandoffs: handoffs,
    });
    expect(report.stages[0].checks).toContainEqual(
      expect.objectContaining({ name: 'text:brief.docx', status: 'passed' }),
    );
    expect(report.status, report.reason).toBe(mode === 'correct' ? 'passed' : 'failed');
    expect(runtime.accept).toHaveBeenCalledTimes(mode === 'correct' ? 1 : 0);
  },
);

it('reports correct version handoffs while refusing duplicate paths before acceptance', async () => {
  const fixture = officeFixture('redundant');
  const { report, runtime } = await runnerFixture(fixture.files, fixture.tasks, {
    goal: 'Publish the sources and render independently',
    criteria: ['Match the independent result'],
    checks: [{ kind: 'text', path: 'brief.docx', equals: 'converted word' }],
    renderHandoffs: handoffs,
  });
  expect(report.status, report.reason).toBe('failed');
  const records = report.stages[0].checks;
  expect(records.find(({ name }) => name === 'current-paths')?.status).toBe('failed');
  expect(
    records.filter(({ name }) => name.startsWith('upstream-render:')).map(({ status }) => status),
  ).toEqual(['passed', 'passed', 'passed']);
  expect(runtime.accept).not.toHaveBeenCalled();
});

it('still accepts same-task rendering when direct handoff is not declared', async () => {
  const files = [
    file('source', 'author', 'brief.md', 'markdown'),
    file('result', 'author', 'brief.docx', 'converted word', { renderedFromVersionId: 'source' }),
  ];
  const { report, runtime } = await runnerFixture(files, [task('author'), task('review')], {
    goal: 'Create and render a document',
    criteria: ['Correct bytes'],
    checks: [{ kind: 'text', path: 'brief.docx', equals: 'converted word' }],
  });
  expect(report.status, report.reason).toBe('passed');
  expect(report.stages[0].checks.some(({ name }) => name.startsWith('upstream-render:'))).toBe(
    false,
  );
  expect(runtime.accept).toHaveBeenCalledOnce();
});
