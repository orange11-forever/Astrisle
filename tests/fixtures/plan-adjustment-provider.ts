import { startMockProviderServer, type MockProviderBody } from './mock-provider-server';
import { randomUUID } from 'node:crypto';
function call(name: string, args: unknown) {
  return {
    id: randomUUID(),
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

export type Scenario = {
  reviewFirst?: boolean;
  named?: boolean;
  duplicate?: boolean;
  forged?: boolean;
  invalid?: boolean;
  wait?: boolean;
  consult?: boolean;
  maxSteps?: number;
};
const result = (...calls: ReturnType<typeof call>[]) => ({
  choices: [{ message: { content: null, tool_calls: calls } }],
});
const review = (versionIds: string[], evidenceIds: string[]) =>
  call('submit_review', { versionIds, evidenceIds, summary: 'Verified', verdict: 'pass' });
export async function startPlanProvider(options: Scenario = {}) {
  const proposals: MockProviderBody[] = [];
  const receipts: any[] = [];
  const execution: string[] = [];
  let requestTaskId = '';
  const makeTask = (
    key: string,
    agentId: string,
    dependencies: string[],
    kind: 'review' | 'implement' = 'implement',
  ) => ({
    key,
    agentId,
    title: key,
    description: 'Prepare ' + key,
    kind,
    dependencies,
    criterionIds: ['c1'],
    outputPaths: kind === 'review' ? [] : [key + '.txt'],
  });
  const tasks = [
    makeTask('draft', 'mori', []),
    makeTask('check', 'luma', ['draft'], 'review'),
    makeTask('final', options.named ? 'luma' : 'mori', ['check']),
    makeTask('audit', options.named ? 'mori' : 'luma', ['final'], 'review'),
  ];
  const server = await startMockProviderServer((body) => {
    const ctx = JSON.parse(body.messages.find((m: any) => m.role === 'user').content);
    if (!body.tools && options.consult)
      return {
        choices: [
          { message: { content: JSON.stringify({ answer: 'The fee is 7.', citations: ['E1'] }) } },
        ],
      };
    const tools = body.tools.map((t: any) => t.function.name);
    if (tools.includes('propose_plan')) return result(call('propose_plan', { tasks }));
    if (tools.includes('propose_plan_adjustment')) {
      proposals.push(body);
      if (options.wait) return;
      const find = (title: string) => ctx.tasks.find((t: any) => t.title === title).taskId;
      const changes = options.named
        ? [
            {
              taskId: find('final'),
              title: 'Reassigned',
              description: 'Check fee before publishing',
            },
          ]
        : [
            { taskId: find('final'), title: 'Reassigned', agentId: 'luma' },
            { taskId: find('audit'), agentId: 'mori' },
          ];
      return {
        ...result(
          call('propose_plan_adjustment', {
            rationale: 'The new fee requires a second calculation.',
            changes,
            ...(options.invalid ? { scope: { allowProcess: true } } : {}),
          }),
        ),
        usage: { prompt_tokens: 9, completion_tokens: 4 },
      };
    }
    const task = ctx.task;
    const actions = body.messages
      .filter((m: any) => m.role === 'tool')
      .map((m: any) => JSON.parse(m.content));
    if (!actions.length) execution.push(task.title + ' / ' + task.agentId);
    if (task.kind === 'review') {
      const target = ctx.inputs[0];
      return !actions.length
        ? result(call('workspace_read', { path: target.relativePath }))
        : result(review([target.versionId], [actions[0].evidenceId]));
    }
    if (task.title === 'draft') {
      requestTaskId = task.id;
      if (!actions.length) return result(call('workspace_read', { path: 'ledger.csv' }));
      if (options.consult && actions.length === 1)
        return result(
          call('ask_peer', {
            partnerId: 'luma',
            question: 'Verify the fee',
            refs: [{ kind: 'read', evidenceId: actions[0].evidenceId }],
          }),
        );
      if (options.consult && actions.length === 2)
        return result(
          call('record_peer_decision', {
            consultationId: actions[1].consultationId,
            adopted: true,
            reason: 'Matches the source',
          }),
        );
      if (actions.length === (options.consult ? 3 : 1)) {
        const args = {
          reason: 'The stated fee differs from the input.',
          planRevision: 0,
          ...(options.consult
            ? { consultationIds: [actions[1].consultationId] }
            : { evidenceIds: [options.forged ? 'other-task' : actions[0].evidenceId] }),
        };
        const request = () => call('request_plan_adjustment', args);
        return result(request(), ...(options.duplicate ? [request()] : []));
      }
      receipts.push(...actions.slice(1));
    }
    const path = task.outputPaths[0];
    return result(
      call('workspace_write', { path, content: task.title }),
      call('submit_artifact', { path, name: path, mediaType: 'text/plain' }),
      call('complete_task', { summary: 'Published' }),
    );
  });
  return {
    server,
    proposals,
    receipts,
    execution,
    get requestTaskId() {
      return requestTaskId;
    },
  };
}
