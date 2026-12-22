import type { Bootstrap, Commission, ProjectSnapshot } from '@astrisle/contracts';

export interface DockAction {
  summary: string;
  actionLabel: string;
  targetPanel: 'requests' | 'artifacts' | 'goal' | 'tasks';
}

export function deriveDockAction(snapshot?: ProjectSnapshot): DockAction | null {
  if (!snapshot) return null;

  const openRequests = snapshot.requests.filter((request) => request.status === 'open');
  if (openRequests.length > 0) {
    if (openRequests.some((request) => request.purpose === 'git_delivery')) {
      return {
        summary: '成果已验收，等待确认 Git 推送',
        actionLabel: '查看 Git 交付',
        targetPanel: 'artifacts',
      };
    }
    return {
      summary:
        openRequests.length === 1
          ? openRequests[0]!.purpose === 'plan_adjustment'
            ? '等待审批计划调整'
            : openRequests[0]!.title || '1 项问题或审批待处理'
          : `${openRequests.length} 项问题或审批待处理`,
      actionLabel: `去处理（${openRequests.length}）`,
      targetPanel: 'requests',
    };
  }

  if (snapshot.commission.status === 'awaiting_acceptance') {
    return {
      summary: '全部任务已通过独立复核',
      actionLabel: '去验收成果',
      targetPanel: 'artifacts',
    };
  }

  if (snapshot.commission.status === 'paused') {
    return {
      summary: snapshot.commission.summary.trim() || '委托已暂停',
      actionLabel: '查看原因',
      targetPanel: 'goal',
    };
  }

  if (snapshot.commission.status === 'active') {
    const runningTasks = snapshot.tasks.filter((task) => task.status === 'running');
    if (runningTasks.length > 0) {
      const firstTitle = runningTasks[0]!.title.trim();
      return {
        summary:
          runningTasks.length === 1
            ? firstTitle
              ? `正在进行：${firstTitle}`
              : '1 项任务正在进行'
            : `${runningTasks.length} 项任务正在进行`,
        actionLabel: '查看进度',
        targetPanel: 'tasks',
      };
    }
  }

  return null;
}

export function commissionSummaryChanged(existing: Commission, incoming: Commission): boolean {
  return (
    existing.updatedAt !== incoming.updatedAt ||
    existing.status !== incoming.status ||
    existing.title !== incoming.title ||
    existing.revision !== incoming.revision ||
    existing.planRevision !== incoming.planRevision ||
    existing.stepsUsed !== incoming.stepsUsed ||
    existing.summary !== incoming.summary ||
    existing.budgetRevision !== incoming.budgetRevision
  );
}

export function syncBootstrapCommission(
  previous: Bootstrap | undefined,
  incoming: Commission,
  running?: ReadonlySet<string>,
): Bootstrap | undefined {
  if (!previous) return previous;
  const index = previous.commissions.findIndex((entry) => entry.id === incoming.id);
  if (index === -1) return previous;
  const existing = previous.commissions[index]!;
  let next = previous;
  if (commissionSummaryChanged(existing, incoming)) {
    const commissions = previous.commissions.slice();
    commissions[index] = incoming;
    next = { ...previous, commissions };
  }
  // Only the writable commission can occupy partners on this island.
  if (
    !running ||
    (['accepted', 'cancelled', 'failed'].includes(existing.status) &&
      existing.status === incoming.status)
  )
    return next;
  const before = previous.runningPartners ?? [];
  const local = before.filter((p) => p.workspaceId === incoming.workspaceId);
  if (local.length === running.size && local.every((p) => running.has(p.agentId))) return next;
  return {
    ...next,
    runningPartners: [
      ...before.filter((p) => p.workspaceId !== incoming.workspaceId && !running.has(p.agentId)),
      ...Array.from(running, (agentId) => ({ agentId, workspaceId: incoming.workspaceId })),
    ],
  };
}
