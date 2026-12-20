import { expect, it } from 'vitest';
import { partnerLabel } from './partner-label';

it('distinguishes namesakes even when their short IDs collide', () => {
  const roster = [
    { id: 'mori', name: '星' },
    { id: 'partner-a-12345678', name: '星' },
    { id: 'partner-b-12345678', name: '星' },
    { id: 'luma', name: 'Luma' },
  ];
  const labels = roster.map(({ id }) => partnerLabel(id, roster));
  expect(new Set(labels).size).toBe(4);
  expect(labels[0]).toContain('mori');
  expect(labels[3]).toBe('Luma');
  expect(partnerLabel('removed', roster)).toBe('removed');
});
