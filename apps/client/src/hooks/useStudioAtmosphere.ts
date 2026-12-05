import { useEffect, useState } from 'react';
import { islandLightAt, type IslandLightMode } from '../island-daylight';

export type StudioAtmosphere = 'day' | 'dusk' | 'night';

export function resolveStudioAtmosphere(
  lightMode: IslandLightMode,
  now = new Date(),
): StudioAtmosphere {
  return islandLightAt(lightMode, now).phase;
}

export function useStudioAtmosphere(lightMode: IslandLightMode): StudioAtmosphere {
  const [atmosphere, setAtmosphere] = useState<StudioAtmosphere>(() =>
    resolveStudioAtmosphere(lightMode),
  );

  useEffect(() => {
    setAtmosphere(resolveStudioAtmosphere(lightMode));
    if (lightMode !== 'auto') return;
    const timer = window.setInterval(() => {
      setAtmosphere((previous) => {
        const next = resolveStudioAtmosphere('auto');
        return next === previous ? previous : next;
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [lightMode]);

  return atmosphere;
}
