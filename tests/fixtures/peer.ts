import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, vi, expect } from 'vitest';
import { createExecutor } from '../../packages/executor/src/index';
import { createRuntime } from '../../packages/runtime/src/index';
import {
  startMockProviderServer,
  type MockProviderBody,
  type MockProviderHandler,
} from './mock-provider-server';

export function call(name: string, args: unknown) {
  return {
    id: randomUUID(),
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}
export const stop = () =>
  call('ask_input', { kind: 'input', title: 'Wait', detail: 'Wait for next step' });
export const answer = (citations = ['E1']) => ({
  choices: [{ message: { content: JSON.stringify({ answer: 'Net is 8', citations }) } }],
  usage: { prompt_tokens: 19, completion_tokens: 7 },
});

export function ask(evidenceId: string, question = 'What is the net?', partnerId = 'luma') {
  return call('ask_peer', { partnerId, question, refs: [{ kind: 'read', evidenceId }] });
}

export async function peerFixture(
  work: (
    results: any[],
    context: any,
    tools: string[],
  ) => ReturnType<typeof call>[] | Promise<ReturnType<typeof call>[]>,
  reply: MockProviderHandler = () => answer(),
  maxSteps = 30,
) {
  const dataRoot = await realpath(await mkdtemp(join(tmpdir(), 'astrisle-peer-')));
  const requests: MockProviderBody[] = [];
  const server = await startMockProviderServer(async (body, req, res) => {
    if (!body.tools) {
      requests.push(body);
      return reply(body, req, res);
    }
    const context = JSON.parse(body.messages.find((m: any) => m.role === 'user').content);
    const task = context.task;
    const results = body.messages
      .filter((m: any) => m.role === 'tool')
      .map((m: any) => JSON.parse(m.content));
    const tools = body.tools.map((t: any) => t.function.name);
    const second = context.goal === 'Other island' || context.goal === 'Concurrent island';
    const author = {
      key: 'work',
      title: 'Write',
      description: 'Write net.txt',
      agentId: second ? 'luma' : 'mori',
      criterionIds: ['c1'],
      kind: 'implement',
      dependencies: [],
      outputPaths: ['net.txt'],
    };
    const review = {
      ...author,
      key: 'review',
      title: 'Review',
      description: 'Check net.txt',
      agentId: second ? 'mori' : 'luma',
      kind: 'review',
      dependencies: ['work'],
      outputPaths: [],
    };
    const calls = !task
      ? [call('propose_plan', { tasks: [author, review] })]
      : context.goal === 'Other island'
        ? [stop()]
        : await work(results, context, tools);
    return { choices: [{ message: { content: null, tool_calls: calls } }] };
  });
  const executor = createExecutor({ projectRoot: process.cwd() });
  const open = () =>
    createRuntime({
      dataRoot,
      executor,
      getCredentials: async () => ({
        kind: 'openai-compatible',
        baseUrl: server.baseUrl,
        apiKey: 'local-secret-token',
        model: 'local',
      }),
    });
  const runtime = open();
  onTestFinished(async () => {
    await runtime.close();
    await server.close();
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 5 });
  });
  async function submit(goal: string) {
    const workspace = await runtime.createWorkspace({ name: 'PRIVATE_WORKSPACE' });
    await writeFile(join(workspace.workPath, 'input.csv'), 'gross,fee\n10,2\n');
    const result = await runtime.submit({
      requestId: randomUUID(),
      workspaceId: workspace.id,
      goal,
      criteria: ['Correct net'],
      planningMode: 'auto',
      budget: { maxSteps, maxMinutes: 5, maxRework: 2 },
      scope: {
        readRoots: [],
        writeRoots: [],
        allowedHosts: [],
        allowProcess: false,
        allowNetwork: false,
      },
    });
    expect(result.ok).toBe(true);
    return { id: result.commissionId!, workspace };
  }
  const { id, workspace } = await submit('PRIVATE_GOAL');
  const settled = async () =>
    vi.waitFor(
      async () => {
        const s = await runtime.snapshot(id);
        expect(
          s.commission.status !== 'active' || s.requests.some((r) => r.status === 'open'),
          s.commission.summary,
        ).toBe(true);
        return s;
      },
      { timeout: 10000 },
    );
  return { runtime, open, id, workspace, dataRoot, requests, settled, submit };
}
