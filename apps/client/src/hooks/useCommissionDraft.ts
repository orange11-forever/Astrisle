import { useState } from 'react';
import { submitSchema } from '@astrisle/contracts';
import type { CommandResult, HostAPI, ProjectNoteRef, SubmitInput } from '@astrisle/contracts';

export interface CommissionDraftFields {
  goal: string;
  leadAgentId?: string;
  criteria: string;
  projectNotes: ProjectNoteRef[];
  allowProcess: boolean;
  allowNetwork: boolean;
  microsoftLearnMcp: boolean;
  hosts: string;
  searchEndpoint: string;
  githubSkills: boolean;
  gitDelivery: boolean;
  review: boolean;
  steps: string;
  minutes: string;
}

export interface CommissionDraft {
  fields: CommissionDraftFields;
  status: 'idle' | 'sending' | 'unknown' | 'rejected';
  error?: string;
  request?: SubmitInput;
}

interface DraftSession {
  workspaceId?: string;
  draft?: CommissionDraft;
}

function freshFields(leadAgentId?: string, goal = ''): CommissionDraftFields {
  return {
    goal,
    leadAgentId,
    criteria: '',
    projectNotes: [],
    allowProcess: false,
    allowNetwork: false,
    microsoftLearnMcp: false,
    hosts: '',
    searchEndpoint: '',
    githubSkills: false,
    gitDelivery: false,
    review: true,
    steps: '40',
    minutes: '20',
  };
}

const locked = (draft: CommissionDraft) => draft.status === 'sending' || draft.status === 'unknown';

function payloadKey(payload: Partial<SubmitInput>) {
  return JSON.stringify(payload, (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
}

export function createCommissionDrafts(publish: (session: DraftSession) => void = () => {}) {
  const drafts = new Map<string, CommissionDraft>();
  let workspaceId: string | undefined;
  const getSnapshot = (): DraftSession => ({
    workspaceId,
    draft: workspaceId === undefined ? undefined : drafts.get(workspaceId),
  });
  const save = (id: string, draft: CommissionDraft) => {
    drafts.set(id, draft);
    publish(getSnapshot());
  };
  const sendRequest = async (
    request: SubmitInput,
    draft: CommissionDraft,
    send: HostAPI['submit'],
  ): Promise<CommandResult | undefined> => {
    save(request.workspaceId, { ...draft, request, status: 'sending', error: undefined });
    try {
      const result = await send(structuredClone(request));
      if (result.ok && result.commissionId) {
        drafts.delete(request.workspaceId);
        if (workspaceId === request.workspaceId) workspaceId = undefined;
        publish(getSnapshot());
        return result;
      }
      // A closing runtime may have returned before consulting its receipt store.
      if (result.ok || (draft.status === 'unknown' && result.code === 'closing'))
        throw new Error('Receipt unavailable');
      save(request.workspaceId, { ...draft, request, status: 'rejected', error: result.message });
      return result;
    } catch {
      save(request.workspaceId, {
        ...draft,
        request,
        status: 'unknown',
        error: '未收到明确的提交回执。请重试原请求，确认是否已创建委托。',
      });
      return undefined;
    }
  };

  return {
    getSnapshot,
    openDraft(id: string, leadAgentId?: string, goal?: string) {
      workspaceId = id;
      const previous = drafts.get(id);
      if (
        previous &&
        (locked(previous) ||
          (goal === undefined &&
            (leadAgentId === undefined || leadAgentId === previous.fields.leadAgentId)))
      ) {
        publish(getSnapshot());
        return;
      }
      const fields =
        goal !== undefined || !previous
          ? freshFields(leadAgentId, goal)
          : { ...previous.fields, leadAgentId };
      save(id, { ...previous, fields, status: 'idle', error: undefined });
    },
    closeDraft() {
      workspaceId = undefined;
      publish(getSnapshot());
    },
    updateDraft(patch: Partial<CommissionDraftFields>) {
      const { draft } = getSnapshot();
      if (workspaceId === undefined || !draft || locked(draft)) return;
      save(workspaceId, {
        ...draft,
        fields: { ...draft.fields, ...patch },
        status: 'idle',
        error: undefined,
      });
    },
    async submit(payload: Omit<SubmitInput, 'requestId'>, send: HostAPI['submit']) {
      const { draft } = getSnapshot();
      if (payload.workspaceId !== workspaceId || !draft || locked(draft)) return undefined;
      const { requestId, ...previousPayload } = draft.request ?? {};
      const samePayload = requestId && payloadKey(previousPayload) === payloadKey(payload);
      const request: SubmitInput = {
        ...structuredClone(payload),
        requestId: samePayload ? requestId : crypto.randomUUID(),
      };
      // The desktop enforces this same schema. A local validation error cannot be a lost receipt.
      if (!submitSchema.safeParse(request).success) {
        const message = '委托内容不符合提交要求，请检查负责人、目标、验收条件、工作范围和预算。';
        save(payload.workspaceId, { ...draft, status: 'rejected', error: message });
        return { ok: false, code: 'invalid_input', message };
      }
      return sendRequest(request, draft, send);
    },
    async retry(send: HostAPI['submit']) {
      const { draft } = getSnapshot();
      if (draft?.status !== 'unknown' || !draft.request) return undefined;
      return sendRequest(draft.request, draft, send);
    },
  };
}

export function useCommissionDraft() {
  const [session, setSession] = useState<DraftSession>({});
  const [controller] = useState(() => createCommissionDrafts(setSession));
  return { ...controller, ...session };
}
