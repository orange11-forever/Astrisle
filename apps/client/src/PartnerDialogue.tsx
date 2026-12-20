import { useCallback, useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { ArrowLeft, Compass, FileCheck2, FileText, Layers, Plus, Send } from 'lucide-react';
import type {
  HostAPI,
  PartnerDialogueRecord,
  PartnerDialogueReference,
  PartnerDialogueReply,
} from '@astrisle/contracts';
import { PARTNER_DIALOGUE_ERRORS, PARTNER_DIALOGUE_LIMITS } from '@astrisle/contracts';

export interface DialogueTarget {
  commissionId: string;
  partnerId: string;
}

interface DialogueTurn extends PartnerDialogueReply {
  id?: string;
  question: string;
  createdAt?: string;
}

interface DialogueSession {
  draft: string;
  pendingQuestion: string;
  turns: DialogueTurn[];
  pending: boolean;
  error: string;
  hydrated: boolean;
}

const emptySession: DialogueSession = {
  draft: '',
  pendingQuestion: '',
  turns: [],
  pending: false,
  error: '',
  hydrated: false,
};

const sessionStore = new Map<string, DialogueSession>();
const pendingRequests = new Set<string>();
const hydratingKeys = new Set<string>();
const sessionListeners = new Map<string, Set<() => void>>();
let localTurnCounter = 0;

function getSession(key: string): DialogueSession {
  return (key && sessionStore.get(key)) || emptySession;
}

function updateSession(key: string, change: (previous: DialogueSession) => DialogueSession) {
  if (!key) return;
  const previous = sessionStore.get(key) ?? emptySession;
  const next = change(previous);
  if (next === previous) return;
  sessionStore.set(key, next);
  const listeners = sessionListeners.get(key);
  if (listeners) {
    for (const listener of listeners) listener();
  }
}

function subscribeSession(key: string, listener: () => void): () => void {
  if (!key) return () => {};
  let listeners = sessionListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    sessionListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) sessionListeners.delete(key);
  };
}

function mergePersistedTurns(
  persisted: PartnerDialogueRecord[],
  existing: DialogueTurn[],
): DialogueTurn[] {
  if (persisted.length === 0) return existing;
  if (existing.length === 0) return persisted;
  const seenIds = new Set(persisted.map((turn) => turn.id));
  const unmatchedPersisted = persisted.map((turn) => `${turn.question}\0${turn.answer}`);
  const extras: DialogueTurn[] = [];
  for (const turn of existing) {
    if (turn.id && seenIds.has(turn.id)) continue;
    const signature = `${turn.question}\0${turn.answer}`;
    const matchIndex = unmatchedPersisted.indexOf(signature);
    if (matchIndex !== -1) {
      unmatchedPersisted.splice(matchIndex, 1);
      continue;
    }
    extras.push(turn);
  }
  return [...persisted, ...extras];
}

export function usePartnerDialogue(
  target?: DialogueTarget,
  ask?: HostAPI['askPartner'],
  loadHistory?: HostAPI['getPartnerDialogue'],
) {
  const commissionId = target?.commissionId ?? '';
  const partnerId = target?.partnerId ?? '';
  const key = commissionId && partnerId ? JSON.stringify([commissionId, partnerId]) : '';

  const subscribe = useCallback((listener: () => void) => subscribeSession(key, listener), [key]);
  const getSnapshot = useCallback(() => getSession(key), [key]);
  const session = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!key || !loadHistory) return;
    if (getSession(key).hydrated || hydratingKeys.has(key)) return;
    hydratingKeys.add(key);
    void loadHistory(commissionId, partnerId)
      .then((records) => {
        updateSession(key, (previous) => ({
          ...previous,
          turns: mergePersistedTurns(records, previous.turns),
          hydrated: true,
        }));
      })
      .catch(() => {
        /* Keep cached turns usable if history read fails. */
      })
      .finally(() => {
        hydratingKeys.delete(key);
      });
  }, [commissionId, key, loadHistory, partnerId]);

  const setDraft = useCallback(
    (draft: string) => {
      updateSession(key, (previous) => ({ ...previous, draft, error: '' }));
    },
    [key],
  );

  const submit = useCallback(async () => {
    if (!key || !commissionId || !partnerId || !ask) return;
    const current = getSession(key);
    const question = current.draft.trim();
    if (
      !question ||
      question.length > PARTNER_DIALOGUE_LIMITS.question ||
      pendingRequests.has(key)
    ) {
      return;
    }
    const currentKey = key;
    pendingRequests.add(currentKey);
    updateSession(currentKey, (previous) => ({
      ...previous,
      pending: true,
      pendingQuestion: question,
      error: '',
    }));
    const history = current.turns
      .slice(-PARTNER_DIALOGUE_LIMITS.history)
      .map(({ question: q, answer }) => ({ question: q, answer }));
    try {
      const reply = await ask({ commissionId, partnerId, question, history });
      updateSession(currentKey, (previous) => ({
        ...previous,
        draft: '',
        pending: false,
        pendingQuestion: '',
        turns: [...previous.turns, { ...reply, id: `local-${++localTurnCounter}`, question }],
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const known = Object.values(PARTNER_DIALOGUE_ERRORS).find((text) => message.endsWith(text));
      updateSession(currentKey, (previous) => ({
        ...previous,
        pending: false,
        pendingQuestion: '',
        error: known ?? '未能取得回答。你可以重新发送问题。',
      }));
    } finally {
      pendingRequests.delete(currentKey);
    }
  }, [ask, commissionId, key, partnerId]);

  return { session, submit, setDraft };
}

function QuestionBubble({
  question,
  onCreateCommission,
}: {
  question: string;
  onCreateCommission?: (question: string) => void;
}) {
  return (
    <div className="dialogue-question">
      <strong>你</strong>
      <span>{question}</span>
      <button
        type="button"
        className="dialogue-draft-button"
        disabled={!onCreateCommission}
        title={onCreateCommission ? '将这条问题填入委托草稿' : '该伙伴当前无法接收新委托'}
        onClick={() => onCreateCommission?.(question)}
      >
        <Plus size={13} aria-hidden="true" />
        转为委托
      </button>
    </div>
  );
}

export function PartnerDialogue({
  target,
  name,
  commission,
  ask,
  loadHistory,
  supported,
  configured,
  onBack,
  onSettings,
  onReference,
  onCreateCommission,
}: {
  target: DialogueTarget;
  name: string;
  commission: string;
  ask?: HostAPI['askPartner'];
  loadHistory?: HostAPI['getPartnerDialogue'];
  supported: boolean;
  configured: boolean;
  onBack: () => void;
  onSettings: () => void;
  onReference: (reference: PartnerDialogueReference) => void;
  onCreateCommission?: (question: string) => void;
}) {
  const { session, setDraft, submit } = usePartnerDialogue(target, ask, loadHistory);
  const field = useRef<HTMLTextAreaElement>(null);
  const latestTurn = useRef<HTMLLIElement>(null);
  const previousTurnCount = useRef(session.turns.length);
  const fieldId = useId();
  const formAvailable = supported && configured;
  const canSend = formAvailable && !session.pending && Boolean(session.draft.trim());

  useEffect(() => {
    if (formAvailable && !session.pending) field.current?.focus();
  }, [formAvailable, session.pending]);

  useEffect(() => {
    if (session.turns.length > previousTurnCount.current) {
      latestTurn.current?.scrollIntoView?.({ block: 'nearest' });
    }
    previousTurnCount.current = session.turns.length;
  }, [session.turns.length]);

  return (
    <section className="partner-dialogue">
      <div className="dialogue-context">
        <button type="button" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" /> 返回伙伴与任务
        </button>
        <p title={commission}>{commission}</p>
      </div>
      {!onCreateCommission && (session.turns.length > 0 || session.pending) && (
        <p className="dialogue-hint">该伙伴当前无法接收新委托。</p>
      )}
      {session.turns.length === 0 && !session.pending && formAvailable && (
        <p className="dialogue-hint">可以询问这份委托的进度、分工或复核结果。</p>
      )}
      {session.turns.length > 0 && (
        <ol className="dialogue-transcript" aria-label="对话记录" aria-live="polite">
          {session.turns.map(({ id, question, answer, references }, index) => (
            <li
              key={id ?? `turn-${index}`}
              ref={index === session.turns.length - 1 ? latestTurn : undefined}
            >
              <QuestionBubble question={question} onCreateCommission={onCreateCommission} />
              <div className="dialogue-answer">
                <p>
                  <strong>{name}</strong>
                  <span>{answer}</span>
                </p>
                {references.length > 0 && (
                  <ul className="dialogue-references" aria-label="引用资料">
                    {references.map((reference) => (
                      <li key={`${reference.kind}:${reference.id}`}>
                        <button type="button" onClick={() => onReference(reference)}>
                          {reference.kind === 'commission' ? (
                            <Compass size={13} aria-hidden="true" />
                          ) : reference.kind === 'task' ? (
                            <Layers size={13} aria-hidden="true" />
                          ) : reference.kind === 'evidence' ? (
                            <FileCheck2 size={13} aria-hidden="true" />
                          ) : (
                            <FileText size={13} aria-hidden="true" />
                          )}
                          {reference.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {session.pending && (
        <>
          <QuestionBubble
            question={session.pendingQuestion}
            onCreateCommission={onCreateCommission}
          />
          <p className="dialogue-hint" role="status">
            正在等待{name}回答…
          </p>
        </>
      )}
      {session.error && (
        <p className="error-text" role="alert">
          {session.error}
        </p>
      )}
      {!supported ? (
        <p className="dialogue-hint">当前工作室版本暂时无法发起伙伴对话。</p>
      ) : !configured ? (
        <div className="dialogue-unconfigured">
          <p className="dialogue-hint">配置模型后即可向伙伴提问。</p>
          <button type="button" onClick={onSettings}>
            配置模型
          </button>
        </div>
      ) : null}
      <form
        className="dialogue-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) void submit();
        }}
      >
        <label htmlFor={fieldId}>向{name}提问</label>
        <textarea
          id={fieldId}
          ref={field}
          value={session.draft}
          disabled={!formAvailable || session.pending}
          rows={3}
          maxLength={PARTNER_DIALOGUE_LIMITS.question}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="dialogue-composer-actions">
          {formAvailable && <span className="quiet">Ctrl / ⌘ + Enter</span>}
          <button className="primary" type="submit" disabled={!canSend}>
            <Send size={14} aria-hidden="true" /> 发送问题
          </button>
        </div>
      </form>
    </section>
  );
}
