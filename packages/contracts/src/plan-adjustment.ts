/** Local replanning preserves the task, its promised files, kind and criterion coverage. */
export interface PlanTaskState {
  agentId: string;
  title: string;
  description: string;
  dependencies: { taskId: string; when: 'artifact_available' | 'task_passed' }[];
}

export interface PlanTaskEdit extends Partial<PlanTaskState> {
  taskId: string;
}
export interface PlanTaskChange {
  taskId: string;
  before: PlanTaskState;
  after: PlanTaskState;
}

export interface PlanAdjustment {
  id: string;
  commissionId: string;
  /** Requirements revision and independent plan revision at the time of the request. */
  revision: number;
  planRevision: number;
  taskId: string;
  requesterId: string;
  proposer: { kind: 'lead'; agentId: string } | { kind: 'planner' };
  reason: string;
  rationale: string;
  evidenceIds: string[];
  consultationIds: string[];
  changes: PlanTaskChange[];
  status: 'proposed' | 'applied' | 'rejected' | 'expired';
  createdAt: string;
  decidedAt?: string;
  decision?: string;
  requestId?: string;
  /** Only a proposal bound to its original plan and verified evidence is applicable. */
  graphHash?: string;
  evidenceHash?: string;
}
