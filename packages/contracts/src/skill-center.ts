import { z } from 'zod';
import { identifier } from './submission';
import type { Task, TaskKind, ToolDefinition } from './index';

export const skillCenterInputSchema = z.strictObject({
  workspaceId: identifier,
  commissionId: identifier.optional(),
});
export type SkillCenterInput = z.infer<typeof skillCenterInputSchema>;

/** Public projections omit instructions, provider messages, tool inputs and outputs. */
export interface LocalSkillVersion {
  name: string;
  version: string;
  source: 'manual' | 'import' | 'local';
  enabled: boolean;
  taskKinds: TaskKind[];
  applicable: boolean;
}
export interface GitHubSkillVersion {
  name: string;
  repository: string;
  commit: string;
  path: string;
  blob: string;
  size: number;
}
export interface SkillToolAccess {
  name: string;
  label: string;
  effect: ToolDefinition['effect'];
  access: 'available' | 'conditional' | 'blocked';
  requirement: string;
  reason?: string;
}
export interface TaskSkillView {
  taskId: string;
  title: string;
  agentId: string;
  agentName: string;
  kind: Task['kind'];
  status: Task['status'];
  local: LocalSkillVersion[];
  github: GitHubSkillVersion[];
  tools: SkillToolAccess[];
  discoveryConfigured?: boolean;
  discovery: 'disabled' | 'blocked' | 'selected' | 'public';
  repositories: string[];
}
export interface SkillActivity {
  id: string;
  commissionId: string;
  commissionTitle: string;
  taskId: string;
  taskTitle: string;
  agentId: string;
  agentName: string;
  at: string;
  kind: 'local' | 'github' | 'tool';
  /** Counts from this call only. No remote instructions, queries or session headers. */
  learnMcp?: { discovered: number; resultCount?: number };
  name: string;
  status: 'success' | 'failed' | 'interrupted' | 'running' | 'unknown';
  version?: string;
  github?: GitHubSkillVersion;
}
export interface SkillCenterView {
  workspaceId: string;
  commissionId?: string;
  tasks: TaskSkillView[];
  recent: SkillActivity[];
}
