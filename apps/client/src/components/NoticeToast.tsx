import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { NOTICE_AUTO_DISMISS_MS, shouldAutoDismissNotice } from '../hooks/overlay-shortcuts';

export function NoticeToast({
  notice,
  isError,
  onDismiss,
}: {
  notice: string;
  isError: boolean;
  onDismiss: () => void;
}) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    setPaused(false);
  }, [notice, isError]);

  useEffect(() => {
    if (!shouldAutoDismissNotice(notice, isError) || paused) return;
    const timer = window.setTimeout(onDismiss, NOTICE_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [isError, notice, onDismiss, paused]);

  return (
    <div
      className={`notice${notice ? (isError ? ' notice-error' : '') : ' notice-empty'}`}
      role={notice && isError ? 'alert' : 'status'}
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {notice && (
        <>
          {isError ? (
            <AlertCircle className="notice-icon" size={16} aria-hidden="true" />
          ) : (
            <CheckCircle2 className="notice-icon" size={16} aria-hidden="true" />
          )}
          <span>{notice}</span>
          <button type="button" className="icon-button" aria-label="关闭提示" onClick={onDismiss}>
            <X size={15} aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}
