import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { expect, it } from 'vitest';
import {
  discoveryEnabled,
  enabledPartnerSkills,
  skillVersion,
  skillVersionInput,
  validatePartnerSkillSettings,
} from '@astrisle/contracts';
import type { PartnerSkillInstruction, PartnerSkillSettings } from '@astrisle/contracts';
import { CharacterStore } from '../../apps/desktop/src/characters';
import { agentsFromCharacters } from '../../packages/domain/src/index';
import { createCanonicalTempDir } from '../fixtures/temp-dir';

const local = { name: '编写报告', content: '逐项核对来源。' };
const settings: PartnerSkillSettings = {
  instructions: [local],
  autoDiscover: true,
  repositories: ['openai/skills'],
};

it('keeps old settings enabled for all tasks without adding defaults to the stored profile', () => {
  const legacy = validatePartnerSkillSettings(settings);
  expect(legacy).toEqual(settings);
  for (const kind of ['investigate', 'implement', 'review', 'integrate', 'office'] as const) {
    expect(enabledPartnerSkills(legacy, kind)).toEqual([local]);
    expect(discoveryEnabled(legacy, kind)).toBe(true);
  }
  expect(enabledPartnerSkills(undefined)).toEqual([]);
  expect(discoveryEnabled(undefined)).toBe(false);
});

it('applies skill and discovery scopes independently and maps legacy office work to implementation', () => {
  const scoped = validatePartnerSkillSettings({
    ...settings,
    instructions: [
      local,
      { ...local, name: '写作', source: 'manual', taskKinds: ['implement'] },
      { ...local, name: '核验', source: 'import', taskKinds: ['review', 'integrate'] },
      { ...local, name: '暂停', enabled: false },
    ],
    discoveryTaskKinds: ['implement', 'investigate'],
  });
  const names = (kind?: Parameters<typeof enabledPartnerSkills>[1]) =>
    enabledPartnerSkills(scoped, kind).map(({ name }) => name);
  expect(names()).toEqual(['编写报告', '写作', '核验']);
  expect(names('office')).toEqual(['编写报告', '写作']);
  expect(names('review')).toEqual(['编写报告', '核验']);
  expect(names('investigate')).toEqual(['编写报告']);
  expect(discoveryEnabled(scoped)).toBe(true);
  expect(discoveryEnabled(scoped, 'office')).toBe(true);
  expect(discoveryEnabled(scoped, 'review')).toBe(false);
  expect(discoveryEnabled({ ...scoped, autoDiscover: false }, 'implement')).toBe(false);
});

it('rejects invalid scope lists and unrecognized settings or instruction fields', () => {
  for (const kinds of [[], ['review', 'review'], ['office'], ['unknown'], 'review', null]) {
    expect(() =>
      validatePartnerSkillSettings({ ...settings, discoveryTaskKinds: kinds }),
    ).toThrow();
    expect(() =>
      validatePartnerSkillSettings({ ...settings, instructions: [{ ...local, taskKinds: kinds }] }),
    ).toThrow();
  }
  for (const patch of [{ enabled: 'false' }, { source: 'github' }, { version: '1234' }]) {
    expect(() =>
      validatePartnerSkillSettings({ ...settings, instructions: [{ ...local, ...patch }] }),
    ).toThrow();
  }
  expect(() => validatePartnerSkillSettings({ ...settings, extra: true })).toThrow();
});

it('preserves disabled skills and both scopes across restart and isolates the submitted roster', async () => {
  const directory = await createCanonicalTempDir('astrisle-partner-skills-');
  try {
    const store = new CharacterStore(directory);
    const skills: PartnerSkillSettings = {
      ...settings,
      instructions: [{ ...local, enabled: false, taskKinds: ['review'], source: 'import' }],
      discoveryTaskKinds: ['investigate'],
    };
    await store.update('mori', { skills });
    const profiles = await new CharacterStore(directory).profiles();
    const profile = profiles.find(({ id }) => id === 'mori')!;
    expect(profile.skills).toEqual(skills);
    const roster = agentsFromCharacters(profiles);
    profile.skills!.instructions[0].taskKinds!.push('implement');
    profile.skills!.discoveryTaskKinds!.push('review');
    expect(roster.find(({ id }) => id === 'mori')?.skills).toEqual(skills);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('hashes the UTF-8 name, description and body independently of activation and provenance', async () => {
  const input = JSON.stringify([local.name, '', local.content]);
  const hash = createHash('sha256').update(input).digest('hex');
  expect(skillVersionInput(local)).toEqual(input);
  expect(await skillVersion(local)).toEqual(hash);
  const disabled: PartnerSkillInstruction = {
    ...local,
    enabled: false,
    source: 'import',
    taskKinds: ['review'],
  };
  expect(await skillVersion(disabled)).toEqual(hash);
  for (const change of [{ name: '新名称' }, { description: '简介' }, { content: '新正文' }]) {
    expect(await skillVersion({ ...local, ...change })).not.toEqual(hash);
  }
});
