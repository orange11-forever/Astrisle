import { randomUUID } from 'node:crypto';
import {
  startMockProviderServer,
  type MockProviderBody,
  type MockProviderHandler,
} from './mock-provider-server';
const call = (name: string, args: unknown) => ({
  id: randomUUID(),
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const respond = (...tool_calls: ReturnType<typeof call>[]) => ({
  choices: [{ message: { content: null, tool_calls } }],
});
export const draftResponse = {
  choices: [
    { message: { content: JSON.stringify({ title: '金额口径', body: '手续费单独列出。' }) } },
  ],
};

export async function startNoteProvider(
  onDraft?: MockProviderHandler,
  onWork?: MockProviderHandler,
) {
  const work: MockProviderBody[] = [];
  const drafts: MockProviderBody[] = [];
  const server = await startMockProviderServer(async (body, req, res) => {
    if (!body.tools) {
      drafts.push(body);
      return onDraft ? onDraft(body, req, res) : draftResponse;
    }
    work.push(body);
    if (onWork) {
      const response = await onWork(body, req, res);
      if (response !== undefined || res.writableEnded) return response;
    }
    const prompt = JSON.parse(body.messages.find((m: any) => m.role === 'user').content);
    if (!prompt.task) {
      const author = {
        key: 'draft',
        title: '编制结算表',
        description: '整理净额',
        kind: 'implement',
        agentId: 'mori',
        criterionIds: ['c1'],
        dependencies: [],
        outputPaths: ['net.txt'],
      };
      return respond(
        call('propose_plan', {
          tasks: [
            author,
            {
              ...author,
              key: 'audit',
              title: '核对结算表',
              description: '独立复验',
              kind: 'review',
              agentId: 'luma',
              dependencies: ['draft'],
              outputPaths: [],
            },
          ],
        }),
      );
    }
    const results = body.messages
      .filter((m: any) => m.role === 'tool')
      .map((m: any) => JSON.parse(m.content));
    if (prompt.task.kind === 'review') {
      if (!results.length) return respond(call('workspace_read', { path: 'net.txt' }));
      return respond(
        call('submit_review', {
          verdict: 'pass',
          versionIds: [prompt.inputs[0].versionId],
          evidenceIds: [results[0].evidenceId],
          summary: '独立核对净额通过',
        }),
      );
    }
    if (!results.length)
      return respond(call('workspace_write', { path: 'net.txt', content: prompt.goal }));
    return respond(
      call('submit_artifact', { path: 'net.txt', name: '净额', mediaType: 'text/plain' }),
      call('complete_task', { summary: '已生成结算表' }),
    );
  });
  return {
    server,
    work,
    drafts,
    provider: { kind: 'openai-compatible' as const, model: 'local-notes', baseUrl: server.baseUrl },
  };
}
