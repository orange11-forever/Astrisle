import { useCallback, useState } from 'react';
import type { IslandLightMode } from '../island-daylight';
import type { IslandWeatherMode } from '../island-weather';
import { parseIslandThemeOverrides, type IslandThemeId } from '../islands';
import type { SceneQuality } from '../render-quality';

export const INSPECTOR_WIDTH_DEFAULT = 412;
export const INSPECTOR_WIDTH_WIDE = 680;
export const INSPECTOR_WIDTH_MIN = 360;
export const INSPECTOR_WIDTH_MAX = 780;

const islandThemeStorageKey = 'astrisle-island-themes';
const sceneQualityStorageKey = 'astrisle-scene-quality';
const lightStorageKey = 'astrisle-island-light-mode';
const weatherModeStorageKey = 'astrisle.weatherMode';
const weatherMutedStorageKey = 'astrisle.weatherMuted';
const lifeBubblesStorageKey = 'astrisle.lifeBubbles';
const inspectorWidthStorageKey = 'astrisle.inspectorWidth';
const validWeatherModes: readonly IslandWeatherMode[] = ['clear', 'auto', 'rain', 'clearing'];

function isIslandWeatherMode(value: string | null): value is IslandWeatherMode {
  return value !== null && (validWeatherModes as readonly string[]).includes(value);
}

export function clampInspectorWidth(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return INSPECTOR_WIDTH_DEFAULT;
  const numeric = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(numeric)) return INSPECTOR_WIDTH_DEFAULT;
  return Math.min(INSPECTOR_WIDTH_MAX, Math.max(INSPECTOR_WIDTH_MIN, Math.round(numeric)));
}

export function readStoredInspectorWidth(storage?: Pick<Storage, 'getItem'>): number {
  try {
    const source = storage ?? localStorage;
    return clampInspectorWidth(source.getItem(inspectorWidthStorageKey));
  } catch {
    return INSPECTOR_WIDTH_DEFAULT;
  }
}

export function useStudioPreferences(
  workspaceId: string,
  onStorageError: (message: string) => void,
) {
  const [islandThemeOverrides, setIslandThemeOverrides] = useState(() => {
    try {
      return parseIslandThemeOverrides(localStorage.getItem(islandThemeStorageKey));
    } catch {
      return new Map<string, IslandThemeId>();
    }
  });

  const islandTheme = islandThemeOverrides.get(workspaceId);

  const changeIslandTheme = useCallback(
    (themeId?: IslandThemeId) => {
      setIslandThemeOverrides((previous) => {
        const next = new Map(previous);
        if (themeId) next.set(workspaceId, themeId);
        else next.delete(workspaceId);
        try {
          localStorage.setItem(islandThemeStorageKey, JSON.stringify(Object.fromEntries(next)));
        } catch {
          onStorageError('主题已应用到当前会话。无法保存到本机。');
        }
        return next;
      });
    },
    [onStorageError, workspaceId],
  );

  const [sceneQuality, setSceneQuality] = useState<SceneQuality>(() => {
    try {
      return localStorage.getItem(sceneQualityStorageKey) === 'balanced' ? 'balanced' : 'clear';
    } catch {
      return 'clear';
    }
  });

  const changeSceneQuality = useCallback((quality: SceneQuality) => {
    setSceneQuality(quality);
    try {
      localStorage.setItem(sceneQualityStorageKey, quality);
    } catch {
      /* Session preference still applies. */
    }
  }, []);

  const [lightMode, setLightMode] = useState<IslandLightMode>(() => {
    try {
      const saved = localStorage.getItem(lightStorageKey);
      return saved === 'day' || saved === 'dusk' || saved === 'night' ? saved : 'auto';
    } catch {
      return 'auto';
    }
  });

  const changeLightMode = useCallback(
    (mode: IslandLightMode) => {
      setLightMode(mode);
      try {
        localStorage.setItem(lightStorageKey, mode);
      } catch {
        onStorageError('天色已应用到当前会话。无法保存到本机。');
      }
    },
    [onStorageError],
  );

  const [weatherMode, setWeatherMode] = useState<IslandWeatherMode>(() => {
    try {
      const saved = localStorage.getItem(weatherModeStorageKey);
      return isIslandWeatherMode(saved) ? saved : 'clear';
    } catch {
      return 'clear';
    }
  });

  const changeWeatherMode = useCallback(
    (mode: IslandWeatherMode) => {
      setWeatherMode(mode);
      try {
        localStorage.setItem(weatherModeStorageKey, mode);
      } catch {
        onStorageError('天气已应用到当前会话。无法保存到本机。');
      }
    },
    [onStorageError],
  );

  const [weatherMuted, setWeatherMuted] = useState<boolean>(() => {
    try {
      return localStorage.getItem(weatherMutedStorageKey) === 'true';
    } catch {
      return false;
    }
  });

  const changeWeatherMuted = useCallback(
    (muted: boolean) => {
      setWeatherMuted(muted);
      try {
        localStorage.setItem(weatherMutedStorageKey, String(muted));
      } catch {
        onStorageError('雨声设置已应用到当前会话。无法保存到本机。');
      }
    },
    [onStorageError],
  );

  const [lifeBubbles, setLifeBubbles] = useState(() => {
    try {
      return localStorage.getItem(lifeBubblesStorageKey) !== 'false';
    } catch {
      return true;
    }
  });
  const changeLifeBubbles = useCallback(
    (enabled: boolean) => {
      setLifeBubbles(enabled);
      try {
        localStorage.setItem(lifeBubblesStorageKey, String(enabled));
      } catch {
        onStorageError('气泡设置已应用到当前会话。无法保存到本机。');
      }
    },
    [onStorageError],
  );

  const [inspectorWidth, setInspectorWidthState] = useState<number>(() =>
    readStoredInspectorWidth(),
  );

  const setInspectorWidth = useCallback((width: number) => {
    const next = clampInspectorWidth(width);
    setInspectorWidthState(next);
    try {
      localStorage.setItem(inspectorWidthStorageKey, String(next));
    } catch {
      /* Session width still applies. */
    }
  }, []);

  const isInspectorWide = inspectorWidth >= INSPECTOR_WIDTH_WIDE - 40;

  const toggleInspectorWide = useCallback(() => {
    setInspectorWidth(isInspectorWide ? INSPECTOR_WIDTH_DEFAULT : INSPECTOR_WIDTH_WIDE);
  }, [isInspectorWide, setInspectorWidth]);

  const resetInspectorWidth = useCallback(() => {
    setInspectorWidth(INSPECTOR_WIDTH_DEFAULT);
  }, [setInspectorWidth]);

  return {
    islandThemeOverrides,
    islandTheme,
    changeIslandTheme,
    sceneQuality,
    changeSceneQuality,
    lightMode,
    changeLightMode,
    weatherMode,
    changeWeatherMode,
    weatherMuted,
    changeWeatherMuted,
    lifeBubbles,
    changeLifeBubbles,
    inspectorWidth,
    isInspectorWide,
    setInspectorWidth,
    toggleInspectorWide,
    resetInspectorWidth,
  };
}
