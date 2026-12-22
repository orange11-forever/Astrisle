import type { CDPSession, ElectronApplication, Page } from '@playwright/test';

const sessions = new WeakMap<Page, CDPSession>();

/** Simulate native lifecycle signals in a hidden automation window without showing it to the user. */
export async function setIslandForeground(app: ElectronApplication, page: Page, active: boolean) {
  let cdp = sessions.get(page);
  if (!cdp) {
    cdp = await page.context().newCDPSession(page);
    sessions.set(page, cdp);
  }
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: active });
  await app.evaluate(({ BrowserWindow }, visible) => {
    const studio = BrowserWindow.getAllWindows()[0];
    studio.isVisible = () => visible;
    studio.isFocused = () => visible;
    studio.emit(visible ? 'focus' : 'blur');
  }, active);
}
