import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  PARTNER_SKILL_TASK_KINDS,
  LEARN_SEARCH,
  skillCenterInputSchema,
  skillVersionInput,
  enabledPartnerSkills,
  discoveryEnabled,
  isPartnerSkillRepository,
  type PartnerSkillInstruction,
  type SkillCenterInput,
  type SkillCenterView,
  type ProjectSnapshot,
  type Task,
  type SkillActivity,
  type GitHubSkillVersion,
  type TaskSkillView,
} from '../../contracts/src/index';
import { activeGitHubSkills, githubSkillAuthorization, githubSkillAcquire } from './github-skills';
import { createGitHubSkillTools } from './tools';
import { taskToolAccess } from './task-tool-access';
import { dependencyArtifacts } from './artifact-outputs';
import { directedReworkOutputs, previousTaskOutputs } from './artifact-rework';
import { hasTaintedUpstream, now, redactString, type RuntimeContext } from './runtime-helpers';

export function localSkillVersion(instruction: PartnerSkillInstruction) {
  return createHash('sha256').update(skillVersionInput(instruction)).digest('hex');
}

function label(value: string, secrets?: readonly string[]) {
  return redactString(value, secrets)
    .replace(/(?:[a-z]:[\\/]|\\\\|https?:\/\/)[^\r\n，。；]+/gi, '[已隐藏]')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .slice(0, 160);
}

/** Capture display metadata from the submitted roster. Never store tool payloads in the activity summary. */
export function skillTrace(s: ProjectSnapshot, task: Task, secrets?: readonly string[]) {
  return {
    at: now(),
    commissionTitle: label(s.commission.title, secrets),
    taskTitle: label(task.title, secrets),
    agentId: task.agentId,
    agentName: label(s.agents.find((a) => a.id === task.agentId)?.name ?? task.agentId, secrets),
  };
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const traceSchema = z.object({
  at: z.iso.datetime(),
  commissionTitle: z.string().max(160),
  taskTitle: z.string().max(160),
  agentId: z.string().min(1).max(128),
  agentName: z.string().max(160),
  local: z
    .array(z.object({ name: z.string().max(160), version: hash }))
    .max(6)
    .optional(),
});
const gitSha = z.string().regex(/^[a-f0-9]{40}$/i);
const gitMetadata = z.object({
  name: z.string().min(1).max(240),
  repository: z.string().refine(isPartnerSkillRepository),
  commit: gitSha,
  blob: gitSha,
  path: z
    .string()
    .max(1024)
    .refine(
      (p) =>
        /^(?:[^/]+\/)*SKILL\.md$/i.test(p) && !p.includes('\\') && !p.split('/').includes('..'),
    ),
  size: z
    .number()
    .int()
    .positive()
    .max(48 * 1024),
});

function githubVersion(
  value: unknown,
  secrets?: readonly string[],
): GitHubSkillVersion | undefined {
  const parsed = gitMetadata.safeParse(value);
  if (!parsed.success) return;
  const { name, repository, commit, blob, path, size } = parsed.data;
  return { name: label(name, secrets), repository, commit, blob, path, size };
}

function recentActivity(ctx: RuntimeContext, workspaceId: string) {
  const result: SkillActivity[] = [];
  const shown = new Set<string>();
  for (const row of ctx.store.recentSkillCalls(workspaceId)) {
    if (result.length >= 40) break;
    let stamp;
    try {
      stamp = traceSchema.parse(JSON.parse(String(row.trace)));
    } catch {
      continue;
    }
    const { local, ...info } = stamp;
    if (info.agentId === 'user') continue;
    const base = {
      ...info,
      id: String(row.id),
      commissionId: String(row.project_id),
      taskId: String(row.task_id),
    };
    if (row.kind === 'model') {
      if (row.state !== 'finished' || row.ok !== 1) continue;
      // A successful model call proves delivery of the text, not its adoption or evaluation.
      for (const { name, version } of local ?? []) {
        const key = JSON.stringify([base.commissionId, base.taskId, version]);
        if (shown.has(key)) continue;
        shown.add(key);
        result.push({
          ...base,
          id: base.id + '-' + version,
          kind: 'local',
          name,
          version,
          status: 'success',
        });
      }
      continue;
    }
    if (typeof row.name !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.name)) continue;
    const status: SkillActivity['status'] =
      row.state === 'running'
        ? 'running'
        : row.state !== 'finished'
          ? 'unknown'
          : row.code === 'interrupted' ||
              (row.kind === 'mcp_read' && row.code === 'ABORTED') ||
              row.status === 'cancelled' ||
              row.status === 'timeout'
            ? 'interrupted'
            : row.ok === 1 || row.status === 'answered'
              ? 'success'
              : 'failed';
    if (
      row.kind === 'github_skill' &&
      row.name === githubSkillAcquire &&
      status === 'success' &&
      row.github
    ) {
      const github = githubVersion(JSON.parse(String(row.github)), ctx.extraSecrets());
      if (github) {
        result.push({
          ...base,
          kind: 'github',
          name: github.name,
          github,
          version: github.commit,
          status,
        });
        continue;
      }
    }
    const item: SkillActivity = { ...base, kind: 'tool', name: row.name, status };
    if (row.kind === 'mcp_read' && row.name === LEARN_SEARCH) {
      const counts = learnCounts.safeParse({
        discovered: row.discovered,
        ...(status === 'success' && { resultCount: row.resultCount }),
      });
      if (counts.success) item.learnMcp = counts.data;
    }
    result.push(item);
  }
  return result.slice(0, 40);
}

const learnCounts = z.object({
  discovered: z.number().int().min(1).max(256),
  resultCount: z.number().int().min(0).max(8).optional(),
});

function hasPinnedUrls(snapshot: ProjectSnapshot, task: Task) {
  // Match the sources the executor can actually bind, including directed rework.
  try {
    const rework = directedReworkOutputs(snapshot, task);
    return [
      ...dependencyArtifacts(snapshot, task).filter(
        (a) => !rework.some((r) => r.relativePath === a.relativePath),
      ),
      ...rework,
      ...(task.artifactRework ? [] : previousTaskOutputs(snapshot, task)),
    ].some((a) => !!a.webSources?.length);
  } catch {
    return false;
  }
}

export async function readSkillCenter(
  ctx: RuntimeContext,
  raw: SkillCenterInput,
): Promise<SkillCenterView> {
  const input = skillCenterInputSchema.parse(raw);
  const { workspaceId, commissionId } = input;
  if (!ctx.store.workspaceExists(workspaceId)) throw new Error('找不到当前岛屿。');
  const load = () => {
    if (!commissionId) return;
    const s = ctx.store.findProject(commissionId);
    if (
      !s ||
      s.commission.id !== commissionId ||
      s.commission.workspaceId !== workspaceId ||
      s.workspace.id !== workspaceId
    )
      throw new Error('该委托不属于当前岛屿。');
    return s;
  };
  const tasks: TaskSkillView[] = [];
  if (load()) {
    const capabilities = await ctx.options.executor.capabilities();
    const executorTools = ctx.options.executor.definitions();
    const snapshot = load()!;
    const scope = snapshot.commission.scope;
    const secrets = ctx.extraSecrets();
    for (const task of snapshot.tasks) {
      if (
        task.commissionId !== commissionId ||
        task.agentId === 'user' ||
        ['cancelled', 'rework_required'].includes(task.status)
      )
        continue;
      const partner = snapshot.agents.find((a) => a.id === task.agentId);
      if (!partner) continue;
      const configured = partner.skills;
      const applicable = new Set(enabledPartnerSkills(configured, task.kind));
      const enabled = discoveryEnabled(configured, task.kind);
      const authorization = githubSkillAuthorization(partner, scope, task.kind);
      const active = activeGitHubSkills(ctx.store.taskGitHubSkillCalls(task.commissionId, task.id));
      const { tools } = taskToolAccess({
        task,
        scope,
        executorTools,
        skillTools: createGitHubSkillTools(authorization),
        externalSkillTainted: !!task.externalSkillTainted || hasTaintedUpstream(snapshot, task.id),
        activeGitHubSkill: active.length > 0,
        hasPinnedUrls: hasPinnedUrls(snapshot, task),
        capabilities,
        discoveryEnabled: enabled,
      });
      tasks.push({
        taskId: task.id,
        title: label(task.title, secrets),
        agentId: partner.id,
        agentName: label(partner.name, secrets),
        kind: task.kind,
        status: task.status,
        local: (configured?.instructions ?? []).map((instruction) => ({
          name: label(instruction.name, secrets),
          version: localSkillVersion(instruction),
          source: instruction.source ?? 'local',
          enabled: instruction.enabled !== false,
          taskKinds: [...(instruction.taskKinds ?? PARTNER_SKILL_TASK_KINDS)],
          applicable: applicable.has(instruction),
        })),
        github: active.flatMap((skill) => githubVersion(skill, secrets) ?? []),
        tools,
        discoveryConfigured: !!configured?.autoDiscover,
        discovery: authorization?.mode ?? (enabled ? 'blocked' : 'disabled'),
        repositories: [...(configured?.repositories ?? [])],
      });
    }
  }
  return { ...input, tasks, recent: recentActivity(ctx, workspaceId) };
}
