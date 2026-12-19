import { expect, it } from 'vitest';
import type { ProjectSnapshot } from '../../packages/contracts/src/index';
import { countToolReceipts } from '../fixtures/scene-parity';

it('detects a repeated successful tool call even when the final file is unchanged', () => {
  const evidence: ProjectSnapshot['evidence'] = [
    {
      id: 'receipt-1',
      kind: 'tool',
      summary: 'workspace_write: success',
      detail: JSON.stringify({ name: 'workspace_write' }),
      status: 'passed',
      artifactVersionIds: [],
      createdAt: '',
    },
  ];
  const events: ProjectSnapshot['events'] = ['tool_started', 'tool_finished'].map((type, i) => ({
    id: `event-${i}`,
    commissionId: 'test',
    sequence: i + 1,
    type,
    message: '',
    createdAt: '',
  }));
  const baseline = countToolReceipts({ evidence, events });
  const repeated = countToolReceipts({
    evidence: [...evidence, { ...evidence[0], id: 'receipt-2' }],
    events: [...events, ...events.map((event) => ({ ...event, id: `${event.id}-2` }))],
  });
  expect(baseline).toEqual({ workspace_write: 1 });
  expect(repeated).toEqual({ workspace_write: 2 });
  expect(() => expect(repeated).toEqual(baseline)).toThrow();
  expect(() => countToolReceipts({ evidence, events: events.slice(0, 1) })).toThrow();
});
