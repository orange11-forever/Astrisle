import { describe, expect, it } from 'vitest';
import {
  NOTICE_AUTO_DISMISS_MS,
  resolveEscAction,
  shouldAutoDismissNotice,
} from './overlay-shortcuts';

describe('resolveEscAction', () => {
  it('never closes background overlays when a native dialog modal is open', () => {
    expect(resolveEscAction({ hasOpenDialog: true, navOpen: true, inspectorOpen: true })).toBe(
      'none',
    );
    expect(resolveEscAction({ hasOpenDialog: true, navOpen: false, inspectorOpen: true })).toBe(
      'none',
    );
  });

  it('closes navigator drawer first, then inspector panel', () => {
    expect(resolveEscAction({ hasOpenDialog: false, navOpen: true, inspectorOpen: true })).toBe(
      'close-nav',
    );
    expect(resolveEscAction({ hasOpenDialog: false, navOpen: false, inspectorOpen: true })).toBe(
      'close-inspector',
    );
    expect(resolveEscAction({ hasOpenDialog: false, navOpen: false, inspectorOpen: false })).toBe(
      'none',
    );
  });
});

describe('shouldAutoDismissNotice', () => {
  it('auto-dismisses non-empty informational notices and keeps errors persistent', () => {
    expect(NOTICE_AUTO_DISMISS_MS).toBe(4500);
    expect(shouldAutoDismissNotice('已保存', false)).toBe(true);
    expect(shouldAutoDismissNotice('保存失败', true)).toBe(false);
    expect(shouldAutoDismissNotice('', false)).toBe(false);
    expect(shouldAutoDismissNotice('   ', false)).toBe(false);
  });
});
