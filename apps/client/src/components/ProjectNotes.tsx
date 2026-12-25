import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NotebookPen, Plus } from 'lucide-react';
import { projectNoteDraftSchema } from '@astrisle/contracts';
import type {
  Commission,
  HostAPI,
  ProjectNote,
  ProjectNoteResult,
  ProjectNoteSource,
  ProjectNoteSourcePreview,
  ProviderSettings,
  SaveProjectNoteInput,
} from '@astrisle/contracts';
import { noteRef, sameNote, useProjectNotes } from '../hooks/useProjectNotes';
import '../styles/project-notes.css';

interface NotebookProps {
  commission: Commission;
  host?: HostAPI;
  provider?: ProviderSettings;
  onOpenSource: (source: ProjectNoteSource) => void;
}

const sourceNames = {
  commission: '委托',
  plan: '计划调整',
  review: '复核记录',
  acceptance: '成果版本',
};
const noteStatus = { active: '可用', stale: '来源已失效', revoked: '已撤销' };

export function ProjectNotes(props: NotebookProps) {
  const [open, setOpen] = useState(false);
  return (
    <section className="project-notes" aria-label="项目笔记">
      <button type="button" className="wide" aria-expanded={open} onClick={() => setOpen(!open)}>
        <NotebookPen size={16} aria-hidden="true" />
        项目笔记
      </button>
      {open && <Notebook {...props} />}
    </section>
  );
}

type Action =
  | { type: 'create' }
  | { type: 'edit'; note: ProjectNote }
  | { type: 'revoke' | 'delete'; note: ProjectNote };

function Notebook({ commission, host, provider, onOpenSource }: NotebookProps) {
  const { workspaceId, projectNotes = [] } = commission;
  const { notes, error, reload } = useProjectNotes(host, workspaceId);
  const [action, setAction] = useState<Action>();
  const [feedback, setFeedback] = useState('');
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState<() => Promise<ProjectNoteResult>>();
  const start = (next?: Action) => {
    setFeedback('');
    setAction(next);
    setRetry(undefined);
  };
  const apply = async (send: () => Promise<ProjectNoteResult>) => {
    setPending(true);
    setFeedback('');
    try {
      const result = await send();
      if (result.ok) {
        start();
        setFeedback(result.message);
        reload();
      } else {
        setRetry(undefined);
        setFeedback(result.message);
      }
    } catch {
      setRetry(() => send);
      setFeedback('未收到明确回执。可重试原请求，或返回列表核对。');
    } finally {
      setPending(false);
    }
  };
  const change = (note: ProjectNote, type: 'revoke' | 'delete') => {
    const input = {
      requestId: crypto.randomUUID(),
      workspaceId,
      note: noteRef(note),
      action: type,
    };
    void apply(() => host!.changeProjectNote!(input));
  };
  return (
    <div className="panel-card project-notebook" aria-busy={pending}>
      {projectNotes.length > 0 && (
        <section aria-label="本次委托所选笔记">
          <h4>本次委托所选笔记</h4>
          {projectNotes.map((ref) => {
            const note = notes?.find((item) => sameNote(item, ref));
            return (
              <p key={ref.id} className="quiet">
                {note?.title ?? ref.id} · 版本 {ref.version}
                {notes && (!note || note.status !== 'active') && ' · 已失效'}
              </p>
            );
          })}
        </section>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {!notes && !error && (
        <p className="quiet" role="status">
          正在读取项目笔记…
        </p>
      )}
      {action ? (
        <>
          <fieldset disabled={pending || !!retry}>
            {action.type === 'create' || action.type === 'edit' ? (
              <NoteEditor
                commission={commission}
                host={host!}
                provider={provider}
                note={action.type === 'edit' ? action.note : undefined}
                onSave={(input) => void apply(() => host!.saveProjectNote!(input))}
              />
            ) : (
              <>
                <h4>
                  {action.note.title} · 版本 {action.note.version}
                </h4>
                <p className="process-disclosure">
                  {action.type === 'delete'
                    ? '删除后将无法找回这条笔记。'
                    : '撤销后将清除正文，无法恢复。'}
                  后续模型调用将停止发送这条笔记，已发送的内容无法收回。
                </p>
                <button type="button" onClick={() => change(action.note, action.type)}>
                  {action.type === 'delete' ? '确认删除' : '确认撤销'}
                </button>
              </>
            )}
          </fieldset>
          <div className="button-row">
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                start();
                reload();
              }}
            >
              返回列表
            </button>
            {retry && (
              <button type="button" disabled={pending} onClick={() => void apply(retry)}>
                重试原请求
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="button-row">
            {notes && host?.getProjectNoteSources && host.saveProjectNote && (
              <button type="button" onClick={() => start({ type: 'create' })}>
                <Plus size={15} aria-hidden="true" />
                新建笔记
              </button>
            )}
            {host?.listProjectNotes && (notes || error) && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  start();
                  reload();
                }}
              >
                刷新笔记
              </button>
            )}
          </div>
          {notes?.length === 0 && <p className="quiet">本岛还没有项目笔记。</p>}
          {notes?.map((note) => (
            <details className="project-note-entry" key={`${note.id}:${note.version}`}>
              <summary>
                <span>
                  {note.title} · 版本 {note.version}
                </span>
                <small>{noteStatus[note.status]}</small>
              </summary>
              {note.body && <p className="preserve">{note.body}</p>}
              <p className="quiet">
                {note.sourceLabel} · 委托修订 {note.source.revision}
              </p>
              <p className="code-text">{note.source.id}</p>
              <button
                type="button"
                className="text-button"
                onClick={() => onOpenSource(note.source)}
              >
                查看{sourceNames[note.source.kind]}
              </button>
              <div className="button-row">
                {note.status === 'active' && host?.saveProjectNote && (
                  <button type="button" onClick={() => start({ type: 'edit', note })}>
                    编辑笔记
                  </button>
                )}
                {note.status !== 'revoked' && host?.changeProjectNote && (
                  <button type="button" onClick={() => start({ type: 'revoke', note })}>
                    撤销笔记
                  </button>
                )}
                {host?.changeProjectNote && (
                  <button type="button" onClick={() => start({ type: 'delete', note })}>
                    删除笔记
                  </button>
                )}
              </div>
            </details>
          ))}
        </>
      )}
      {feedback && (
        <p role={action ? 'alert' : 'status'} className={action ? 'error-text' : 'quiet'}>
          {feedback}
        </p>
      )}
    </div>
  );
}

function NoteEditor({
  commission,
  host,
  provider,
  note,
  onSave,
}: {
  commission: Commission;
  host: HostAPI;
  provider?: ProviderSettings;
  note?: ProjectNote;
  onSave: (input: SaveProjectNoteInput) => void;
}) {
  const [sources, setSources] = useState<ProjectNoteSourcePreview[]>();
  const [choice, setChoice] = useState('');
  const [draft, setDraft] = useState({ title: note?.title ?? '', body: note?.body ?? '' });
  const [confirm, setConfirm] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const preview = sources?.find((item) => item.sourceHash === choice);
  const source = note ?? preview;
  const validated = projectNoteDraftSchema.safeParse(draft);
  const { workspaceId } = commission;
  useLayoutEffect(() => {
    setConfirm(false);
    setDrafting(false);
    return () => {
      generation.current++;
    };
  }, [provider?.configured, provider?.kind, provider?.model, provider?.baseUrl]);
  useEffect(() => {
    if (note) return;
    let current = true;
    host.getProjectNoteSources!(commission.id).then(
      (items) => {
        if (current)
          setSources(
            items.filter(
              ({ source }) =>
                source.commissionId === commission.id && source.revision === commission.revision,
            ),
          );
      },
      () => {
        if (current) setError('暂时无法读取笔记来源，请返回列表后重试。');
      },
    );
    return () => {
      current = false;
    };
  }, [host, commission.id, commission.revision, note]);
  const generate = async () => {
    if (!preview || !provider?.configured || !host.draftProjectNote || drafting) return;
    const request = ++generation.current;
    setDrafting(true);
    setError('');
    const { kind, model, baseUrl } = provider;
    try {
      const reply = await host.draftProjectNote({
        requestId: crypto.randomUUID(),
        workspaceId,
        source: preview.source,
        sourceHash: preview.sourceHash,
        provider: { kind, model, baseUrl },
      });
      if (request === generation.current) setDraft(projectNoteDraftSchema.parse(reply));
    } catch {
      if (request === generation.current) setError('起草失败，请核对来源和模型配置，或手动填写。');
    } finally {
      if (request === generation.current) {
        setDrafting(false);
        setConfirm(false);
      }
    }
  };
  return (
    <>
      <h4>{note ? '编辑笔记' : '新建笔记'}</h4>
      {note ? (
        <p className="quiet">
          {note.sourceLabel} · 保存后，版本 {note.version} 将失效。
        </p>
      ) : (
        <>
          <label htmlFor="project-note-source">笔记来源</label>
          <select
            id="project-note-source"
            disabled={!sources?.length || confirm}
            value={choice}
            onChange={(e) => {
              setChoice(e.target.value);
              setDraft({ title: '', body: '' });
              setError('');
            }}
          >
            <option value="" disabled>
              选择本次委托的记录
            </option>
            {sources?.map((item) => (
              <option key={item.sourceHash} value={item.sourceHash}>
                {item.label}
              </option>
            ))}
          </select>
          {!sources && !error && (
            <p className="quiet" role="status">
              正在读取来源…
            </p>
          )}
          {sources?.length === 0 && <p className="quiet">本次委托暂无可用来源。</p>}
        </>
      )}
      {preview && (
        <div className="project-note-source">
          <p className="quiet">
            委托修订 {preview.source.revision} · {sourceNames[preview.source.kind]}
          </p>
          <p className="code-text">{preview.source.id}</p>
          <p className="preserve">{preview.excerpt}</p>
          {confirm && provider?.configured ? (
            <>
              <p className="process-disclosure">
                将把上方摘录发送给 {provider.model}（{provider.kind} · {provider.baseUrl}
                ）。调用可能产生费用，请核对草稿后再保存。
              </p>
              <div className="button-row">
                <button type="button" disabled={drafting} onClick={() => setConfirm(false)}>
                  取消起草
                </button>
                <button type="button" disabled={drafting} onClick={() => void generate()}>
                  {drafting ? '正在起草…' : '发送来源并起草'}
                </button>
              </div>
            </>
          ) : host.draftProjectNote && provider?.configured ? (
            <button type="button" onClick={() => setConfirm(true)}>
              请模型起草
            </button>
          ) : null}
        </div>
      )}
      {source && !confirm && (
        <>
          <label htmlFor="project-note-title">笔记标题</label>
          <input
            id="project-note-title"
            value={draft.title}
            maxLength={100}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <label htmlFor="project-note-body">笔记正文</label>
          <textarea
            id="project-note-body"
            value={draft.body}
            rows={4}
            maxLength={2000}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
          <p className="field-hint">标题最多 100 字符，正文最多 2000 字符。</p>
          <button
            className="primary"
            type="button"
            disabled={!validated.success}
            onClick={() => {
              if (!validated.success) return;
              onSave({
                requestId: crypto.randomUUID(),
                workspaceId,
                ...validated.data,
                source: source.source,
                sourceHash: source.sourceHash,
                ...(note ? { expected: noteRef(note) } : {}),
              });
            }}
          >
            保存笔记
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </>
  );
}
