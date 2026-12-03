import { useEffect, useRef } from 'react';

export interface WeatherAudioOptions {
  rainIntensity: number;
  muted: boolean;
  active: boolean;
  reduced: boolean;
}

type WeatherAudioDebug = Readonly<{
  targetGain: number;
  muted: boolean;
  active: boolean;
}>;

type WeatherAudioWindow = Window & {
  __ASTRISLE_WEATHER_AUDIO__?: WeatherAudioDebug;
  webkitAudioContext?: typeof AudioContext;
};

interface RainAudioGraph {
  context: AudioContext;
  source: AudioBufferSourceNode;
  bandpass: BiquadFilterNode;
  lowpass: BiquadFilterNode;
  gain: GainNode;
}

export function targetRainGain({
  rainIntensity,
  muted,
  active,
  reduced,
}: WeatherAudioOptions): number {
  if (muted || reduced || !active || !Number.isFinite(rainIntensity) || rainIntensity <= 0.01) {
    return 0;
  }
  return Math.min(0.18, Math.max(0, rainIntensity) * 0.16);
}

function createRainGraph(): RainAudioGraph | null {
  if (typeof window === 'undefined') return null;
  const AudioContextCtor = window.AudioContext ?? (window as WeatherAudioWindow).webkitAudioContext;
  if (!AudioContextCtor) return null;

  try {
    const context = new AudioContextCtor();
    const sampleRate = context.sampleRate || 44100;
    const frameCount = Math.max(1, Math.floor(sampleRate * 2));
    const buffer = context.createBuffer(1, frameCount, sampleRate);
    const data = buffer.getChannelData(0);

    // Deterministic gentle pink-weighted rain noise with seamless loop fade.
    let seed = 0x51a7c3d1;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < frameCount; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.18) * 0.75));
    }
    const crossfade = Math.min(256, Math.floor(frameCount / 8));
    for (let i = 0; i < crossfade; i++) {
      const t = i / crossfade;
      data[frameCount - crossfade + i] = data[frameCount - crossfade + i] * (1 - t) + data[i] * t;
    }

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const bandpass = context.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = 1200;
    bandpass.Q.value = 0.65;

    const lowpass = context.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 2600;
    lowpass.Q.value = 0.5;

    const gain = context.createGain();
    gain.gain.value = 0;

    source.connect(bandpass);
    bandpass.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(context.destination);
    source.start(0);

    return { context, source, bandpass, lowpass, gain };
  } catch {
    return null;
  }
}

export function useWeatherAudio({
  rainIntensity,
  muted,
  active,
  reduced,
}: WeatherAudioOptions): void {
  const graphRef = useRef<RainAudioGraph | null>(null);
  const suspendTimerRef = useRef<number | null>(null);

  const gain = targetRainGain({ rainIntensity, muted, active, reduced });

  useEffect(() => {
    if (typeof window !== 'undefined') {
      (window as WeatherAudioWindow).__ASTRISLE_WEATHER_AUDIO__ = Object.freeze({
        targetGain: gain,
        muted,
        active,
      });
    }

    if (suspendTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(suspendTimerRef.current);
      suspendTimerRef.current = null;
    }

    if (gain > 0) {
      if (!graphRef.current) {
        graphRef.current = createRainGraph();
      }
      const graph = graphRef.current;
      if (!graph) return;
      try {
        if (graph.context.state === 'suspended') {
          void graph.context.resume().catch(() => {});
        }
        const now = graph.context.currentTime;
        graph.gain.gain.cancelScheduledValues(now);
        graph.gain.gain.setTargetAtTime(gain, now, 0.25);
      } catch {
        // Ignore blocked or unavailable audio contexts.
      }
      return;
    }

    const graph = graphRef.current;
    if (!graph) return;
    try {
      const now = graph.context.currentTime;
      graph.gain.gain.cancelScheduledValues(now);
      graph.gain.gain.setTargetAtTime(0, now, 0.12);
      if (typeof window !== 'undefined') {
        suspendTimerRef.current = window.setTimeout(() => {
          suspendTimerRef.current = null;
          const current = graphRef.current;
          if (!current || current.context.state !== 'running') return;
          void current.context.suspend().catch(() => {});
        }, 420);
      } else if (graph.context.state === 'running') {
        void graph.context.suspend().catch(() => {});
      }
    } catch {
      // Ignore audio teardown errors in headless environments.
    }
  }, [gain, muted, active]);

  useEffect(() => {
    return () => {
      if (suspendTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(suspendTimerRef.current);
        suspendTimerRef.current = null;
      }
      const graph = graphRef.current;
      graphRef.current = null;
      if (!graph) return;
      try {
        graph.source.stop();
      } catch {
        // Ignore already-stopped source.
      }
      try {
        graph.source.disconnect();
        graph.bandpass.disconnect();
        graph.lowpass.disconnect();
        graph.gain.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      if (graph.context.state !== 'closed') {
        void graph.context.close().catch(() => {});
      }
    };
  }, []);
}
