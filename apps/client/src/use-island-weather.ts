import { useEffect, useMemo, useState } from 'react';
import { islandWeatherAt, type IslandWeather, type IslandWeatherMode } from './island-weather';

type WeatherClockWindow = Window & { __ASTRISLE_WEATHER_TIME_MS__?: number };

function currentWeatherTimeMs(): number {
  if (typeof window !== 'undefined') {
    const override = (window as WeatherClockWindow).__ASTRISLE_WEATHER_TIME_MS__;
    if (typeof override === 'number' && Number.isFinite(override)) return override;
  }
  return Date.now();
}

function sameWeather(a: IslandWeather, b: IslandWeather): boolean {
  return (
    a.mode === b.mode &&
    a.phase === b.phase &&
    a.cloudCover === b.cloudCover &&
    a.rainIntensity === b.rainIntensity &&
    a.visibility === b.visibility &&
    a.starVisibility === b.starVisibility &&
    a.seaRoughness === b.seaRoughness &&
    a.shelterNeeded === b.shelterNeeded
  );
}

export function useIslandWeather(
  mode: IslandWeatherMode,
  active: boolean,
  reduced: boolean,
): IslandWeather {
  const [automatic, setAutomatic] = useState<IslandWeather>(() =>
    islandWeatherAt('auto', currentWeatherTimeMs()),
  );

  useEffect(() => {
    if (mode !== 'auto' || typeof window === 'undefined') return;
    const update = () => {
      const next = islandWeatherAt('auto', currentWeatherTimeMs());
      setAutomatic((prev) => (sameWeather(prev, next) ? prev : next));
    };
    window.addEventListener('astrisle:weather-clock', update);
    if (!active) {
      return () => window.removeEventListener('astrisle:weather-clock', update);
    }
    update();
    const timer = window.setInterval(update, reduced ? 1500 : 500);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('astrisle:weather-clock', update);
    };
  }, [mode, active, reduced]);

  const manual = useMemo(() => (mode === 'auto' ? null : islandWeatherAt(mode, 0)), [mode]);
  return manual ?? automatic;
}
