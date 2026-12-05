export const NOTICE_AUTO_DISMISS_MS = 4500;

export function resolveEscAction(state: {
  hasOpenDialog: boolean;
  navOpen: boolean;
  inspectorOpen: boolean;
}): 'none' | 'close-nav' | 'close-inspector' {
  if (state.hasOpenDialog) return 'none';
  if (state.navOpen) return 'close-nav';
  if (state.inspectorOpen) return 'close-inspector';
  return 'none';
}

export function shouldAutoDismissNotice(notice: string, isError: boolean): boolean {
  return Boolean(notice.trim()) && !isError;
}
