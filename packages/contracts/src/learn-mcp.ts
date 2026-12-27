import type { Scope } from './index';

export const LEARN_HOST = 'learn.microsoft.com';
export const LEARN_SEARCH = 'microsoft_docs_search';

export function canUseLearnMcp(
  scope: Pick<Scope, 'allowNetwork' | 'allowedHosts' | 'microsoftLearnMcp'>,
): boolean {
  return (
    scope.microsoftLearnMcp === true &&
    scope.allowNetwork === true &&
    Array.isArray(scope.allowedHosts) &&
    scope.allowedHosts.some((host) => typeof host === 'string' && host.toLowerCase() === LEARN_HOST)
  );
}
