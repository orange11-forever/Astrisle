import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type {
  Artifact,
  CommandResult,
  ProjectSnapshot,
  RuntimeOptions,
  Scope,
  Task,
  TokenUsage,
  ToolDefinition,
} from '../../contracts/src/index';
import type { RuntimeStore } from '../../persistence/src/index';
import { agents } from '../../domain/src/index';
import { hash } from '../../artifacts/src/index';
import { assertPlainPath } from '../../executor/src/path-guard';
import { redact } from '../../executor/src/process';
import type { Message } from './provider';
import { githubSkillCallKind, type GitHubSkillClient } from './github-skills';
import { canSearchWeb } from './web-research';

export { agents };

export const now = () => new Date().toISOString();
export const webSourcesUnverified = 'web_sources_unverified';
export const interruptedTitle = 'Inspect interrupted task';
export const safelyInterruptibleCalls = new Set([
  'model',
  'plan',
  'peer_tool',
  'peer_model',
  githubSkillCallKind,
]);
export const MAX_TOOL_RESULT_CHARS = 32_768;
export const MAX_CONTEXT_CHARS = 120_000;
export const COMPACT_TOOL_HEAD_CHARS = 600;
export const TOOL_OUTPUT_TRUNCATED_MARKER = '\n[tool output truncated for model context]\n';
export const PRESERVED_TOOL_KEYS = [
  'consultationId',
  'ok',
  'code',
  'evidenceId',
  'artifactId',
  'versionId',
  'sha256',
  'requestId',
  'verdict',
] as const;
export const PRESERVED_TOOL_ARRAY_KEYS = ['expectedVersionIds', 'inputVersionIds'] as const;
export const artifactInspectionTools = new Set([
  'workspace_read',
  'inspect_delivery',
  // Saved evidence can refer to tools that are no longer offered for new calls.
  'office_inspect',
  'office_verify',
]);

export class OutcomeUnknownError extends Error {}

export type RenderedOutput = { path: string; sha256: string; sourceVersionId: string };

export interface RunningEntry {
  commissionId: string;
  taskId?: string;
  controller: AbortController;
  promise: Promise<void>;
}

export interface RuntimeContext {
  readonly store: RuntimeStore;
  readonly options: RuntimeOptions;
  readonly running: ReadonlyMap<string, RunningEntry>;
  readonly planning: Set<string>;
  readonly githubSkillClient: GitHubSkillClient;
  event(s: ProjectSnapshot, type: string, message: string, task?: Task, version?: string): void;
  change(
    id: string,
    type: string,
    message: string,
    mutate?: (s: ProjectSnapshot) => void,
    metadata?: {
      taskId: string;
      artifactVersionId?: string;
      operationId?: string;
    },
  ): ProjectSnapshot;
  emit(s: ProjectSnapshot): void;
  kick(id: string): void;
  safeError(e: unknown, apiKey?: string): string;
  extraSecrets(apiKey?: string): readonly string[] | undefined;
  rememberCredentials(settings: { apiKey?: string } | null | undefined): void;
  reserveStep(id: string, callId: string, taskId?: string): boolean;
  recordTokenUsage(id: string, usage: TokenUsage | undefined): void;
  syncClock(s: ProjectSnapshot): void;
  settleTime(s: ProjectSnapshot): void;
  requireReconciliation(id: string, taskId: string, runId: string, name: string): never;
}

export function redactString(text: string, extraSecrets?: readonly string[]): string {
  let cleaned = redact(text, extraSecrets);
  if (extraSecrets) {
    for (const secret of extraSecrets) {
      if (secret.length >= 8) cleaned = cleaned.replaceAll(secret, '[REDACTED]');
    }
  }
  return cleaned;
}

export function redactValue<T>(value: T, extraSecrets?: readonly string[], depth = 0): T {
  if (depth > 12 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value, extraSecrets) as T;
  if (Array.isArray(value))
    return value.map((item) => redactValue(item, extraSecrets, depth + 1)) as T;
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>))
      out[key] = redactValue(item, extraSecrets, depth + 1);
    return out as T;
  }
  return value;
}

export function extractPreservedToolFields(value: unknown): Record<string, unknown> {
  const preserved: Record<string, unknown> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return preserved;
  const record = value as Record<string, unknown>;
  for (const key of PRESERVED_TOOL_KEYS) {
    const item = record[key];
    if (typeof item === 'boolean' || (typeof item === 'string' && item.length <= 256)) {
      preserved[key] = item;
    }
  }
  for (const key of PRESERVED_TOOL_ARRAY_KEYS) {
    const item = record[key];
    if (Array.isArray(item)) preserved[key] = item.slice(0, 64);
  }
  return preserved;
}

export function serializeToolResultForModel(
  output: unknown,
  maxChars = MAX_TOOL_RESULT_CHARS,
): string {
  const serialized = JSON.stringify(output);
  if (serialized.length <= maxChars) return serialized;
  const preserved = extractPreservedToolFields(output);
  const rawText =
    output &&
    typeof output === 'object' &&
    !Array.isArray(output) &&
    typeof (output as Record<string, unknown>).output === 'string'
      ? ((output as Record<string, unknown>).output as string)
      : serialized;
  const overhead = JSON.stringify({
    ...preserved,
    truncated: true,
    output: TOOL_OUTPUT_TRUNCATED_MARKER,
  }).length;
  let budget = Math.max(256, maxChars - overhead - 128);
  while (budget >= 64) {
    const headLen = Math.floor(budget * 0.6);
    const tailLen = Math.max(0, budget - headLen);
    const head = rawText.slice(0, headLen);
    const tail = tailLen > 0 ? rawText.slice(-tailLen) : '';
    const candidate = JSON.stringify({
      ...preserved,
      truncated: true,
      output: `${head}${TOOL_OUTPUT_TRUNCATED_MARKER}${tail}`,
    });
    if (candidate.length <= maxChars) return candidate;
    budget = Math.floor(budget * 0.75);
  }
  return JSON.stringify({ ...preserved, truncated: true });
}

export function messagesCharLength(messages: readonly Message[]): number {
  let total = 0;
  for (const m of messages) {
    total += m.content.length;
    if (m.calls?.length) total += JSON.stringify(m.calls).length;
  }
  return total;
}

export function compactMessagesForContext(
  messages: Message[],
  maxTotalChars = MAX_CONTEXT_CHARS,
  headChars = COMPACT_TOOL_HEAD_CHARS,
): void {
  if (messagesCharLength(messages) <= maxTotalChars) return;
  const cutoff = Math.max(0, messages.length - 6);
  for (let i = 0; i < cutoff; i++) {
    const m = messages[i];
    if (m.role !== 'tool') continue;
    if (m.content.length <= headChars + 256) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(m.content);
    } catch {
      parsed = undefined;
    }
    const preserved = extractPreservedToolFields(parsed);
    const sourceText =
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).output === 'string'
        ? ((parsed as Record<string, unknown>).output as string)
        : m.content;
    m.content = JSON.stringify({
      ...preserved,
      compacted: true,
      summary: sourceText.slice(0, headChars),
    });
    if (messagesCharLength(messages) <= maxTotalChars) break;
  }
}

export function hasTaintedUpstream(snapshot: ProjectSnapshot, taskId: string): boolean {
  const byId = new Map(snapshot.tasks.map((t) => [t.id, t]));
  const start = byId.get(taskId);
  if (!start) return false;
  const visited = new Set<string>([taskId]);
  const queue = [...start.dependencies, ...(start.replacesTaskId ? [start.replacesTaskId] : [])];
  while (queue.length) {
    const currentId = queue.shift()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);
    const current = byId.get(currentId);
    if (!current) continue;
    if (current.externalSkillTainted) return true;
    for (const dep of current.dependencies) queue.push(dep);
    if (current.replacesTaskId) queue.push(current.replacesTaskId);
  }
  return false;
}

export function executionEnvironment(scope: Scope, gitDeliveryRequested = false) {
  return {
    platform: process.platform,
    nodeExecutable: process.versions.electron ? undefined : process.execPath,
    allowProcess: scope.allowProcess,
    allowNetwork: scope.allowNetwork,
    ...(gitDeliveryRequested && {
      gitDelivery:
        'The desktop will offer to push the independently reviewed files after the user accepts them and confirms the destination. Assign only production and review of the requested files; do not run git push or open a PR as a task.',
    }),
    note: 'Use only confirmed absolute executable paths. Do not guess paths from another OS. process_run accepts input as UTF-8 stdin. Tool permissions still apply.',
  };
}

export function grantedTool(tool: ToolDefinition, scope: Scope) {
  return (
    (tool.effect !== 'process' || scope.allowProcess) &&
    (tool.effect !== 'network' || scope.allowNetwork) &&
    (tool.name !== 'web_search' || canSearchWeb(scope))
  );
}

export function artifactWithoutWebSources({ webSources: _webSources, ...artifact }: Artifact) {
  return artifact;
}

export function reviewContextArtifacts(
  artifacts: readonly Artifact[],
  inputs: readonly Artifact[],
): ReturnType<typeof artifactWithoutWebSources>[] {
  const allowed = new Set<string>();
  for (const input of inputs) {
    let cursor: Artifact | undefined = input;
    while (cursor && !allowed.has(cursor.versionId)) {
      allowed.add(cursor.versionId);
      cursor = cursor.previousVersionId
        ? artifacts.find((a) => a.versionId === cursor!.previousVersionId)
        : undefined;
    }
  }
  return artifacts.filter((a) => allowed.has(a.versionId)).map(artifactWithoutWebSources);
}

export const result = (ok: boolean, message: string, code?: string): CommandResult => ({
  ok,
  message,
  ...(code
    ? {
        code,
      }
    : {}),
});

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export function renderedPublication(
  snapshot: ProjectSnapshot,
  taskId: string,
  workPath: string,
  outputPath: string,
): RenderedOutput | null | undefined {
  let attempted = false;
  for (const evidence of snapshot.evidence.slice().reverse()) {
    if (evidence.taskId !== taskId || evidence.kind !== 'tool') continue;
    try {
      const detail = JSON.parse(evidence.detail);
      if (
        detail?.name !== 'render_source' ||
        typeof detail.args?.output !== 'string' ||
        relative(workPath, resolve(workPath, detail.args.output)).replaceAll('\\', '/') !==
          outputPath
      )
        continue;
      attempted = true;
      if (evidence.status === 'passed' && detail.renderedOutput?.path === outputPath)
        return detail.renderedOutput;
    } catch {
      // Older tool evidence may contain only free text.
    }
  }
  return attempted ? null : undefined;
}

export function pendingTaskRequest(snapshot: ProjectSnapshot, taskId: string) {
  const requests = snapshot.requests.filter((r) => r.taskId === taskId && r.status === 'open');
  return requests.find((r) => r.kind === 'approval') ?? requests[0];
}

export function waitForTaskRequests(snapshot: ProjectSnapshot, task: Task): boolean {
  const request = pendingTaskRequest(snapshot, task.id);
  if (!request) return false;
  task.status = request.kind === 'approval' ? 'waiting_approval' : 'waiting_input';
  task.step = request.title;
  return true;
}

export async function computePinnedHashes(
  workPath: string,
  artifacts: Artifact[],
): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const artifact of artifacts) {
    try {
      const path = resolve(workPath, artifact.relativePath);
      await assertPlainPath(path);
      const actual = await realpath(path),
        base = await realpath(workPath),
        rel = relative(base, actual);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      hashes[artifact.versionId] = hash(await readFile(actual));
    } catch {
      /* Missing or replaced inputs never qualify as verified. */
    }
  }
  return hashes;
}
