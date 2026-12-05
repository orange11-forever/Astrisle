import { describe, expect, it } from 'vitest';
import {
  INSPECTOR_WIDTH_DEFAULT,
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  clampInspectorWidth,
  readStoredInspectorWidth,
} from './useStudioPreferences';
import { resolveStudioAtmosphere } from './useStudioAtmosphere';

describe('useStudioPreferences width helpers', () => {
  it('returns default width for missing, empty, or non-numeric values', () => {
    expect(clampInspectorWidth(undefined)).toBe(INSPECTOR_WIDTH_DEFAULT);
    expect(clampInspectorWidth(null)).toBe(INSPECTOR_WIDTH_DEFAULT);
    expect(clampInspectorWidth('')).toBe(INSPECTOR_WIDTH_DEFAULT);
    expect(clampInspectorWidth('NaN')).toBe(INSPECTOR_WIDTH_DEFAULT);
    expect(clampInspectorWidth(Number.NaN)).toBe(INSPECTOR_WIDTH_DEFAULT);
    expect(clampInspectorWidth(Number.POSITIVE_INFINITY)).toBe(INSPECTOR_WIDTH_DEFAULT);
  });

  it('clamps numeric inspector widths into the allowed range', () => {
    expect(clampInspectorWidth(200)).toBe(INSPECTOR_WIDTH_MIN);
    expect(clampInspectorWidth(99999)).toBe(INSPECTOR_WIDTH_MAX);
    expect(clampInspectorWidth('520')).toBe(520);
    expect(clampInspectorWidth(480.6)).toBe(481);
  });

  it('falls back to default width when storage throws', () => {
    const throwingStorage = {
      getItem() {
        throw new Error('storage blocked');
      },
    };
    expect(readStoredInspectorWidth(throwingStorage)).toBe(INSPECTOR_WIDTH_DEFAULT);
  });
});

describe('resolveStudioAtmosphere', () => {
  it('returns explicit daylight phases directly', () => {
    expect(resolveStudioAtmosphere('day')).toBe('day');
    expect(resolveStudioAtmosphere('dusk')).toBe('dusk');
    expect(resolveStudioAtmosphere('night')).toBe('night');
  });

  it('derives day, dusk, and night phases from local clock in auto mode', () => {
    expect(resolveStudioAtmosphere('auto', new Date(2026, 11, 5, 12, 0))).toBe('day');
    expect(resolveStudioAtmosphere('auto', new Date(2026, 11, 5, 18, 0))).toBe('dusk');
    expect(resolveStudioAtmosphere('auto', new Date(2026, 11, 5, 22, 0))).toBe('night');
  });
});
