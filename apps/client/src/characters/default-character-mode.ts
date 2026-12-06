export function shouldUseSyntheticDefaultCharacter(env?: { syntheticFlag?: string }): boolean {
  const flag =
    env && 'syntheticFlag' in env
      ? env.syntheticFlag
      : (import.meta.env?.VITE_ASTRISLE_SYNTHETIC_DEFAULT as string | undefined);
  return flag === '1';
}
