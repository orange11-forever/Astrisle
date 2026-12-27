import { randomUUID } from 'node:crypto';
import type { ReadProof } from '../../contracts/src/index';
import { canUseLearnMcp, LEARN_SEARCH } from '../../contracts/src/learn-mcp';
import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { invalidateLineage } from '../../domain/src/index';
import { hash, publishArtifact } from '../../artifacts/src/index';
import { integrateTaskWorkspace, previewTaskWorkspaceChanges } from '../../workspace/src/index';
import { assertPlainPath } from '../../executor/src/path-guard';
import type { Call } from './provider';
import {
  activeGitHubSkills,
  githubSkillAuthorization,
  githubSkillCallKind,
  githubSkillFindRepositories,
  githubSkillRepositoryAuthorized,
  githubSkillSearch,
  maxActiveGitHubSkillBytes,
  maxActiveGitHubSkills,
  maxGitHubSkillAcquisitions,
  maxGitHubSkillRepositorySearches,
  maxGitHubSkillSearches,
  searchedGitHubCandidate,
  validateGitHubSkillRepositoryTopics,
} from './github-skills';
import { artifactWebSources, canSearchWeb } from './web-research';
import { directedReworkOutputs, pathComparisonKey, previousTaskOutputs } from './artifact-rework';
import {
  existingPublication,
  otherTaskOutputs,
  selfReviewsOutput,
  taskOutputs,
} from './artifact-outputs';
import {
  artifactInspectionTools,
  computePinnedHashes,
  MAX_TOOL_RESULT_CHARS,
  now,
  OutcomeUnknownError,
  redactValue,
  renderedPublication,
  type RenderedOutput,
  type RuntimeContext,
} from './runtime-helpers';
import { executeReviewSubmission } from './runtime-review';
import { skillTrace } from './skill-center';

export { computePinnedHashes };

export async function executeGithubSkillTool(
  ctx: RuntimeContext,
  id: string,
  taskId: string,
  call: Call,
  signal: AbortSignal,
) {
  const snapshot = ctx.store.get(id);
  const task = snapshot.tasks.find((task) => task.id === taskId)!;
  const agent = snapshot.agents.find((agent) => agent.id === task.agentId);
  const authorization = githubSkillAuthorization(agent, snapshot.commission.scope, task.kind);
  if (!authorization) throw new Error('GitHub skill discovery is disabled for this task');

  const calls = ctx.store.taskGitHubSkillCalls(id, taskId);
  const findingRepositories = call.name === githubSkillFindRepositories;
  const searched = call.name === githubSkillSearch;
  if (findingRepositories && authorization.mode !== 'public')
    throw new Error('This task can only inspect configured GitHub skill repositories');
  const attempts = calls.filter((receipt) => receipt.request.name === call.name).length;
  const limit = findingRepositories
    ? maxGitHubSkillRepositorySearches
    : searched
      ? maxGitHubSkillSearches
      : maxGitHubSkillAcquisitions;
  if (attempts >= limit) throw new Error('GitHub skill task limit reached');

  const { repository, query, candidateId } = call.args;
  const topics = findingRepositories
    ? validateGitHubSkillRepositoryTopics(call.args.keywords)
    : undefined;
  const candidate =
    searched || findingRepositories ? undefined : searchedGitHubCandidate(calls, candidateId);
  if (
    searched &&
    (!githubSkillRepositoryAuthorized(authorization, repository, calls) ||
      typeof query !== 'string' ||
      !query.trim() ||
      query.length > 120)
  )
    throw new Error(
      'Search a configured or same-task discovered GitHub repository with a short nonempty query',
    );
  if (
    !searched &&
    !findingRepositories &&
    (!candidate || !githubSkillRepositoryAuthorized(authorization, candidate.repository, calls))
  )
    throw new Error('Select a candidate returned to this task from an approved repository');
  if (candidate) {
    const active = activeGitHubSkills(calls);
    if (
      active.some(
        (skill) =>
          skill.repository.toLowerCase() === candidate.repository.toLowerCase() &&
          skill.path === candidate.path,
      )
    )
      throw new Error('This GitHub skill path is already pinned for the task');
    if (active.length >= maxActiveGitHubSkills)
      throw new Error('GitHub skill activation limit reached');
    if (
      candidate.size + active.reduce((sum, skill) => sum + skill.size, 0) >
      maxActiveGitHubSkillBytes
    )
      throw new Error('GitHub skill total active content limit reached');
  }

  const runId = randomUUID();
  const client = ctx.githubSkillClient;
  ctx.store.startCall(runId, id, taskId, {
    kind: githubSkillCallKind,
    skillTrace: skillTrace(snapshot, task, ctx.extraSecrets()),
    name: call.name,
    args: searched ? { repository } : candidate ? { candidateId } : undefined,
    revision: snapshot.commission.revision,
  });
  try {
    if (topics) {
      const found = await client.findRepositories(topics, signal);
      signal.throwIfAborted();
      const outcome = {
        ok: true,
        ...found,
        ...(!found.repositories.length && {
          hint: 'No popular public skill repositories matched. Try a broader topic such as agent-skills.',
        }),
      };
      ctx.store.endCall(runId, outcome);
      return outcome;
    }
    if (!candidate) {
      const candidates = await client.search(repository as string, query as string, signal);
      signal.throwIfAborted();
      const outcome = {
        ok: true,
        candidates,
        ...(!candidates.length && {
          hint: 'No skill paths matched. Try a short English path keyword such as pptx.',
        }),
      };
      ctx.store.endCall(runId, outcome);
      return outcome;
    }
    const skill = await client.acquire(candidate, signal);
    signal.throwIfAborted();
    const evidenceId = randomUUID();
    const outcome = { ok: true, skill, evidenceId };
    const summary = `Activated GitHub skill ${skill.repository}/${skill.path} at ${skill.commit}`;
    ctx.change(
      id,
      'github_skill_activated',
      summary,
      (s) => {
        ctx.store.endCall(runId, outcome);
        const targetTask = s.tasks.find((t) => t.id === taskId);
        if (targetTask) targetTask.externalSkillTainted = true;
        s.evidence.push({
          id: evidenceId,
          kind: 'note',
          summary,
          detail: JSON.stringify({ runId, name: call.name, source: candidate }),
          status: 'passed',
          taskId,
          artifactVersionIds: [],
          createdAt: now(),
        });
      },
      { taskId },
    );
    return outcome;
  } catch (error) {
    ctx.store.endCall(runId, {
      ok: false,
      code: signal.aborted ? 'interrupted' : 'github_skill_error',
      output: ctx.safeError(error),
    });
    throw error;
  }
}

export async function executeExecutorTool(
  ctx: RuntimeContext,
  id: string,
  taskId: string,
  workPath: string,
  call: Call,
  signal: AbortSignal,
  pinnedWebReadUrls?: ReadonlySet<string>,
): Promise<unknown> {
  const s = ctx.store.get(id),
    task = s.tasks.find((t) => t.id === taskId)!,
    runId = randomUUID();
  const definition = ctx.options.executor.definitions().find((d) => d.name === call.name);
  if (task.kind === 'review' && definition?.effect === 'write')
    throw new Error(
      'Review workspaces are read-only; author changes require a separate rework task',
    );
  const source = call.args.path ?? call.args.source;
  const render = call.name === 'render_source';
  const destination = render
    ? call.args.output
    : ['workspace_write', 'workspace_patch'].includes(call.name)
      ? call.args.path
      : undefined;
  const outputPath =
    typeof destination === 'string'
      ? relative(workPath, resolve(workPath, destination)).replaceAll('\\', '/')
      : undefined;
  const reserved =
    outputPath &&
    otherTaskOutputs(s, task).some((p) => p.toLowerCase() === outputPath.toLowerCase());
  const inputs = s.artifacts.filter((a) => task.inputVersions.includes(a.versionId));
  const pinned =
    task.kind === 'review'
      ? inputs
      : (render || call.name === 'inspect_delivery') && typeof source === 'string'
        ? s.artifacts.filter(
            (a) =>
              a.validity === 'current' &&
              (a.taskId === taskId || task.inputVersions.includes(a.versionId)) &&
              resolve(workPath, source) === resolve(workPath, a.relativePath),
          )
        : [];
  const before = await computePinnedHashes(workPath, pinned);
  // A review can supersede this task during the asynchronous file checks.
  // Recheck at the last synchronous boundary before registering any tool effect.
  signal.throwIfAborted();
  const latest = ctx.store.get(id);
  const active = latest.tasks.find((candidate) => candidate.id === taskId);
  if (
    active?.status !== 'running' ||
    latest.commission.revision !== s.commission.revision ||
    task.inputVersions.some(
      (version) =>
        !active.inputVersions.includes(version) ||
        !latest.artifacts.some((a) => a.versionId === version && a.validity === 'current'),
    )
  )
    throw new Error('Task or pinned input changed before tool execution');
  const mcp = call.name === LEARN_SEARCH;
  const sanitized = redactValue(call.args, ctx.extraSecrets());
  // Keep even rejected query text out of the persisted MCP request.
  const persistedArgs = mcp ? {} : sanitized;
  ctx.store.startCall(runId, id, taskId, {
    kind: mcp ? 'mcp_read' : 'tool',
    skillTrace: skillTrace(s, task, ctx.extraSecrets()),
    name: call.name,
    args: persistedArgs,
    revision: s.commission.revision,
  });
  ctx.change(
    id,
    'tool_started',
    `Calling ${call.name}`,
    (s) => {
      s.tasks.find((t) => t.id === taskId)!.step = call.name;
    },
    { taskId },
  );
  let output;
  try {
    if (mcp && sanitized.query !== call.args.query) throw new Error('Use public search terms only');
    output = reserved
      ? {
          ok: false,
          code: 'OUTPUT_PATH_RESERVED',
          output:
            'Another task owns this output path. Leave it to that task. Publish just your assigned files, then complete_task.',
        }
      : render && pinned.length !== 1
        ? {
            ok: false,
            code: 'RENDER_SOURCE_NOT_PINNED',
            output:
              'Publish the source with submit_artifact or use a published source pinned from a dependency, then retry rendering',
          }
        : pinned.some((a) => before[a.versionId] !== a.sha256)
          ? {
              ok: false,
              code: render ? 'RENDER_SOURCE_CHANGED' : 'REVIEW_INPUT_CHANGED',
              output: render
                ? 'Use the published source bytes, or publish the edited source before rendering'
                : 'Pinned artifact bytes changed before tool execution',
            }
          : await ctx.options.executor.execute(call.name, call.args, {
              commissionId: id,
              taskId,
              runId,
              workPath,
              scope: {
                ...s.commission.scope,
                writeRoots: [workPath],
              },
              pinnedWebReadUrls,
              signal,
            });
  } catch (e) {
    output = {
      ok: false,
      code: mcp || definition?.effect === 'read' ? 'tool_error' : 'OUTCOME_UNKNOWN',
      output: ctx.safeError(e),
    };
  }
  const unknown =
    output.code === 'OUTCOME_UNKNOWN' || output.metadata?.stopStatus === 'outcome_unknown';
  const after = await computePinnedHashes(workPath, pinned);
  const matching = pinned.filter(
    (a) => before[a.versionId] === a.sha256 && after[a.versionId] === a.sha256,
  );
  if (!unknown && pinned.some((a) => !matching.some((m) => m.versionId === a.versionId)))
    output = {
      ...output,
      ok: false,
      code: render ? 'RENDER_SOURCE_CHANGED' : 'REVIEW_INPUT_CHANGED',
      output: 'Pinned artifact bytes changed during tool execution',
    };
  let renderedOutput: RenderedOutput | undefined;
  if (render && output.ok) {
    const target = call.args.output;
    const sha256 = output.metadata?.outputSha256;
    const renderedSource = matching[0];
    if (
      renderedSource &&
      renderedSource.sha256 === output.metadata?.sourceSha256 &&
      typeof target === 'string' &&
      typeof sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(sha256)
    ) {
      renderedOutput = {
        path: relative(workPath, resolve(workPath, target)).replaceAll('\\', '/'),
        sha256,
        sourceVersionId: renderedSource.versionId,
      };
    } else {
      output = {
        ...output,
        ok: false,
        code: 'RENDER_PROVENANCE_MISMATCH',
        output: 'Could not bind the generated file to the exact published source version',
      };
    }
  }
  const qualifying = artifactInspectionTools.has(call.name);
  const consumed =
    output.ok && qualifying && typeof source === 'string'
      ? matching.filter((a) => resolve(workPath, source) === resolve(workPath, a.relativePath))
      : [];
  const evidenceId = randomUUID();
  // Even a full executor read may exceed the smaller serialized model context.
  // Mark both copies of its receipt incomplete before either can be reused.
  if (
    call.name === 'workspace_read' &&
    output.ok &&
    output.metadata?.readProof &&
    JSON.stringify({ ...output, evidenceId, inputVersionIds: task.inputVersions }).length >
      MAX_TOOL_RESULT_CHARS
  ) {
    output.metadata.readProof = { ...(output.metadata.readProof as ReadProof), complete: false };
  }
  const persistedOutput = redactValue(output, ctx.extraSecrets());
  const readProof =
    call.name === 'workspace_read' && output.ok
      ? (persistedOutput.metadata?.readProof as ReadProof | undefined)
      : undefined;
  if (
    call.name === 'web_read' &&
    typeof output.metadata?.url === 'string' &&
    persistedOutput.metadata &&
    persistedOutput.metadata.url !== output.metadata.url
  ) {
    delete persistedOutput.metadata.url;
  }
  ctx.change(
    id,
    'tool_finished',
    `${call.name}: ${output.ok ? 'returned successfully' : 'failed'}`,
    (s) => {
      ctx.store.endCall(runId, {
        ...persistedOutput,
        evidenceId,
        inputVersionIds: task.inputVersions,
      });
      s.evidence.push({
        id: evidenceId,
        kind: 'tool',
        summary: `${call.name}: ${output.ok ? 'success' : 'failure'}`,
        ...(readProof && { readProof }),
        detail: JSON.stringify({
          runId,
          name: call.name,
          args: persistedArgs,
          result: persistedOutput,
          verifiedInputs: consumed.map((a) => ({ versionId: a.versionId, sha256: a.sha256 })),
          ...(call.name === 'web_read' && { inputVersionIds: task.inputVersions }),
          renderedOutput,
        }),
        status: unknown ? 'not_run' : output.ok ? 'passed' : 'failed',
        taskId,
        artifactVersionIds:
          task.kind === 'review' ? consumed.map((a) => a.versionId) : task.inputVersions,
        createdAt: now(),
      });
    },
    { taskId, operationId: evidenceId },
  );
  if (unknown) {
    ctx.requireReconciliation(id, taskId, runId, call.name);
  }
  signal.throwIfAborted();
  return {
    ...output,
    evidenceId,
    inputVersionIds: task.inputVersions,
  };
}

export async function executeRuntimeTool(
  ctx: RuntimeContext,
  id: string,
  taskId: string,
  workPath: string,
  call: Call,
): Promise<unknown> {
  const s = ctx.store.get(id),
    task = s.tasks.find((t) => t.id === taskId)!,
    a = call.args;
  if (call.name === 'ask_input') {
    const requestId = randomUUID();
    ctx.change(
      id,
      'input_requested',
      String(a.title),
      (s) => {
        s.requests.push({
          id: requestId,
          commissionId: id,
          taskId,
          kind: a.kind as 'input' | 'approval',
          title: String(a.title),
          detail: String(a.detail),
          status: 'open',
          createdAt: now(),
        });
        const t = s.tasks.find((t) => t.id === taskId)!;
        t.status = a.kind === 'approval' ? 'waiting_approval' : 'waiting_input';
        t.step = String(a.title);
      },
      {
        taskId,
      },
    );
    return {
      ok: true,
      requestId,
    };
  }
  if (call.name === 'submit_artifact') {
    if (task.kind === 'review') throw new Error('Review tasks cannot replace author artifacts');
    const path = String(a.path);
    const replacementPaths = task.artifactRework
      ? directedReworkOutputs(s, task)
      : previousTaskOutputs(s, task);
    const relativePath = relative(workPath, resolve(workPath, path)).replaceAll('\\', '/');
    const previousVersion = replacementPaths.filter((a) => a.relativePath === relativePath).at(-1);
    const relativePathKey = pathComparisonKey(relativePath);
    const priorPublication = s.artifacts
      .filter((a) => a.taskId === taskId && pathComparisonKey(a.relativePath) === relativePathKey)
      .at(-1);
    if (
      (task.artifactRework || (!task.rejectedVersionIds && replacementPaths.length)) &&
      !previousVersion
    )
      throw new Error('Only the previous artifact output paths may be published during rework');
    const renderEvidence = renderedPublication(s, taskId, workPath, relativePath);
    if (renderEvidence === null)
      throw new Error(
        'Render the deliverable successfully from the pinned source before publishing',
      );
    const renderedSource = renderEvidence
      ? s.artifacts.find(
          (a) => a.versionId === renderEvidence.sourceVersionId && a.validity === 'current',
        )
      : undefined;
    if (
      renderEvidence &&
      (!renderedSource ||
        (renderedSource.taskId !== taskId &&
          !task.inputVersions.includes(renderedSource.versionId)))
    )
      throw new Error('Generated file changed since it was rendered from the pinned source');
    const webSources = artifactWebSources(
      (a.sourceEvidenceIds as string[] | undefined) ?? [],
      taskId,
      s.evidence,
      s.commission.scope,
      renderedSource?.webSources,
    );
    const missingSourceMessage =
      'A research report requires at least one successful original-source web_read in sourceEvidenceIds';
    if (
      !webSources.length &&
      ((priorPublication ?? previousVersion)?.webSources?.length ||
        (task.kind === 'investigate' &&
          (canSearchWeb(s.commission.scope) || canUseLearnMcp(s.commission.scope))))
    )
      throw new Error(missingSourceMessage);
    if (task.replacesTaskId) await assertPlainPath(resolve(workPath, path));
    const artifact = await publishArtifact(ctx.options.dataRoot, workPath, path, {
      commissionId: id,
      taskId,
      name: task.artifactRework && previousVersion ? previousVersion.name : String(a.name),
      mediaType:
        task.artifactRework && previousVersion ? previousVersion.mediaType : String(a.mediaType),
      inputVersions: task.inputVersions,
    });
    if (previousVersion && artifact.relativePath !== previousVersion.relativePath)
      throw new Error('Published path differs from the requested replacement path');
    if (
      task.artifactRework &&
      previousVersion?.versionId === task.artifactRework.versionId &&
      artifact.sha256 === previousVersion.sha256
    )
      throw new Error('The requested replacement must change the previous artifact bytes');
    if (renderEvidence && renderedSource) {
      if (
        renderEvidence.path !== artifact.relativePath ||
        renderEvidence.sha256 !== artifact.sha256
      )
        throw new Error('Generated file changed since it was rendered from the pinned source');
      artifact.renderedFromVersionId = renderedSource.versionId;
      artifact.inputVersions = [...new Set([...artifact.inputVersions, renderedSource.versionId])];
    }
    if (webSources.length) artifact.webSources = webSources;
    const latest = ctx.store.get(id);
    const currentTask = latest.tasks.find((t) => t.id === taskId);
    if (currentTask?.status !== 'running' || latest.commission.revision !== s.commission.revision)
      throw new Error('Task changed before publication');
    const key = pathComparisonKey(artifact.relativePath);
    const existing = existingPublication(
      latest,
      currentTask,
      artifact,
      Boolean(previousVersion || task.artifactRework),
    );
    if (
      existing === 'conflict' ||
      (!existing &&
        otherTaskOutputs(latest, currentTask).some(
          (path) => path.toLowerCase() === artifact.relativePath.toLowerCase(),
        ))
    )
      return {
        ok: false,
        code: 'ARTIFACT_PATH_CONFLICT',
        output:
          'This path already belongs to another current deliverable. Do not overwrite it. Use a pinned original directly or publish your own work at a distinct path.',
      };
    if (existing) {
      if (
        existing.taskId !== taskId &&
        !currentTask.outputArtifactIds.includes(existing.id) &&
        !latest.artifacts.some((a) => a.taskId === taskId && a.validity === 'current')
      ) {
        ctx.change(
          id,
          'artifact_reused',
          `Reused ${existing.relativePath}`,
          (snapshot) => {
            snapshot.tasks.find((t) => t.id === taskId)!.outputArtifactIds.push(existing.id);
          },
          { taskId, artifactVersionId: existing.versionId },
        );
      }
      return {
        ok: true,
        reused: true,
        artifactId: existing.id,
        versionId: existing.versionId,
        output: 'Use the original immutable version. No new version was created.',
      };
    }
    ctx.change(
      id,
      'artifact_available',
      `Published ${artifact.name}`,
      (s) => {
        if (
          artifact.inputVersions.some(
            (version) =>
              !s.artifacts.some((a) => a.versionId === version && a.validity === 'current'),
          )
        )
          throw new Error('Task input versions changed before publication');
        if (
          s.artifacts.some(
            (a) =>
              a.validity === 'current' &&
              a.taskId !== taskId &&
              pathComparisonKey(a.relativePath) === key,
          )
        )
          throw new Error('The output path belongs to a different current artifact');
        const versions = s.artifacts.filter(
          (x) => x.taskId === taskId && pathComparisonKey(x.relativePath) === key,
        );
        const parent = versions.at(-1) ?? previousVersion;
        if (parent?.webSources?.length && !artifact.webSources?.length)
          throw new Error(missingSourceMessage);
        if (parent) artifact.previousVersionId = parent.versionId;
        invalidateLineage(
          s,
          versions.filter((x) => x.validity === 'current').map((x) => x.versionId),
        );
        s.artifacts.push(artifact);
        // A renderer's own outputs replace any provisional references to its inputs.
        const author = s.tasks.find((t) => t.id === taskId)!;
        author.outputArtifactIds = s.artifacts.filter((a) => a.taskId === taskId).map((a) => a.id);
      },
      {
        taskId,
        artifactVersionId: artifact.versionId,
      },
    );
    return {
      ok: true,
      artifactId: artifact.id,
      versionId: artifact.versionId,
    };
  }
  if (call.name === 'complete_task') {
    if (task.kind === 'review') throw new Error('Reviewer must submit_review');
    const published = taskOutputs(s, task);
    if (!published.length) throw new Error('Publish actual deliverables before completion');
    if (
      s.tasks.some(
        (t) =>
          t.kind === 'review' &&
          t.dependencies.includes(taskId) &&
          !['rework_required', 'cancelled'].includes(t.status) &&
          selfReviewsOutput(s, t, published),
      )
    )
      throw new Error('An author cannot review their own work through a handoff');
    for (const artifact of published) {
      if (hash(await readFile(resolve(workPath, artifact.relativePath))) !== artifact.sha256)
        throw new Error(
          'Task files changed after publication; publish the current bytes before integrating',
        );
    }
    const changes = await previewTaskWorkspaceChanges(s.workspace, workPath);
    if (task.artifactRework) {
      const previous = directedReworkOutputs(s, task);
      const target = previous.find((a) => a.versionId === task.artifactRework!.versionId)!;
      const source = published.find((a) => a.relativePath === target.relativePath);
      if (
        !source ||
        previous.some(
          (expected) =>
            expected.id !== target.id &&
            !published.some(
              (output) =>
                output.relativePath === expected.relativePath &&
                output.renderedFromVersionId === source.versionId,
            ),
        )
      )
        throw new Error(
          'Publish the selected file and regenerate every listed output from its new version',
        );
      if (changes.some((change) => !previous.some((a) => a.relativePath === change.path)))
        throw new Error('The replacement task may integrate only the listed artifact paths');
    }
    if (!task.artifactRework && (task.replacesTaskId || task.rejectedVersionIds?.length)) {
      const previous = previousTaskOutputs(s, task);
      if (
        previous.some((expected) => {
          const output = published.find((a) => a.relativePath === expected.relativePath);
          if (!output) return true;
          if (!expected.renderedFromVersionId) return false;
          const oldSource = s.artifacts.find((a) => a.versionId === expected.renderedFromVersionId);
          const source = s.artifacts.find(
            (a) => a.versionId === output.renderedFromVersionId && a.validity === 'current',
          );
          return !source || source.relativePath !== oldSource?.relativePath;
        })
      )
        throw new Error(
          'Republish every affected deliverable, regenerating native files from their current source',
        );
    }
    for (const change of changes) {
      if (change.action === 'delete')
        throw new Error(
          `Deletion requires reviewed deletion support and is currently blocked: ${change.path}`,
        );
      if (
        !s.artifacts.some(
          (a) =>
            a.taskId === taskId &&
            a.validity === 'current' &&
            a.relativePath === change.path &&
            a.sha256 === change.afterHash,
        )
      )
        throw new Error(`Publish every changed file before integration: ${change.path}`);
    }
    let integration;
    try {
      // Validation above is effect-free. Integration may write several managed files;
      // a thrown I/O error cannot establish which writes reached the filesystem.
      integration = await integrateTaskWorkspace(s.workspace, workPath, changes);
      if (integration.ok)
        ctx.change(
          id,
          'task_completed',
          String(a.summary),
          (s) => {
            const t = s.tasks.find((t) => t.id === taskId)!;
            if (t.status !== 'running') return;
            const versions = taskOutputs(s, t).map((a) => a.versionId);
            const reviewed =
              versions.length > 0 &&
              published.every((a) => a.taskId === taskId) &&
              versions.every((v) =>
                s.evidence.some(
                  (e) =>
                    e.kind === 'review' &&
                    e.status === 'passed' &&
                    e.artifactVersionIds.includes(v),
                ),
              );
            t.status =
              s.tasks.some((r) => r.kind === 'review' && r.dependencies.includes(taskId)) &&
              !reviewed
                ? 'awaiting_review'
                : 'passed';
            t.step = String(a.summary);
          },
          { taskId },
        );
    } catch (error) {
      throw new OutcomeUnknownError(`Managed integration may be partial: ${ctx.safeError(error)}`);
    }
    if (!integration.ok)
      throw new Error(`Integration conflicts: ${integration.conflicts.join(', ')}`);
    ctx.kick(id);
    return {
      ok: true,
    };
  }
  if (call.name === 'submit_review')
    return executeReviewSubmission(ctx, id, taskId, ctx.store.taskPath(taskId), a);
  throw new Error('Unregistered runtime tool');
}
