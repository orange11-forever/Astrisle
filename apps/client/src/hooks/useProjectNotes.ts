import { useCallback, useEffect, useState } from 'react';
import type { HostAPI, ProjectNote, ProjectNoteRef } from '@astrisle/contracts';

export function useProjectNotes(host: HostAPI | undefined, workspaceId: string, enabled = true) {
  const [notes, setNotes] = useState<ProjectNote[]>();
  const [error, setError] = useState('');
  const [request, setRequest] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    if (!host?.listProjectNotes) {
      setError('项目笔记暂不可用。');
      return;
    }
    let current = true;
    host.listProjectNotes(workspaceId).then(
      (items) => {
        if (current) setNotes(items.filter((item) => item.workspaceId === workspaceId));
      },
      () => {
        if (current) setError('项目笔记暂不可用，请稍后重试。');
      },
    );
    return () => {
      current = false;
    };
  }, [host, workspaceId, enabled, request]);
  const reload = useCallback(() => {
    setError('');
    setNotes(undefined);
    setRequest((value) => value + 1);
  }, []);
  return { notes, error, reload };
}

export function sameNote(a: ProjectNoteRef, b: ProjectNoteRef) {
  return a.id === b.id && a.version === b.version;
}

export function noteRef({ id, version }: ProjectNoteRef): ProjectNoteRef {
  return { id, version };
}
