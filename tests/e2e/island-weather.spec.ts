import { expect, test, type Page } from '@playwright/test';
import { seedIslandLife } from '../fixtures/island-life';

async function inspectWeatherScene(
  page: Page,
  seconds: number | 'settle-orbit' = 0,
  until?: { shelteringCount?: number; id?: string; sheltering?: boolean; working?: boolean },
) {
  return page.evaluate(
    async ({ seconds, until }) => {
      const url = performance
        .getEntriesByType('resource')
        .find((entry) => entry.name.includes('/@react-three_fiber.js'))?.name;
      if (!url) return null;
      const { _roots } = await import(url);
      const state = _roots.get(document.querySelector('canvas'))?.store.getState();
      if (!state) return null;

      // Damping belongs to OrbitControls. Advancing the entire world here also moves
      // every character and changes the weather independently of the test clock.
      if (seconds === 'settle-orbit') {
        for (let i = 0; i < 200; i++) state.controls.update();
      }
      const steps = typeof seconds === 'number' ? Math.round(seconds / 0.05) : 0;
      for (let i = 0; i < steps; i++) {
        for (const subscriber of state.internal.subscribers) subscriber.ref.current(state, 0.05);
        if (until) {
          const mori = state.scene.getObjectByName('avatar-mori');
          const luma = state.scene.getObjectByName('avatar-luma');
          const actors = [mori, luma].filter(Boolean);
          if (
            until.shelteringCount !== undefined &&
            actors.filter((a) => a?.userData.sheltering && a?.userData.activityStage === 'enjoying')
              .length >= until.shelteringCount
          ) {
            break;
          }
          if (until.id) {
            const target = state.scene.getObjectByName(`avatar-${until.id}`);
            if (
              target &&
              (until.sheltering === undefined ||
                Boolean(target.userData.sheltering) === until.sheltering) &&
              (until.working === undefined || Boolean(target.userData.working) === until.working)
            ) {
              break;
            }
          }
        }
      }

      if (steps || seconds === 'settle-orbit') {
        state.scene.updateMatrixWorld(true);
        state.invalidate();
      }

      const weather = state.scene.getObjectByName('island-weather');
      const clouds = state.scene.getObjectByName('weather-clouds');
      const rain = state.scene.getObjectByName('weather-rain');
      const stars = state.scene.getObjectByName('star-field');
      const pond = state.scene.getObjectByName('garden-pond');
      const mori = state.scene.getObjectByName('avatar-mori');
      const luma = state.scene.getObjectByName('avatar-luma');

      const controls = state.controls as
        | { target: { x: number; y: number; z: number } }
        | undefined;
      const cam = state.camera.position;
      const look = controls?.target ?? { x: 0, y: 0, z: 0 };

      return {
        weather: weather?.userData ?? null,
        hasClouds: Boolean(clouds),
        hasRain: Boolean(rain),
        starVisibility: stars?.userData?.starVisibility ?? null,
        pondWeather: pond?.userData ?? null,
        audio: (
          window as unknown as {
            __ASTRISLE_WEATHER_AUDIO__?: { targetGain: number; muted: boolean; active: boolean };
          }
        ).__ASTRISLE_WEATHER_AUDIO__,
        camera: {
          position: [cam.x, cam.y, cam.z],
          target: [look.x, look.y, look.z],
        },
        actors: [mori, luma].map((actor) => ({
          name: actor?.name,
          position: actor?.position.toArray(),
          stage: actor?.userData.activityStage,
          activity: actor?.userData.activity,
          sheltering: Boolean(actor?.userData.sheltering),
          shelterFacility: actor?.userData.shelterFacility ?? null,
          working: Boolean(actor?.userData.working),
        })),
      };
    },
    { seconds, until },
  );
}

async function setWeatherClock(page: Page, nowMs: number) {
  await page.evaluate((ms) => {
    (window as unknown as { __ASTRISLE_WEATHER_TIME_MS__?: number }).__ASTRISLE_WEATHER_TIME_MS__ =
      ms;
    window.dispatchEvent(new Event('astrisle:weather-clock'));
  }, nowMs);
}

test('observatory night shower fades stars under clouds, re-emerges on clearing, preserves camera look, and honors mute and reduced motion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.addInitScript(() => {
    // Keep the desktop viewport but use 1x rendering on software GPUs.
    localStorage.setItem('astrisle-scene-quality', 'balanced');
    (window as unknown as { __ASTRISLE_WEATHER_TIME_MS__?: number }).__ASTRISLE_WEATHER_TIME_MS__ =
      0;
  });
  await page.goto('/');
  await page.bringToFront();

  await expect.poll(async () => (await inspectWeatherScene(page))?.weather?.phase).toBe('clear');

  // Visit Observatory at night and wait until boardwalk travel reaches the deck (z = -6.22).
  await page.locator('select:has(option[value="observatory"])').selectOption('observatory');
  const skySelect = page.getByLabel('观星台天色');
  await expect(skySelect).toBeVisible();
  await skySelect.selectOption('night');
  await expect
    .poll(async () => (await inspectWeatherScene(page))?.camera.position[2] ?? 0)
    .toBeLessThanOrEqual(-6.2);

  // One real drag preserves the full displacement without six intermediate draws.
  const arrived = (await inspectWeatherScene(page))!;
  const canvas = page.locator('canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.35);
  await page.mouse.up();
  const afterOrbit = (await inspectWeatherScene(page, 'settle-orbit'))!;
  expect(
    Math.hypot(...afterOrbit.camera.position.map((v, i) => v - arrived.camera.position[i])),
  ).toBeGreaterThan(0.05);

  // Switch to fixed-clock automatic weather cycle: 0ms (clear) -> 40s (rain) -> 68s (clearing) -> 85s (clear).
  const weatherSelect = page.getByLabel('观星台天气');
  await weatherSelect.selectOption('auto');

  const clearStart = (await inspectWeatherScene(page))!;
  expect(clearStart.weather.phase).toBe('clear');
  expect(clearStart.starVisibility).toBe(1);
  expect(clearStart.hasClouds).toBe(false);
  expect(clearStart.hasRain).toBe(false);

  // Advance clock into steady shower (40s).
  await setWeatherClock(page, 40_000);
  await expect.poll(async () => (await inspectWeatherScene(page))?.weather?.phase).toBe('rain');
  const duringRain = (await inspectWeatherScene(page))!;
  expect(duringRain.hasClouds).toBe(true);
  expect(duringRain.hasRain).toBe(true);
  expect(duringRain.starVisibility).toBeLessThan(0.25);
  expect(duringRain.pondWeather.rainIntensity).toBeGreaterThan(0.5);
  expect(duringRain.audio?.targetGain).toBeGreaterThan(0);

  // Mute rain audio and confirm gain drops to 0 immediately.
  const muteButton = page.getByRole('button', { name: '静音环境雨声' });
  await muteButton.click();
  await expect(page.getByRole('button', { name: '开启环境雨声' })).toBeVisible();
  await expect.poll(async () => (await inspectWeatherScene(page))?.audio?.targetGain).toBe(0);

  // Advance clock into clearing (68s): clouds part, stars brighten.
  await setWeatherClock(page, 68_000);
  await expect.poll(async () => (await inspectWeatherScene(page))?.weather?.phase).toBe('clearing');
  const clearing = (await inspectWeatherScene(page))!;
  expect(clearing.starVisibility).toBeGreaterThan(duringRain.starVisibility);

  // Advance clock to clear night (85s): exact clear-night star brightness restored, camera direction preserved.
  await setWeatherClock(page, 85_000);
  await expect.poll(async () => (await inspectWeatherScene(page))?.weather?.phase).toBe('clear');
  const clearEnd = (await inspectWeatherScene(page))!;
  expect(clearEnd.starVisibility).toBe(1);
  expect(clearEnd.hasClouds).toBe(false);
  expect(clearEnd.hasRain).toBe(false);
  expect(clearEnd.camera.target[0]).toBeCloseTo(afterOrbit.camera.target[0], 2);
  expect(clearEnd.camera.target[1]).toBeCloseTo(afterOrbit.camera.target[1], 2);
  expect(clearEnd.camera.target[2]).toBeCloseTo(afterOrbit.camera.target[2], 2);
  for (let i = 0; i < 3; i++)
    expect(clearEnd.camera.position[i]).toBeCloseTo(afterOrbit.camera.position[i], 2);

  // Reduced motion still renders identifiable rain streaks with silent audio.
  await page.getByRole('button', { name: '开启环境雨声' }).click();
  await weatherSelect.selectOption('rain');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(async () => (await inspectWeatherScene(page))?.audio?.targetGain).toBe(0);
  const reducedRain = (await inspectWeatherScene(page))!;
  expect(reducedRain.hasRain).toBe(true);
  expect(reducedRain.hasClouds).toBe(true);

  // Narrow viewport observatory HUD keeps zero horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test('two idle partners shelter separately during rain, task dispatch releases one to work, and clearing resumes roaming', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1440, height: 960 });
  await seedIslandLife(page);
  await page.goto('/');
  await page.bringToFront();

  await expect.poll(async () => (await inspectWeatherScene(page))?.weather?.phase).toBe('clear');

  // Select the seeded awaiting_acceptance commission (both Mori & Luma idle) and pause live rAF loop.
  await page.getByRole('button', { name: '展开项目与委托' }).click();
  await page.getByRole('button', { name: '场景验收 待验收' }).click();
  await page.evaluate(async () => {
    const url = performance
      .getEntriesByType('resource')
      .find((entry) => entry.name.includes('/@react-three_fiber.js'))!.name;
    const { _roots } = await import(url);
    _roots.get(document.querySelector('canvas')).store.getState().setFrameloop('never');
  });

  // Enable rain from Settings panel.
  await page.getByRole('button', { name: '工作室设置' }).click();
  await page.getByLabel('岛上天气').selectOption('rain');
  await expect
    .poll(async () => (await inspectWeatherScene(page))?.weather?.shelterNeeded)
    .toBe(true);

  for (const id of ['mori', 'luma'])
    await expect(page.locator(`[data-character-id="${id}"]`)).toHaveAttribute(
      'data-life-seat',
      /glasshouse-aisle|glasshouse-porch|harbor-eave/,
    );

  // Step fixed simulation time until both idle partners reach distinct shelters.
  const sheltered = (await inspectWeatherScene(page, 40, { shelteringCount: 2 }))!;
  const [mori, luma] = sheltered.actors;
  expect(mori.sheltering).toBe(true);
  expect(luma.sheltering).toBe(true);
  expect(mori.shelterFacility).toBeTruthy();
  expect(luma.shelterFacility).toBeTruthy();
  expect(mori.shelterFacility).not.toBe(luma.shelterFacility);

  // Dispatch a real task to Mori: Mori releases shelter & returns to work while Luma stays sheltered.
  await page.evaluate(() => (window as any).setLifeWorking('mori', 'implement'));
  const moriNameplate = page.locator('[data-character-id="mori"]');
  await expect(moriNameplate).toContainText('工作中');
  const interrupted = (await inspectWeatherScene(page, 60, {
    id: 'mori',
    sheltering: false,
    working: true,
  }))!;
  expect(interrupted.actors[0].sheltering).toBe(false);
  expect(interrupted.actors[0].working).toBe(true);
  expect(interrupted.actors[1].sheltering).toBe(true);

  // Switch back to clear weather: Luma leaves shelter and resumes normal roaming.
  await page.getByLabel('岛上天气').selectOption('clear');
  await expect
    .poll(async () => (await inspectWeatherScene(page))?.weather?.shelterNeeded)
    .toBe(false);
  const resumed = (await inspectWeatherScene(page, 12, { id: 'luma', sheltering: false }))!;
  expect(resumed.actors[1].sheltering).toBe(false);

  // Switching to 2D mode during rain keeps commission controls intact and exits 3D weather cleanly.
  await page.getByLabel('岛上天气').selectOption('rain');
  await page.getByRole('button', { name: '收起工作面板' }).first().click();
  await page.getByRole('button', { name: '2D 模式' }).click();
  await expect(page.getByText('工作概览')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
});
