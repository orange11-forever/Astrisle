import { describe, expect, it } from 'vitest';
import {
  WEATHER_CYCLE_MS,
  clearIslandWeather,
  islandWeatherAt,
  weatherPhaseLabel,
} from './island-weather';
import { targetRainGain } from './island-weather-audio';
import { FACILITIES } from './island-facilities';
import { SHELTER_FACILITIES } from './island-activities';
import {
  findIslandRoute,
  getIslandCharacterHomes,
  isWalkable,
  segmentIsWalkable,
} from './island-motion';

describe('island weather state machine', () => {
  it('returns deterministic manual presets and localized labels', () => {
    expect(islandWeatherAt('clear', 42_000)).toEqual(clearIslandWeather);
    expect(islandWeatherAt('rain', 0)).toEqual({
      mode: 'rain',
      phase: 'rain',
      cloudCover: 0.92,
      rainIntensity: 0.85,
      visibility: 0.56,
      starVisibility: 0.14,
      seaRoughness: 0.85,
      shelterNeeded: true,
    });
    expect(islandWeatherAt('clearing', 0)).toEqual({
      mode: 'clearing',
      phase: 'clearing',
      cloudCover: 0.32,
      rainIntensity: 0.08,
      visibility: 0.86,
      starVisibility: 0.72,
      seaRoughness: 0.3,
      shelterNeeded: false,
    });
    expect(weatherPhaseLabel('clear')).toBe('晴朗');
    expect(weatherPhaseLabel('rain')).toBe('阵雨');
    expect(weatherPhaseLabel('clearing')).toBe('雨后放晴');
  });

  it('cycles smoothly through clear -> rain -> clearing -> clear and restores exact clear-night starVisibility', () => {
    const startClear = islandWeatherAt('auto', 0);
    expect(startClear).toEqual({ ...clearIslandWeather, mode: 'auto' });
    expect(islandWeatherAt('auto', 17_500).phase).toBe('clear');
    expect(islandWeatherAt('auto', 17_500).starVisibility).toBe(1);

    const earlyOnset = islandWeatherAt('auto', 20_500);
    expect(earlyOnset.phase).toBe('clear');
    expect(earlyOnset.cloudCover).toBeGreaterThan(0);
    expect(earlyOnset.starVisibility).toBeLessThan(1);

    const lateOnset = islandWeatherAt('auto', 24_500);
    expect(lateOnset.phase).toBe('rain');
    expect(lateOnset.rainIntensity).toBeGreaterThanOrEqual(0.25);
    expect(lateOnset.cloudCover).toBeGreaterThan(earlyOnset.cloudCover);

    const shower = islandWeatherAt('auto', 40_000);
    expect(shower).toEqual({
      mode: 'auto',
      phase: 'rain',
      cloudCover: 0.92,
      rainIntensity: 0.85,
      visibility: 0.56,
      starVisibility: 0.14,
      seaRoughness: 0.85,
      shelterNeeded: true,
    });

    const earlyClearing = islandWeatherAt('auto', 60_000);
    expect(earlyClearing.phase).toBe('clearing');
    expect(earlyClearing.rainIntensity).toBeLessThan(shower.rainIntensity);
    expect(earlyClearing.cloudCover).toBeLessThan(shower.cloudCover);

    const dryClearing = islandWeatherAt('auto', 65_000);
    expect(dryClearing.phase).toBe('clearing');
    expect(dryClearing.rainIntensity).toBe(0);
    expect(dryClearing.shelterNeeded).toBe(false);
    expect(dryClearing.cloudCover).toBeGreaterThan(0);
    expect(dryClearing.starVisibility).toBeGreaterThan(shower.starVisibility);
    expect(dryClearing.starVisibility).toBeLessThan(1);

    const restoredClear = islandWeatherAt('auto', 76_000);
    expect(restoredClear).toEqual({ ...clearIslandWeather, mode: 'auto' });
    expect(restoredClear.starVisibility).toBe(1);

    // Wraps identically across cycle boundaries and handles negative timestamps.
    expect(islandWeatherAt('auto', WEATHER_CYCLE_MS + 40_000)).toEqual(shower);
    expect(islandWeatherAt('auto', -50_000)).toEqual(shower);

    // Verify bounded visibility and starVisibility across the full cycle.
    for (let ms = 0; ms <= WEATHER_CYCLE_MS; ms += 500) {
      const sample = islandWeatherAt('auto', ms);
      expect(sample.cloudCover).toBeGreaterThanOrEqual(0);
      expect(sample.cloudCover).toBeLessThanOrEqual(1);
      expect(sample.rainIntensity).toBeGreaterThanOrEqual(0);
      expect(sample.rainIntensity).toBeLessThanOrEqual(1);
      expect(sample.visibility).toBeGreaterThanOrEqual(0.45);
      expect(sample.visibility).toBeLessThanOrEqual(1);
      expect(sample.starVisibility).toBeGreaterThanOrEqual(0.12);
      expect(sample.starVisibility).toBeLessThanOrEqual(1);
      if (sample.cloudCover === 0) expect(sample.starVisibility).toBe(1);
    }
  });

  it('gates targetRainGain cleanly for mute, reduced motion, inactivity, and intensity', () => {
    expect(targetRainGain({ rainIntensity: 0.85, muted: true, active: true, reduced: false })).toBe(
      0,
    );
    expect(
      targetRainGain({ rainIntensity: 0.85, muted: false, active: false, reduced: false }),
    ).toBe(0);
    expect(targetRainGain({ rainIntensity: 0.85, muted: false, active: true, reduced: true })).toBe(
      0,
    );
    expect(
      targetRainGain({ rainIntensity: 0.01, muted: false, active: true, reduced: false }),
    ).toBe(0);
    expect(
      targetRainGain({ rainIntensity: Number.NaN, muted: false, active: true, reduced: false }),
    ).toBe(0);

    const steady = targetRainGain({
      rainIntensity: 0.85,
      muted: false,
      active: true,
      reduced: false,
    });
    expect(steady).toBeCloseTo(0.85 * 0.16, 6);
    expect(steady).toBeGreaterThan(0);
    expect(steady).toBeLessThanOrEqual(0.18);

    expect(targetRainGain({ rainIntensity: 2, muted: false, active: true, reduced: false })).toBe(
      0.18,
    );
  });

  it('keeps all three shelter points walkable and reachable from built-in homes', () => {
    const homes = getIslandCharacterHomes(['mori', 'luma', 'user']);
    expect(SHELTER_FACILITIES).toEqual(['glasshouse-aisle', 'harbor-eave', 'glasshouse-porch']);

    for (const shelterId of SHELTER_FACILITIES) {
      const shelter = FACILITIES[shelterId];
      expect(shelter.sheltered).toBe(true);
      expect(isWalkable(shelter.position), `${shelterId} position`).toBe(true);
      expect(isWalkable(shelter.approach), `${shelterId} approach`).toBe(true);

      for (const [id, home] of homes) {
        const route = findIslandRoute([...home], shelter.approach);
        expect(route.length, `${id} -> ${shelterId}`).toBeGreaterThan(0);
        expect(route.at(-1)).toEqual(shelter.approach);
        let previous: [number, number] = [...home];
        for (const point of route) {
          expect(segmentIsWalkable(previous, point), `${id} -> ${shelterId} @ ${point}`).toBe(true);
          previous = point;
        }
      }
    }
  });
});
