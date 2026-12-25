import { projectNoteSelectionSchema } from '@astrisle/contracts';
import type { ProjectNote, ProjectNoteRef, ProviderSettings } from '@astrisle/contracts';
import { noteRef, sameNote } from '../hooks/useProjectNotes';
import '../styles/project-notes.css';

export function ProjectNotePicker({
  notes,
  error,
  reload,
  selected,
  expired,
  provider,
  onChange,
  locked,
}: {
  notes?: ProjectNote[];
  error: string;
  reload: () => void;
  selected: ProjectNoteRef[];
  expired: ProjectNoteRef[];
  provider?: ProviderSettings;
  onChange: (notes: ProjectNoteRef[]) => void;
  locked: boolean;
}) {
  return (
    <>
      <p className="field-hint">
        每次委托可选 5 条。规划、执行和复核时，工作模型
        {provider?.configured && `「${provider.model}」`}
        会收到所选笔记的编号、版本、标题、正文和来源说明。
      </p>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : !notes ? (
        <p role="status" className="quiet">
          正在读取项目笔记…
        </p>
      ) : !notes.length ? (
        <p className="quiet">本岛暂无可用笔记。可在委托的「目标与计划」中新建。</p>
      ) : null}
      {(notes || error) && !locked && (
        <button type="button" className="text-button" onClick={reload}>
          刷新笔记
        </button>
      )}
      {expired.length > 0 && (notes || error) && (
        <section aria-label="已选版本暂不可用" className="error-text">
          <p>
            {locked
              ? '当前列表中找不到以下版本，重试将沿用原请求。'
              : '请移除不可用的版本，再选择需要的笔记。'}
          </p>
          {expired.map((ref) => (
            <p key={ref.id}>
              {ref.id} · 版本 {ref.version}
            </p>
          ))}
          {!locked && (
            <button
              type="button"
              onClick={() => onChange(selected.filter((ref) => !expired.includes(ref)))}
            >
              移除失效版本
            </button>
          )}
        </section>
      )}
      {notes?.map((note) => {
        const checked = selected.some((ref) => sameNote(ref, note));
        const next = checked
          ? selected.filter((ref) => !sameNote(ref, note))
          : [...selected, noteRef(note)];
        return (
          <div className="project-note-choice" key={note.id}>
            <label className="check-label">
              <input
                type="checkbox"
                checked={checked}
                disabled={!projectNoteSelectionSchema.safeParse(next).success}
                onChange={() => onChange(next)}
              />
              {note.title} · 版本 {note.version}
            </label>
            <p className="preserve">{note.body}</p>
            <p className="quiet">
              {note.sourceLabel} · {note.id}
            </p>
          </div>
        );
      })}
    </>
  );
}
