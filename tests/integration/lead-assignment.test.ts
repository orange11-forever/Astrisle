import { rm } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import type { RuntimeOptions, SubmitInput } from '../../packages/contracts/src/index';
import { agentsFromCharacters } from '../../packages/domain/src/index';
import { createRuntime } from '../../packages/runtime/src/index';
import { createCanonicalTempDir } from '../fixtures/temp-dir';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(getCredentials: RuntimeOptions['getCredentials'] = async () => null) {
  const dataRoot = await createCanonicalTempDir('astrisle-lead-');
  cleanup.push(() => rm(dataRoot, { recursive: true, force: true, maxRetries: 5 }));
  const options: RuntimeOptions = {
    dataRoot,
    getCredentials,
    executor: {
      definitions: () => [],
      execute: async () => ({ ok: false, output: 'unexpected call' }),
      capabilities: async () => [],
    },
  };
  const start = () => createRuntime(options);
  let runtime = start();
  cleanup.push(() => runtime.close());
  const workspace = await runtime.createWorkspace({ name: 'Lead test' });
  const input: SubmitInput = {
    requestId: 'lead-request',
    workspaceId: workspace.id,
    goal: 'Mori writes the file and Luma reviews.',
    criteria: ['Publish result.txt'],
    planningMode: 'review_first',
    scope: {
      readRoots: [],
      writeRoots: [],
      allowProcess: false,
      allowNetwork: false,
      allowedHosts: [],
    },
    budget: { maxSteps: 10, maxMinutes: 5, maxRework: 1 },
  };
  return {
    runtime,
    input,
    async restart() {
      await runtime.close();
      runtime = start();
      return runtime;
    },
  };
}

it('binds a lead to the submitted roster and replays the original receipt', async () => {
  const { runtime, input, restart } = await fixture();
  const selectedId = 'partner-e38d8b11-11d5-4418-ab15-f32f5b4aa9c8';
  const roster = agentsFromCharacters([
    { id: 'mori', displayName: '星' },
    { id: selectedId, displayName: '星' },
    { id: 'user', displayName: '星' },
  ]);
  const request = { ...input, leadAgentId: selectedId };
  const first = await runtime.submit(request, roster);
  expect(first.ok).toBe(true);
  const saved = await runtime.snapshot(first.commissionId!);
  expect(saved.commission.leadAgentId).toBe(selectedId);
  expect(saved.agents).toEqual(roster);
  const renamed = roster.map((agent) => ({ ...agent, name: 'New ' + agent.id }));
  expect(await runtime.submit(request, renamed)).toEqual(first);
  const other = await runtime.createWorkspace({ name: 'Automatic' });
  const legacy = await runtime.submit({ ...input, requestId: 'legacy', workspaceId: other.id });
  const reopened = await restart();
  expect(await reopened.submit(request)).toEqual(first);
  expect((await reopened.submit({ ...request, leadAgentId: 'mori' })).code).toBe(
    'request_conflict',
  );
  expect((await reopened.submit(input)).code).toBe('request_conflict');
  const recovered = await reopened.snapshot(first.commissionId!);
  expect(recovered.commission.leadAgentId).toBe(selectedId);
  expect(recovered.agents).toEqual(roster);
  expect((await reopened.snapshot(legacy.commissionId!)).commission).not.toHaveProperty(
    'leadAgentId',
  );
  expect((await reopened.bootstrap()).commissions).toHaveLength(2);
});

it('rejects an invalid, removed or avatar lead without creating a commission or receipt', async () => {
  const { runtime, input } = await fixture();
  for (const leadAgentId of ['user', 'partner-removed', '', 'mori/other']) {
    expect(await runtime.submit({ ...input, leadAgentId })).toMatchObject({
      ok: false,
      code: 'invalid_lead',
    });
  }
  expect((await runtime.bootstrap()).commissions).toEqual([]);
  expect((await runtime.submit({ ...input, leadAgentId: 'luma' })).ok).toBe(true);
});
