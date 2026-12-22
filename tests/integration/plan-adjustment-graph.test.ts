import { expect, it } from 'vitest';
import type {
  Artifact,
  PlanTaskEdit,
  ProjectSnapshot,
  Task,
} from '../../packages/contracts/src/index';
import {
  applyTaskChanges,
  editableTaskIds,
  taskPlanState,
  validatePlanAdjustment,
} from '../../packages/domain/src/plan-adjustment';

const time = '2026-12-22T00:00:00Z';
const nextTime = '2026-12-22T00:01:00Z';
const none = new Set<string>();

function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    commissionId: 'commission',
    agentId: 'mori',
    title: id,
    description: `Work on ${id}`,
    kind: 'implement',
    status: 'queued',
    outputPaths: [`${id}.md`],
    dependencies: [],
    criterionIds: ['c1'],
    inputVersions: [],
    outputArtifactIds: [],
    step: 'Queued',
    attempts: 0,
    createdAt: time,
    updatedAt: time,
    ...overrides,
  };
}

function review(id: string, dependency: string, overrides: Partial<Task> = {}): Task {
  return task(id, {
    kind: 'review',
    agentId: 'luma',
    outputPaths: [],
    dependencies: [dependency],
    dependencyKinds: { [dependency]: 'artifact_available' },
    ...overrides,
  });
}

function artifact(overrides: Partial<Artifact> = {}): Artifact {
  return {
    id: 'source-file',
    versionId: 'source-v1',
    taskId: 'source',
    commissionId: 'commission',
    name: 'Source',
    relativePath: 'source.md',
    mediaType: 'text/markdown',
    sha256: 'a'.repeat(64),
    size: 42,
    createdAt: time,
    validity: 'current',
    inputVersions: [],
    ...overrides,
  };
}

function snapshot(): ProjectSnapshot {
  return {
    workspace: { id: 'workspace', name: 'Test', sourcePath: '', workPath: '', createdAt: time },
    commission: {
      id: 'commission',
      workspaceId: 'workspace',
      title: 'Example',
      goal: 'Produce and review files',
      status: 'active',
      revision: 2,
      leadAgentId: 'mori',
      planningMode: 'auto',
      scope: {
        readRoots: [],
        writeRoots: [],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: [],
      },
      criteria: [{ id: 'c1', description: 'Reviewed files' }],
      budget: { maxSteps: 20, maxMinutes: 5, maxRework: 2 },
      stepsUsed: 5,
      createdAt: time,
      updatedAt: time,
      acceptedArtifactIds: [],
      summary: 'Work in progress',
    },
    agents: [
      { id: 'mori', name: 'Mori', temperament: 'explorer' },
      { id: 'luma', name: 'Luma', temperament: 'organizer' },
      { id: 'nova', name: 'Nova', temperament: 'explorer' },
    ],
    tasks: [
      task('source', { status: 'passed', attempts: 1, outputArtifactIds: ['source-file'] }),
      review('source-review', 'source', {
        status: 'passed',
        attempts: 1,
        inputVersions: ['source-v1'],
      }),
      task('draft', {
        dependencies: ['source-review', 'source'],
        dependencyKinds: { 'source-review': 'task_passed', source: 'artifact_available' },
      }),
      review('draft-review', 'draft'),
    ],
    artifacts: [artifact()],
    evidence: [],
    requests: [],
    events: [],
    lastSequence: 0,
  };
}

it('adjusts only explicitly touched future tasks while retaining the stable graph and history', () => {
  const s = snapshot();
  const before = structuredClone(s);
  const changes = validatePlanAdjustment(
    s,
    [{ taskId: 'draft', agentId: 'nova', title: 'New draft' }],
    none,
  );
  expect(s).toEqual(before);
  expect(changes).toEqual([
    {
      taskId: 'draft',
      before: {
        agentId: 'mori',
        title: 'draft',
        description: 'Work on draft',
        dependencies: [
          { taskId: 'source-review', when: 'task_passed' },
          { taskId: 'source', when: 'artifact_available' },
        ],
      },
      after: {
        agentId: 'nova',
        title: 'New draft',
        description: 'Work on draft',
        dependencies: [
          { taskId: 'source-review', when: 'task_passed' },
          { taskId: 'source', when: 'artifact_available' },
        ],
      },
    },
  ]);
  applyTaskChanges(s, changes, nextTime);
  expect(s).toEqual({
    ...before,
    tasks: [
      before.tasks[0],
      before.tasks[1],
      { ...before.tasks[2], agentId: 'nova', title: 'New draft', updatedAt: nextTime },
      before.tasks[3],
    ],
  });
});

it('includes canonical gate edges only for edited eligible tasks', () => {
  const s = snapshot();
  s.tasks[2].dependencies = [];
  s.tasks[2].dependencyKinds = {};
  const changes = validatePlanAdjustment(
    s,
    [{ taskId: 'draft', dependencies: [{ taskId: 'source-review', when: 'artifact_available' }] }],
    none,
  );
  expect(changes[0].after.dependencies).toEqual([
    { taskId: 'source-review', when: 'task_passed' },
    { taskId: 'source', when: 'artifact_available' },
  ]);
  applyTaskChanges(s, changes, nextTime);
  expect(taskPlanState(s.tasks[2])).toEqual(changes[0].after);
  expect(s.tasks[3].dependencies).toEqual(['draft']);
});

it('rejects implicit normalization of untouched tasks', () => {
  const s = snapshot();
  s.tasks[2].dependencies = ['source-review'];
  s.tasks[2].dependencyKinds = { 'source-review': 'task_passed' };
  expect(() =>
    validatePlanAdjustment(s, [{ taskId: 'draft-review', title: 'Recheck' }], none),
  ).toThrow(/untouched/i);
});

it('requires explicit edits to consumers whose author inputs change behind a review gate', () => {
  const s = snapshot();
  s.tasks.push(
    task('extra'),
    review('extra-review', 'extra'),
    task('final', {
      dependencies: ['draft-review', 'draft'],
      dependencyKinds: { 'draft-review': 'task_passed', draft: 'artifact_available' },
    }),
    review('final-review', 'final'),
  );
  const reviewEdit: PlanTaskEdit = {
    taskId: 'draft-review',
    dependencies: [
      { taskId: 'draft', when: 'artifact_available' },
      { taskId: 'extra', when: 'artifact_available' },
    ],
  };
  expect(() => validatePlanAdjustment(s, [reviewEdit], none)).toThrow(/untouched task final/i);
  const changes = validatePlanAdjustment(
    s,
    [reviewEdit, { taskId: 'final', title: 'New final' }],
    none,
  );
  expect(changes.find((change) => change.taskId === 'final')?.after.dependencies).toEqual([
    { taskId: 'draft-review', when: 'task_passed' },
    { taskId: 'draft', when: 'artifact_available' },
    { taskId: 'extra', when: 'artifact_available' },
  ]);
});

it.each<PlanTaskEdit[]>([
  [],
  [{ taskId: 'draft' }],
  [{ taskId: 'draft', title: 'draft' }],
  [
    {
      taskId: 'draft',
      dependencies: [
        { taskId: 'source', when: 'artifact_available' },
        { taskId: 'source-review', when: 'task_passed' },
      ],
    },
  ],
  [
    { taskId: 'draft', title: 'Changed' },
    { taskId: 'draft', description: 'Duplicate' },
  ],
  [
    { taskId: 'draft', title: 'Changed' },
    { taskId: 'draft-review', title: 'draft-review' },
  ],
  [{ taskId: 'draft', title: '  ' }],
  [{ taskId: 'draft', title: 'x'.repeat(161) }],
  [{ taskId: 'draft', description: 'x'.repeat(2001) }],
  [{ taskId: 'draft', title: 'Changed', outputPaths: ['hidden.md'] } as PlanTaskEdit],
  [
    {
      taskId: 'draft',
      dependencies: [
        { taskId: 'source', when: 'artifact_available' },
        { taskId: 'source', when: 'task_passed' },
      ],
    },
  ],
  [{ taskId: 'draft', dependencies: [{ taskId: 'foreign', when: 'artifact_available' }] }],
  [{ taskId: 'missing', title: 'Changed' }],
  [{ taskId: 'draft', agentId: 'user' }],
  [{ taskId: 'draft', agentId: 'foreign' }],
])('rejects malformed, foreign, duplicate or ineffective proposals %#', (...input) => {
  const s = snapshot();
  const before = structuredClone(s);
  expect(() => validatePlanAdjustment(s, input, none)).toThrow();
  expect(s).toEqual(before);
});

it('rejects cyclic, deadlocking, unreviewed and self-reviewing adjustments', () => {
  const s = snapshot();
  expect(() =>
    validatePlanAdjustment(
      s,
      [{ taskId: 'draft', dependencies: [{ taskId: 'draft-review', when: 'task_passed' }] }],
      none,
    ),
  ).toThrow(/cycle/i);
  expect(() =>
    validatePlanAdjustment(s, [{ taskId: 'draft-review', dependencies: [] }], none),
  ).toThrow(/review/i);
  expect(() => validatePlanAdjustment(s, [{ taskId: 'draft', agentId: 'luma' }], none)).toThrow(
    /review/i,
  );
  s.tasks[2].dependencies = ['source'];
  s.tasks[2].dependencyKinds = { source: 'task_passed' };
  s.tasks[0].status = 'queued';
  s.tasks[0].attempts = 0;
  s.tasks[0].outputArtifactIds = [];
  s.tasks[1].status = 'rework_required';
  s.artifacts = [];
  expect(() =>
    validatePlanAdjustment(
      s,
      [
        {
          taskId: 'draft-review',
          dependencies: [
            { taskId: 'source', when: 'artifact_available' },
            { taskId: 'draft', when: 'artifact_available' },
          ],
        },
      ],
      none,
    ),
  ).toThrow(/deadlock/i);
});

it('retains the named lead and validates output ownership across the whole live graph', () => {
  const s = snapshot();
  s.tasks[0].agentId = 'nova';
  expect(() => validatePlanAdjustment(s, [{ taskId: 'draft', agentId: 'nova' }], none)).toThrow(
    /lead/i,
  );
  s.tasks[0].outputPaths = ['DRAFT.md'];
  expect(() => validatePlanAdjustment(s, [{ taskId: 'draft', title: 'Updated' }], none)).toThrow(
    /output path/i,
  );
});

it('rejects a future output reservation that conflicts with an already published unplanned path', () => {
  const s = snapshot();
  delete s.tasks[0].outputPaths;
  s.artifacts[0].relativePath = 'DRAFT.md';
  expect(() => validatePlanAdjustment(s, [{ taskId: 'draft', title: 'Updated' }], none)).toThrow(
    /output path/i,
  );
});

it('rejects ambiguous current paths independently of planned reservations', () => {
  const s = snapshot();
  s.artifacts.push(
    artifact({
      id: 'conflicting-file',
      versionId: 'conflicting-version',
      relativePath: 'SOURCE.md',
    }),
  );
  expect(() => validatePlanAdjustment(s, [{ taskId: 'draft', title: 'Updated' }], none)).toThrow(
    /output path/i,
  );
});

it('cannot drop upstream external skill taint by removing the dependency chain', () => {
  const s = snapshot();
  s.tasks[0].externalSkillTainted = true;
  expect(() => validatePlanAdjustment(s, [{ taskId: 'draft', dependencies: [] }], none)).toThrow(
    /taint/i,
  );
  expect(validatePlanAdjustment(s, [{ taskId: 'draft', title: 'Updated' }], none)).toHaveLength(1);
});

it('retains transitive external skill taint through historical replacement links', () => {
  const s = snapshot();
  s.tasks[0].replacesTaskId = 'old-source';
  s.tasks.push(task('old-source', { status: 'rework_required', externalSkillTainted: true }));
  expect(() => validatePlanAdjustment(s, [{ taskId: 'draft', dependencies: [] }], none)).toThrow(
    /taint/i,
  );
});

it('rejects known forwarded-file self-review even when the forwarding partner differs', () => {
  const s = snapshot();
  Object.assign(s.tasks[2], {
    agentId: 'luma',
    status: 'passed',
    attempts: 1,
    inputVersions: ['source-v1'],
    outputArtifactIds: ['source-file'],
  });
  s.tasks[3].agentId = 'nova';
  expect(() =>
    validatePlanAdjustment(s, [{ taskId: 'draft-review', agentId: 'mori' }], none),
  ).toThrow(/own work/i);
});

it('does not count a completed forwarded handoff toward the named lead’s own output', () => {
  const s = snapshot();
  s.tasks[0].agentId = 'nova';
  Object.assign(s.tasks[2], {
    status: 'passed',
    attempts: 1,
    inputVersions: ['source-v1'],
    outputArtifactIds: ['source-file'],
  });
  s.tasks.push(task('final'), review('final-review', 'final', { agentId: 'nova' }));
  expect(() => validatePlanAdjustment(s, [{ taskId: 'final', agentId: 'luma' }], none)).toThrow(
    /lead/i,
  );
});

it('ignores replaced and cancelled history when checking live output reservations and dependencies', () => {
  const s = snapshot();
  const old = task('old', {
    status: 'rework_required',
    outputPaths: ['draft.md'],
    dependencies: ['missing'],
  });
  s.tasks.push(old, task('cancelled', { status: 'cancelled' }));
  const original = structuredClone(s);
  expect(editableTaskIds(s, none)).toEqual(['draft', 'draft-review']);
  expect(() =>
    validatePlanAdjustment(
      s,
      [{ taskId: 'draft', dependencies: [{ taskId: 'old', when: 'task_passed' }] }],
      none,
    ),
  ).toThrow(/dependency/i);
  const changes = validatePlanAdjustment(s, [{ taskId: 'draft', title: 'Updated' }], none);
  applyTaskChanges(s, changes, nextTime);
  expect(s.tasks.slice(-2)).toEqual(original.tasks.slice(-2));
});

it('allows editing a future task referenced by an unstarted cancelled task', () => {
  const s = snapshot();
  s.tasks.push(task('cancelled', { status: 'cancelled', dependencies: ['draft'] }));
  expect(editableTaskIds(s, none)).toEqual(['draft', 'draft-review']);
  expect(validatePlanAdjustment(s, [{ taskId: 'draft', title: 'Updated' }], none)).toHaveLength(1);
});

it.each([
  [
    'attempts',
    (s: ProjectSnapshot) => {
      s.tasks[2].attempts = 1;
    },
  ],
  [
    'input versions',
    (s: ProjectSnapshot) => {
      s.tasks[2].inputVersions = ['source-v1'];
    },
  ],
  [
    'output IDs',
    (s: ProjectSnapshot) => {
      s.tasks[2].outputArtifactIds = ['forwarded'];
    },
  ],
  [
    'artifacts',
    (s: ProjectSnapshot) => {
      s.artifacts.push(artifact({ taskId: 'draft', validity: 'stale' }));
    },
  ],
  [
    'events',
    (s: ProjectSnapshot) => {
      s.events.push({
        id: 'start',
        sequence: 1,
        commissionId: 'commission',
        taskId: 'draft',
        type: 'task_started',
        message: 'Started',
        createdAt: time,
      });
    },
  ],
  [
    'requests',
    (s: ProjectSnapshot) => {
      s.requests.push({
        id: 'request',
        commissionId: 'commission',
        taskId: 'draft',
        kind: 'input',
        title: 'Input',
        detail: '',
        status: 'answered',
        createdAt: time,
      });
    },
  ],
  [
    'evidence',
    (s: ProjectSnapshot) => {
      s.evidence.push({
        id: 'evidence',
        taskId: 'draft',
        kind: 'tool',
        summary: '',
        detail: '',
        status: 'failed',
        artifactVersionIds: [],
        createdAt: time,
      });
    },
  ],
  [
    'replacements',
    (s: ProjectSnapshot) => {
      s.tasks[2].replacesTaskId = 'old';
    },
  ],
  [
    'rework versions',
    (s: ProjectSnapshot) => {
      s.tasks[2].rejectedVersionIds = ['old-version'];
    },
  ],
  [
    'tainted work',
    (s: ProjectSnapshot) => {
      s.tasks[2].externalSkillTainted = true;
    },
  ],
  [
    'started downstream',
    (s: ProjectSnapshot) => {
      s.tasks[3].status = 'running';
      s.tasks[3].attempts = 1;
    },
  ],
] as const)('protects future-looking tasks with %s', (_label, change) => {
  const s = snapshot();
  change(s);
  expect(editableTaskIds(s, none)).not.toContain('draft');
  expect(() => validatePlanAdjustment(s, [{ taskId: 'draft', title: 'Updated' }], none)).toThrow();
});

it('protects externally supplied in-use tasks and cannot edit cancelled or foreign tasks', () => {
  const s = snapshot();
  const blocked = new Set(['draft-review']);
  expect(editableTaskIds(s, blocked)).toEqual([]);
  expect(() =>
    validatePlanAdjustment(s, [{ taskId: 'draft-review', title: 'Updated' }], blocked),
  ).toThrow();
  s.tasks[2].status = 'cancelled';
  s.tasks[3].commissionId = 'foreign';
  expect(editableTaskIds(s, none)).toEqual([]);
});
