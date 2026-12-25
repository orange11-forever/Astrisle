import { z } from 'zod';
import type { Task, TaskKind } from './index';

export interface PartnerSkillInstruction {
  name: string;
  description?: string;
  content: string;
  enabled?: boolean;
  taskKinds?: TaskKind[];
  source?: 'manual' | 'import';
}

export interface PartnerSkillSettings {
  instructions: PartnerSkillInstruction[];
  autoDiscover: boolean;
  /** Earlier saved settings use the explicitly selected repositories. */
  discoveryScope?: 'selected' | 'public';
  discoveryTaskKinds?: TaskKind[];
  repositories: string[];
}

export const PARTNER_SKILL_TASK_KINDS = [
  'investigate',
  'implement',
  'review',
  'integrate',
] as const satisfies readonly TaskKind[];
export const PARTNER_SKILL_MAX_CONTENT_BYTES = 48 * 1024;
export const PARTNER_SKILL_MAX_TOTAL_CONTENT_BYTES = 72 * 1024;
export const PARTNER_SKILL_MAX_INSTRUCTIONS = 6;
export const PARTNER_SKILL_MAX_REPOSITORIES = 6;
export const PARTNER_SKILL_MAX_NAME_LENGTH = 64;
export const PARTNER_SKILL_MAX_DESCRIPTION_LENGTH = 240;
export const GITHUB_SKILL_MIN_STARS = 100;

export function isPartnerSkillRepository(value: unknown): value is string {
  if (typeof value !== 'string' || /\s/.test(value)) return false;
  const match = /^([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/([a-z\d_.-]{1,100})$/i.exec(value);
  return !!match && !match[1].includes('--') && match[2] !== '.' && match[2] !== '..';
}

const encoder = new TextEncoder();
const isSingleLineText = (text: string) => !/[\p{Cc}\p{Cf}]/u.test(text);
const taskKindsSchema = z
  .array(z.enum(PARTNER_SKILL_TASK_KINDS, '技能适用的任务类型无效。'))
  .min(1, '请至少选择一种任务类型。')
  .max(PARTNER_SKILL_TASK_KINDS.length, '技能适用的任务类型过多。')
  .refine((kinds) => new Set(kinds).size === kinds.length, '技能适用的任务类型不能重复。')
  .optional();
const instructionSchema = z.strictObject(
  {
    name: z
      .string()
      .trim()
      .min(1, '请输入技能名称。')
      .max(PARTNER_SKILL_MAX_NAME_LENGTH, '技能名称最多 64 个字符。')
      .refine(isSingleLineText, '技能名称须是单行文本。'),
    description: z
      .string()
      .trim()
      .max(PARTNER_SKILL_MAX_DESCRIPTION_LENGTH, '技能简介最多 240 个字符。')
      .refine(isSingleLineText, '技能简介须是单行文本。')
      .optional(),
    content: z
      .string()
      .refine(
        (text) =>
          text.length <= PARTNER_SKILL_MAX_CONTENT_BYTES &&
          encoder.encode(text).byteLength <= PARTNER_SKILL_MAX_CONTENT_BYTES &&
          !!text.trim() &&
          !/[^\P{Cc}\t\r\n]/u.test(text),
        '技能正文须为非空文本，且不能超过 48 KiB。',
      ),
    enabled: z.boolean('技能启用状态无效。').optional(),
    taskKinds: taskKindsSchema,
    source: z.enum(['manual', 'import'], '技能来源无效。').optional(),
  },
  '技能包含不支持的字段。',
);

export const partnerSkillSettingsSchema = z
  .strictObject({
    instructions: z
      .array(instructionSchema)
      .max(PARTNER_SKILL_MAX_INSTRUCTIONS, '每位伙伴最多可设置 6 个技能。'),
    autoDiscover: z.boolean(),
    discoveryScope: z.enum(['selected', 'public'], 'GitHub 技能查找范围无效。').optional(),
    discoveryTaskKinds: taskKindsSchema,
    repositories: z
      .array(z.string().refine(isPartnerSkillRepository, 'GitHub 仓库请填写 owner/repo。'))
      .max(PARTNER_SKILL_MAX_REPOSITORIES, '每位伙伴最多可配置 6 个 GitHub 仓库。'),
  })
  .refine(
    ({ instructions }) =>
      instructions.reduce((size, { content }) => {
        if (size > PARTNER_SKILL_MAX_TOTAL_CONTENT_BYTES) return size;
        return (
          size +
          (content.length > PARTNER_SKILL_MAX_CONTENT_BYTES
            ? content.length
            : encoder.encode(content).byteLength)
        );
      }, 0) <= PARTNER_SKILL_MAX_TOTAL_CONTENT_BYTES,
    '所有技能正文合计不能超过 72 KiB。',
  )
  .refine(
    ({ autoDiscover, discoveryScope, repositories }) =>
      !autoDiscover || discoveryScope === 'public' || repositories.length > 0,
    '指定仓库模式需要至少一个 GitHub 仓库。',
  )
  .refine(
    ({ repositories }) =>
      new Set(repositories.map((repository) => repository.toLowerCase())).size ===
      repositories.length,
    'GitHub 仓库不能重复。',
  );

export function validatePartnerSkillSettings(value: unknown): PartnerSkillSettings {
  const result = partnerSkillSettingsSchema.safeParse(value);
  if (!result.success) throw new TypeError(result.error.issues[0]?.message ?? '伙伴技能设置无效。');
  return result.data;
}

function appliesToTask(kinds: TaskKind[] | undefined, kind?: Task['kind']): boolean {
  return !kinds || !kind || kinds.includes(kind === 'office' ? 'implement' : kind);
}

export function enabledPartnerSkills(
  skills: PartnerSkillSettings | undefined,
  kind?: Task['kind'],
): PartnerSkillInstruction[] {
  return (skills?.instructions ?? []).filter(
    (instruction) => instruction.enabled !== false && appliesToTask(instruction.taskKinds, kind),
  );
}

export function discoveryEnabled(
  skills: PartnerSkillSettings | undefined,
  kind?: Task['kind'],
): boolean {
  return !!skills?.autoDiscover && appliesToTask(skills.discoveryTaskKinds, kind);
}

export function skillVersionInput({ name, description, content }: PartnerSkillInstruction): string {
  return JSON.stringify([name, description ?? '', content]);
}

export async function skillVersion(instruction: PartnerSkillInstruction): Promise<string> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(skillVersionInput(instruction)),
  );
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
