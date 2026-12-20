import type { IslandWeatherMode } from '@astrisle/contracts';
export type { IslandWeatherMode } from '@astrisle/contracts';
export type IslandWeatherPhase = 'clear' | 'rain' | 'clearing';

export interface IslandWeather {
  mode: IslandWeatherMode;
  phase: IslandWeatherPhase;
  cloudCover: number; // 0..1
  rainIntensity: number; // 0..1
  visibility: number; // 0.45..1
  starVisibility: number; // 0..1 (1 = clear-night full brightness)
  seaRoughness: number; // 0..1
  shelterNeeded: boolean;
}

export const WEATHER_CYCLE_MS = 90_000;

const ONSET_START_MS = 18_000;
const RAIN_ONSET_START_MS = 20_000;
const SHOWER_START_MS = 26_000;
const CLEARING_START_MS = 58_000;
const RAIN_STOP_MS = 64_000;
const CLEAR_RESTORE_MS = 76_000;

const PEAK_CLOUD_COVER = 0.92;
const PEAK_RAIN_INTENSITY = 0.85;
const PEAK_SEA_ROUGHNESS = 0.85;

function smoothstep(value: number, start: number, end: number): number {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

function starVisibilityFromClouds(cloudCover: number): number {
  if (cloudCover <= 0) return 1;
  return Math.max(0.14, Math.max(0.12, 1 - cloudCover * 0.95));
}

function visibilityFromWeather(cloudCover: number, rainIntensity: number): number {
  const value =
    1 - (cloudCover / PEAK_CLOUD_COVER) * 0.24 - (rainIntensity / PEAK_RAIN_INTENSITY) * 0.2;
  return Math.max(0.45, Math.min(1, value));
}

export const clearIslandWeather: IslandWeather = {
  mode: 'clear',
  phase: 'clear',
  cloudCover: 0,
  rainIntensity: 0,
  visibility: 1,
  starVisibility: 1,
  seaRoughness: 0,
  shelterNeeded: false,
};

const rainIslandWeather: IslandWeather = {
  mode: 'rain',
  phase: 'rain',
  cloudCover: PEAK_CLOUD_COVER,
  rainIntensity: PEAK_RAIN_INTENSITY,
  visibility: 0.56,
  starVisibility: 0.14,
  seaRoughness: PEAK_SEA_ROUGHNESS,
  shelterNeeded: true,
};

const clearingIslandWeather: IslandWeather = {
  mode: 'clearing',
  phase: 'clearing',
  cloudCover: 0.32,
  rainIntensity: 0.08,
  visibility: 0.86,
  starVisibility: 0.72,
  seaRoughness: 0.3,
  shelterNeeded: false,
};

export function islandWeatherAt(mode: IslandWeatherMode, nowMs: number): IslandWeather {
  if (mode === 'clear') return clearIslandWeather;
  if (mode === 'rain') return rainIslandWeather;
  if (mode === 'clearing') return clearingIslandWeather;

  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const elapsed = ((safeNow % WEATHER_CYCLE_MS) + WEATHER_CYCLE_MS) % WEATHER_CYCLE_MS;

  if (elapsed < ONSET_START_MS || elapsed >= CLEAR_RESTORE_MS) {
    return { ...clearIslandWeather, mode: 'auto' };
  }

  if (elapsed < SHOWER_START_MS) {
    const cloudCover = PEAK_CLOUD_COVER * smoothstep(elapsed, ONSET_START_MS, SHOWER_START_MS);
    const rainIntensity =
      PEAK_RAIN_INTENSITY * smoothstep(elapsed, RAIN_ONSET_START_MS, SHOWER_START_MS);
    const seaRoughness =
      PEAK_SEA_ROUGHNESS * smoothstep(elapsed, ONSET_START_MS + 1_000, SHOWER_START_MS);
    return {
      mode: 'auto',
      phase: rainIntensity >= 0.25 ? 'rain' : 'clear',
      cloudCover,
      rainIntensity,
      visibility: visibilityFromWeather(cloudCover, rainIntensity),
      starVisibility: starVisibilityFromClouds(cloudCover),
      seaRoughness,
      shelterNeeded: rainIntensity >= 0.35,
    };
  }

  if (elapsed < CLEARING_START_MS) {
    return { ...rainIslandWeather, mode: 'auto' };
  }

  const clearProgress = smoothstep(elapsed, CLEARING_START_MS, CLEAR_RESTORE_MS);
  const rainIntensity =
    PEAK_RAIN_INTENSITY * (1 - smoothstep(elapsed, CLEARING_START_MS, RAIN_STOP_MS));
  const cloudCover = PEAK_CLOUD_COVER * (1 - clearProgress);
  const seaRoughness = PEAK_SEA_ROUGHNESS * (1 - clearProgress);
  return {
    mode: 'auto',
    phase: 'clearing',
    cloudCover,
    rainIntensity,
    visibility: visibilityFromWeather(cloudCover, rainIntensity),
    starVisibility: starVisibilityFromClouds(cloudCover),
    seaRoughness,
    shelterNeeded: rainIntensity >= 0.35,
  };
}

export function weatherPhaseLabel(phase: IslandWeatherPhase): string {
  if (phase === 'rain') return '阵雨';
  if (phase === 'clearing') return '雨后放晴';
  return '晴朗';
}
