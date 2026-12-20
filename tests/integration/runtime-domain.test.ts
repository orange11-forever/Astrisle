import { expect, it } from 'vitest';
import { agents, agentsFromCharacters, validatePlan, ready } from '../../packages/domain/src/index';
import type { ProjectSnapshot, Task } from '../../packages/contracts/src/index';
const criteria = [{ id: 'c1', description: 'working files' }];
const valid = [
  {
    key: 'build',
    title: 'Build',
    description: 'Create project',
    kind: 'implement',
    agentId: 'mori',
    dependencies: [],
    criterionIds: ['c1'],
  },
  {
    key: 'check',
    title: 'Review',
    description: 'Verify actual files',
    kind: 'review',
    agentId: 'luma',
    dependencies: ['build'],
    dependencyKinds: { build: 'artifact_available' },
    criterionIds: ['c1'],
  },
];
it('requires a lead to author a task with a valid criterion and an independent reviewer', () => {
  expect(() => validatePlan(valid, criteria, agents, 'luma')).toThrow(/lead/i);
  expect(() => validatePlan(valid, criteria, agents, 'missing')).toThrow(/lead/i);
  expect(validatePlan(valid, criteria, agents, 'mori')).toHaveLength(2);
  expect(() =>
    validatePlan([{ ...valid[0], criterionIds: ['missing'] }, valid[1]], criteria, agents, 'mori'),
  ).toThrow();
  expect(() =>
    validatePlan([valid[0], { ...valid[1], agentId: 'mori' }], criteria, agents, 'mori'),
  ).toThrow();
});

it('validates optional output reservations independently of the task order', () => {
  const [author, reviewer] = valid;
  const second = { ...author, key: 'second', outputPaths: ['reports/Result.md'] };
  const both = { ...reviewer, dependencies: ['build', 'second'] };
  const first = { ...author, outputPaths: ['reports/result.md'] };
  expect(() => validatePlan([second, first, both], criteria)).toThrow(/output path/i);
  expect(() => validatePlan([first, { ...reviewer, outputPaths: ['memo.md'] }], criteria)).toThrow(
    /review/i,
  );
  for (const path of ['../bad.md', 'C:/bad', '/absolute', 'a/../other', 'a//b', 'bad.'])
    expect(() => validatePlan([{ ...author, outputPaths: [path] }, reviewer], criteria)).toThrow(
      /output path/i,
    );
  expect(
    validatePlan([first, { ...second, outputPaths: ['reports/different.md'] }, both], criteria)[0]
      .outputPaths,
  ).toEqual(first.outputPaths);
});

it('validates a dynamic two-agent DAG and rejects self-review, cycles and uncovered criteria', () => {
  expect(validatePlan(valid, criteria)).toHaveLength(2);
  expect(() =>
    validatePlan(
      valid.map((t) => ({ ...t, agentId: 'mori' })),
      criteria,
    ),
  ).toThrow();
  expect(() =>
    validatePlan(
      valid.map((t) => (t.key === 'build' ? { ...t, dependencies: ['check'] } : t)),
      criteria,
    ),
  ).toThrow();
  expect(() => validatePlan(valid, [...criteria, { id: 'c2', description: 'missing' }])).toThrow();
});
it('restricts assignments to the commissioned partners and rejects any self-reviewed input', () => {
  const id = 'partner-30165261-f00f-4f96-9e13-88e46cf7cdd2';
  const roster = agentsFromCharacters([
    { id: 'mori', displayName: 'Renamed Mori' },
    { id: 'luma', displayName: 'Luma' },
    { id: 'user', displayName: 'Player' },
    { id, displayName: 'Nova' },
  ]);
  expect(roster).toEqual([
    { id: 'mori', name: 'Renamed Mori', temperament: 'explorer' },
    { id: 'luma', name: 'Luma', temperament: 'organizer' },
    { id, name: 'Nova', temperament: 'explorer' },
  ]);
  const newcomer = { ...valid[0], key: 'second', agentId: id };
  for (const agentId of ['user', 'partner-unknown'])
    expect(() =>
      validatePlan([{ ...newcomer, key: 'build', agentId }, valid[1]], criteria, roster),
    ).toThrow();
  const independent = { ...valid[1], dependencies: ['build', 'second'] };
  const mixed = { ...independent, key: 'mixed', agentId: id };
  expect(validatePlan([valid[0], newcomer, independent], criteria, roster)).toHaveLength(3);
  expect(() => validatePlan([valid[0], newcomer, independent, mixed], criteria, roster)).toThrow(
    /own work/,
  );
});
it('normalizes direct review dependencies so author review cannot deadlock on task_passed', () => {
  const plan = valid.map((t) => ({ ...t, dependencyKinds: undefined }));
  expect(validatePlan(plan, criteria)[1].dependencyKinds?.build).toBe('artifact_available');
  const explicit = valid.map((t) => ({
    ...t,
    dependencyKinds: t.kind === 'review' ? { build: 'task_passed' } : undefined,
  }));
  expect(validatePlan(explicit, criteria)[1].dependencyKinds?.build).toBe('artifact_available');
});
it.each([false, true])(
  'pins every direct author behind a review gate (reversed plan: %s)',
  (reverse) => {
    const research = { ...valid[0], key: 'research', kind: 'investigate', title: 'Prepare facts' };
    const review = { ...valid[1], dependencies: ['build', 'research'] };
    const renderer = {
      ...valid[0],
      key: 'render',
      agentId: 'luma',
      title: 'Produce deliverables from reviewed sources',
      dependencies: ['check'],
      dependencyKinds: reverse ? { check: 'artifact_available' } : undefined,
    };
    const renderReview = {
      ...valid[1],
      key: 'review-render',
      agentId: 'mori',
      dependencies: ['render'],
      dependencyKinds: undefined,
    };
    const plan = [valid[0], research, review, renderer, renderReview];
    if (reverse) plan.reverse();
    const original = structuredClone(plan);
    const normalized = validatePlan(plan, criteria);
    const consumer = normalized.find((task) => task.key === 'render')!;
    expect(consumer.dependencies).toEqual(['check', 'build', 'research']);
    expect(consumer.dependencyKinds).toEqual({
      check: 'task_passed',
      build: 'artifact_available',
      research: 'artifact_available',
    });
    expect(normalized.find((task) => task.key === 'review-render')?.dependencies).toEqual([
      'render',
    ]);
    expect(plan).toEqual(original);
  },
);
it('adds only missing author dependencies across multiple review gates and leaves review scopes unchanged', () => {
  const research = { ...valid[0], key: 'research', kind: 'investigate' };
  const source = { ...valid[0], key: 'source' };
  const firstReview = { ...valid[1], dependencies: ['build', 'research'] };
  const secondReview = {
    ...valid[1],
    key: 'second-review',
    dependencies: ['check', 'research', 'source'],
    dependencyKinds: { check: 'artifact_available' },
  };
  const consumer = {
    ...valid[0],
    key: 'render',
    agentId: 'luma',
    dependencies: ['second-review', 'check', 'build', 'research', 'check'],
    dependencyKinds: {
      'second-review': 'task_passed',
      build: 'task_passed',
      research: 'artifact_available',
    },
  };
  const renderReview = {
    ...valid[1],
    key: 'review-render',
    agentId: 'mori',
    dependencies: ['render'],
    dependencyKinds: undefined,
  };
  const normalized = validatePlan(
    [renderReview, consumer, source, secondReview, research, firstReview, valid[0]],
    criteria,
  );
  expect(normalized.find((task) => task.key === 'render')).toMatchObject({
    dependencies: ['second-review', 'check', 'build', 'research', 'source'],
    dependencyKinds: {
      'second-review': 'task_passed',
      check: 'task_passed',
      build: 'task_passed',
      research: 'artifact_available',
      source: 'artifact_available',
    },
  });
  expect(normalized.find((task) => task.key === 'second-review')).toMatchObject({
    dependencies: ['check', 'research', 'source'],
    dependencyKinds: {
      check: 'task_passed',
      research: 'artifact_available',
      source: 'artifact_available',
    },
  });
});
it('requires direct independent review of preparatory outputs instead of transitive coverage', () => {
  const research = { ...valid[0], key: 'research', title: 'Read inputs', kind: 'investigate' };
  const build = { ...valid[0], dependencies: ['research'] };
  expect(() => validatePlan([research, build, valid[1]], criteria)).toThrow(/direct/i);
});
it('rejects implicit review deadlocks and accepts a review before the next author', () => {
  const research = { ...valid[0], key: 'research', title: 'Read inputs', kind: 'investigate' };
  const build = { ...valid[0], dependencies: ['research'] };
  const lateReview = { ...valid[1], dependencies: ['research', 'build'] };
  expect(() => validatePlan([research, build, lateReview], criteria)).toThrow(/deadlock/i);
  const earlyReview = {
    ...valid[1],
    key: 'review-research',
    dependencies: ['research'],
    dependencyKinds: undefined,
  };
  expect(validatePlan([research, earlyReview, build, valid[1]], criteria)).toHaveLength(4);
  expect(
    validatePlan(
      [research, { ...build, dependencyKinds: { research: 'artifact_available' } }, lateReview],
      criteria,
    ),
  ).toHaveLength(3);
});
it('waits for a complete author handoff before starting review or downstream artifact_available tasks', () => {
  const author: Task = {
    id: 'build',
    kind: 'implement',
    status: 'running',
    outputArtifactIds: ['one-draft', 'one'],
    commissionId: 'c',
    agentId: 'mori',
    title: 'Build',
    description: 'Create files',
    dependencies: [],
    criterionIds: ['c1'],
    inputVersions: [],
    step: 'Working',
    attempts: 1,
    createdAt: '',
    updatedAt: '',
  };
  const reviewer: Task = {
    ...author,
    id: 'review',
    agentId: 'luma',
    kind: 'review',
    status: 'queued',
    dependencies: ['build'],
    dependencyKinds: { build: 'artifact_available' },
    outputArtifactIds: [],
  };
  const consumer: Task = {
    ...reviewer,
    id: 'render',
    agentId: 'nova',
    kind: 'implement',
  };
  const strictConsumer: Task = {
    ...consumer,
    id: 'strict-render',
    dependencyKinds: { build: 'task_passed' },
  };
  const snapshot = {
    tasks: [author, reviewer, consumer, strictConsumer],
    artifacts: [
      { id: 'one-draft', validity: 'stale' },
      { id: 'one', validity: 'current' },
    ],
  } as ProjectSnapshot;
  expect(ready(reviewer, snapshot)).toBe(false);
  expect(ready(consumer, snapshot)).toBe(false);
  expect(ready({ ...consumer, kind: 'investigate' }, snapshot)).toBe(false);
  expect(ready({ ...consumer, kind: 'integrate' }, snapshot)).toBe(false);
  author.outputArtifactIds.push('two');
  snapshot.artifacts.push({ id: 'two', validity: 'current' } as ProjectSnapshot['artifacts'][0]);
  expect(ready(consumer, snapshot)).toBe(false);
  author.status = 'awaiting_review';
  expect(ready(reviewer, snapshot)).toBe(true);
  expect(ready(consumer, snapshot)).toBe(true);
  expect(ready(strictConsumer, snapshot)).toBe(false);
  author.status = 'passed';
  expect(ready(strictConsumer, snapshot)).toBe(true);
  author.status = 'failed';
  expect(ready(reviewer, snapshot)).toBe(false);
  expect(ready(consumer, snapshot)).toBe(false);
});
