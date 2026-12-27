import { randomUUID } from 'node:crypto';
import { validatePlan } from '../../domain/src/index';
import { complete, validateArguments, type Message } from './provider';
import { createPlanTool } from './tools';
import { githubSkillAuthorization, plannerPartner } from './github-skills';
import { canSearchWeb } from './web-research';
import { canUseLearnMcp } from '../../contracts/src/learn-mcp';
import { executionEnvironment, grantedTool, now, type RuntimeContext } from './runtime-helpers';

export async function runCommissionPlanner(
  ctx: RuntimeContext,
  id: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    const settings = await ctx.options.getCredentials();
    ctx.rememberCredentials(settings);
    if (!settings) {
      ctx.change(
        id,
        'provider_required',
        'Provider credentials are required to plan real work',
        (s) => {
          s.commission.status = 'paused';
          s.commission.summary = 'Configure a model provider and resume';
        },
      );
      return;
    }
    const s = ctx.store.get(id);
    const planTool = createPlanTool(s.agents);
    const messages: Message[] = [
      {
        role: 'system',
        content:
          'You plan real project work, never a fixed demonstration. You must call propose_plan, not write a prose plan. Produce a DAG of 2+ tasks using the commission agents. Match any partners and roles named in the goal to their entries in agents and assign each task by its stable agentId. Task kind must be investigate, implement, review, or integrate; author is a role, not a task kind. Every author, including investigate, must publish actual files and have a different reviewer DIRECTLY depending on that author and covering its criteria. Transitive dependency alone does not review preparatory outputs. Review tasks are read-only and finish with submit_review; never assign them report-file creation. Reviewers depend on their authors via artifact_available, while all dependencies on a review use task_passed. A downstream author waiting for a review must also directly depend on the original authors whose files it consumes. A consumer can start via artifact_available directly from an author, or wait for an earlier review; do not create a review-wait deadlock. Assign each output path to one author task for the commission, including across sequential tasks. When a reviewer requests changes, the runtime automatically schedules the original author to revise the rejected files and repeats the review. Do not plan an additional task to publish those same paths after review. Use only registered capabilities. Write reviewable Markdown, CSV or TSV sources for document and data work when appropriate. For a requested native document, publish the source first, then render the published source with render_source and publish the native output. This can be one author task, or a downstream renderer task that consumes the exact pinned published source and publishes only its generated outputs without republishing the input. Review both files. If only the source is requested, publish the source. Keep the graph as small as the goal permits and specify each task scope clearly.' +
          ' Set outputPaths for every task. List each known file exactly once under the task responsible for publishing it. If a separate renderer is requested, give the source writer only the editable sources and assign the native files exclusively to the dependent renderer. Reviews have an empty list.' +
          (s.commission.leadAgentId
            ? ' The structured leadAgentId takes precedence over conflicting names or roles in the goal and its revisions. Assign that exact partner at least one non-review task to create and publish their own file for an acceptance criterion. Forwarding another author’s file does not count. Assign a different partner to review it directly.'
            : '') +
          (canUseLearnMcp(s.commission.scope)
            ? ' For Microsoft Learn research, assign an investigate task. Use microsoft_docs_search for public leads, web_read for original pages, and a separate reviewer to verify the citations. Keep this task and upstream tasks free of GitHub skills.'
            : '') +
          (canSearchWeb(s.commission.scope)
            ? ' For a goal that requests online research, assign the sourced report to an investigate task. Its author uses web_search to find leads and web_read on original pages, publishes the findings with source receipts, and has an independent reviewer compare the report with those original pages. Use other task kinds for work that does not require online research.'
            : '') +
          ' The partner skill catalog contains descriptive labels. Partners with public GitHub skill discovery may look for popular active public repositories. Selected discovery uses only configured repositories. When a task needs both an external GitHub skill and an authorized process, assign the skill-guided source work and trusted process execution to separate tasks.',
      },
      {
        role: 'user',
        content: JSON.stringify({
          goal: s.commission.goal,
          leadAgentId: s.commission.leadAgentId,
          agents: s.agents.map((agent) => ({
            ...plannerPartner(agent),
            githubSkillDiscovery: githubSkillAuthorization(agent, s.commission.scope)?.mode,
            ...(githubSkillAuthorization(agent, s.commission.scope) &&
              agent.skills?.discoveryTaskKinds && {
                githubSkillTaskKinds: agent.skills.discoveryTaskKinds,
              }),
          })),
          criteria: s.commission.criteria,
          tools: ctx.options.executor
            .definitions()
            .filter((d) => grantedTool(d, s.commission.scope)),
          environment: executionEnvironment(s.commission.scope, s.commission.gitDeliveryRequested),
          capabilities: await ctx.options.executor.capabilities(),
          workspace: s.workspace,
          budget: s.commission.budget,
        }),
      },
    ];
    let plan: ReturnType<typeof validatePlan> | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      signal.throwIfAborted();
      const runId = randomUUID();
      if (!ctx.reserveStep(id, runId)) return;
      let response;
      try {
        response = await complete(
          settings,
          messages,
          [planTool],
          signal,
          ctx.projectNotes.workOptions(s, settings.apiKey),
        );
        ctx.recordTokenUsage(id, response.usage);
      } catch (error) {
        ctx.store.endCall(runId, { ok: false, error: ctx.safeError(error, settings.apiKey) });
        throw error;
      }
      try {
        signal.throwIfAborted();
        const proposal = response.calls.find((call) => call.name === 'propose_plan');
        if (!proposal) throw new Error('Provider did not return a structured plan');
        validateArguments(proposal.args, planTool.parameters);
        plan = validatePlan(
          proposal.args.tasks,
          s.commission.criteria,
          s.agents,
          s.commission.leadAgentId,
        );
        ctx.store.endCall(runId, { ok: true });
        break;
      } catch (error) {
        const detail = ctx.safeError(error);
        ctx.store.endCall(runId, { ok: false, error: detail });
        if (signal.aborted || attempt === 2) throw error;
        ctx.change(id, 'plan_rejected', `Plan needs correction: ${detail}`, () => {});
        messages.push({
          role: 'assistant',
          content: response.text,
          calls: response.calls,
          native: response.native,
        });
        for (const call of response.calls)
          messages.push({
            role: 'tool',
            callId: call.id,
            name: call.name,
            content: JSON.stringify({ ok: false, error: detail }),
          });
        messages.push({
          role: 'user',
          content: `The plan was rejected: ${detail}. Correct it and call propose_plan with supported task kinds, known criterion IDs, and separate authors/reviewers. Do not execute project tools or reply with a prose plan.`,
        });
      }
    }
    if (!plan) throw new Error('Provider did not return a valid plan');
    const ids = new Map(plan.map((p) => [p.key, randomUUID()]));
    ctx.change(id, 'plan_created', 'Model generated a validated task graph', (s) => {
      const time = now();
      s.tasks.push(
        ...plan.map((p) => ({
          id: ids.get(p.key)!,
          commissionId: id,
          agentId: p.agentId,
          title: p.title,
          description: p.description,
          kind: p.kind,
          ...(p.outputPaths?.length && { outputPaths: p.outputPaths }),
          status: 'queued' as const,
          dependencies: p.dependencies.map((k) => ids.get(k)!),
          dependencyKinds: Object.fromEntries(
            Object.entries(p.dependencyKinds ?? {}).map(([k, v]) => [ids.get(k)!, v]),
          ),
          criterionIds: p.criterionIds,
          inputVersions: [],
          outputArtifactIds: [],
          step: 'Queued',
          attempts: 0,
          createdAt: time,
          updatedAt: time,
        })),
      );
      s.commission.summary = 'Plan ready';
      if (s.commission.planningMode === 'review_first') {
        s.commission.status = 'paused';
        s.requests.push({
          id: randomUUID(),
          commissionId: id,
          kind: 'approval',
          title: 'Review proposed plan',
          detail: 'Review the generated task graph before execution.',
          status: 'open',
          createdAt: time,
        });
      }
    });
  } finally {
    ctx.planning.delete(id);
  }
}
