import { describe, it, expect } from 'vitest';
import { submitSchema, skillCenterInputSchema } from '../../packages/contracts/src/index';
import {
  validateProvider,
  isTrustedSender,
  canOpenExternally,
  islandViewSchema,
  lifeSettingsSchema,
  forgetLifeSchema,
} from '../../apps/desktop/src/security';

describe('desktop privilege boundaries', () => {
  it('accepts a skill inspection scope only, never tool commands or permission overrides', () => {
    const input = { workspaceId: 'island', commissionId: 'commission' };
    expect(skillCenterInputSchema.parse(input)).toEqual(input);
    expect(skillCenterInputSchema.parse({ workspaceId: 'island' })).toEqual({
      workspaceId: 'island',
    });
    for (const extra of [
      { tool: 'process_run' },
      { input: {} },
      { approved: true },
      { scope: { allowProcess: true } },
      { commissionId: '../outside' },
      { workspaceId: '' },
    ]) {
      expect(skillCenterInputSchema.safeParse({ ...input, ...extra }).success).toBe(false);
    }
  });
  it('accepts only explicit, revision-bound life settings and deletion scopes', () => {
    const settings = { requestId: 'request', enabled: true, dailyLimit: 3, expectedRevision: 0 };
    expect(lifeSettingsSchema.parse(settings)).toEqual(settings);
    for (const extra of [
      { dailyLimit: 11 },
      { dailyLimit: 1.5 },
      { expectedRevision: -1 },
      { eventId: 'e' },
    ])
      expect(lifeSettingsSchema.safeParse({ ...settings, ...extra }).success).toBe(false);
    const forget = { requestId: 'r', workspaceId: 'w', expectedMemoryEpoch: 0 };
    expect(forgetLifeSchema.safeParse({ ...forget, scope: 'island' }).success).toBe(true);
    expect(forgetLifeSchema.safeParse({ ...forget, scope: 'event', eventId: 'e' }).success).toBe(
      true,
    );
    expect(forgetLifeSchema.safeParse({ ...forget, scope: 'event' }).success).toBe(false);
    expect(forgetLifeSchema.safeParse({ ...forget, scope: 'island', eventId: 'e' }).success).toBe(
      false,
    );
    expect(
      forgetLifeSchema.safeParse({ ...forget, workspaceId: '../other', scope: 'island' }).success,
    ).toBe(false);
  });
  it('only accepts the selected island, weather and subscription token from the renderer', () => {
    const input = {
      workspaceId: 'w',
      weatherMode: 'rain',
      generation: '9eada43a-a3a8-4808-8a82-5417ad916c19',
    };
    expect(islandViewSchema.parse(input)).toEqual(input);
    for (const extra of [
      { workspaceId: '../other' },
      { weatherMode: 'storm' },
      { generation: '' },
      { visible: true },
      { nowMs: 1 },
      { rosterIds: ['user'] },
      { events: [{ kind: 'first_tea' }] },
      { occupancy: [] },
      { positions: {} },
    ])
      expect(islandViewSchema.safeParse({ ...input, ...extra }).success).toBe(false);
  });
  it('accepts only an optional lead identifier, never renderer-supplied identities or verdicts', () => {
    const input = {
      requestId: 'r',
      workspaceId: 'w',
      goal: 'Create a file',
      criteria: ['File exists'],
      planningMode: 'auto',
      budget: { maxSteps: 5, maxMinutes: 1, maxRework: 0 },
      scope: {
        readRoots: [],
        writeRoots: [],
        allowProcess: false,
        allowNetwork: false,
        allowedHosts: [],
      },
    };
    expect(submitSchema.parse(input)).not.toHaveProperty('leadAgentId');
    expect(submitSchema.parse(input)).not.toHaveProperty('projectNotes');
    const note = { id: 'note-1', version: 2 };
    const selected = { ...input, projectNotes: [note] };
    expect(submitSchema.safeParse(selected).success).toBe(true);
    for (const projectNotes of [
      [note, note],
      [note, { ...note, version: 3 }],
      [{ ...note, version: 0 }],
      [{ ...note, body: 'injected' }],
      [{ ...note, id: '../island' }],
      [{ ...note, workspaceId: 'foreign' }],
      Array.from({ length: 6 }, (_, i) => ({ ...note, id: 'n' + i })),
    ])
      expect(submitSchema.safeParse({ ...input, projectNotes }).success).toBe(false);
    const named = { ...input, leadAgentId: 'partner-123' };
    expect(submitSchema.parse(named)).toEqual(named);
    for (const leadAgentId of ['', '../mori', 'x'.repeat(129), null, { id: 'luma' }])
      expect(submitSchema.safeParse({ ...input, leadAgentId }).success).toBe(false);
    for (const extra of [
      { agents: [] },
      { roster: [] },
      { approved: true },
      { allowProcess: true },
    ])
      expect(submitSchema.safeParse({ ...named, ...extra }).success).toBe(false);
  });
  it('accepts configured HTTPS vendors and localhost models only', () => {
    expect(
      validateProvider({
        kind: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        model: 'my-model',
        apiKey: 'secret',
      }).baseUrl,
    ).toBe('https://api.anthropic.com');
    expect(
      validateProvider({
        kind: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:11434/v1/',
        model: 'local',
      }).baseUrl,
    ).toBe('http://127.0.0.1:11434/v1');
    expect(() =>
      validateProvider({ kind: 'gemini', baseUrl: 'http://remote.example/v1', model: 'model' }),
    ).toThrow();
    expect(() =>
      validateProvider({
        kind: 'gemini',
        baseUrl: 'https://user:password@example.com',
        model: 'model',
      }),
    ).toThrow();
    expect(() =>
      validateProvider({ kind: 'unknown', baseUrl: 'https://example.com', model: 'model' }),
    ).toThrow();
  });
  it('never accepts remote or child frames as privileged desktop senders', () => {
    const expected = 'file:///E:/Astrisle/dist/client/index.html';
    expect(isTrustedSender(expected, expected, true)).toBe(true);
    expect(isTrustedSender('https://evil.example', expected, true)).toBe(false);
    expect(isTrustedSender(expected, expected, false)).toBe(false);
    expect(isTrustedSender('file:///E:/Astrisle/dist/client/other.html', expected, true)).toBe(
      false,
    );
  });
  it('does not launch generated executables, scripts, HTML or macro documents', () => {
    for (const path of ['a.exe', 'a.cmd', 'a.ps1', 'a.html', 'a.xlsm', 'a.docm', 'a.lnk', 'a.url'])
      expect(canOpenExternally(path)).toBe(false);
    for (const path of ['report.docx', 'data.xlsx', 'deck.pptx', 'view.pdf', 'image.png'])
      expect(canOpenExternally(path)).toBe(true);
  });
});
