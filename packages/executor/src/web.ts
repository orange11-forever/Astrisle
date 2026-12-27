import { lookup as dnsLookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { ToolContext, ToolResult } from '../../contracts/src/index';
import {
  isSearchEndpoint,
  isSearchServiceUrl,
  isSourceHostname,
} from '../../contracts/src/web-research';
import { ToolError } from './path-guard';
import { redact } from './process';

export const MAX_WEB_QUERY = 256;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_READ_OUTPUT = 64 * 1024;
const MAX_SEARCH_RESULTS = 8;
const MAX_SOURCE_URL = 2048;
const WEB_TIMEOUT = 15_000;

export type HostLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<ReadonlyArray<{ address: string; family?: number }>>;

const LOOPBACK_IPS = new BlockList();
LOOPBACK_IPS.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK_IPS.addAddress('::1', 'ipv6');

const RESTRICTED_IPS = new BlockList();
RESTRICTED_IPS.addSubnet('0.0.0.0', 8, 'ipv4');
RESTRICTED_IPS.addSubnet('10.0.0.0', 8, 'ipv4');
RESTRICTED_IPS.addSubnet('100.64.0.0', 10, 'ipv4');
RESTRICTED_IPS.addSubnet('169.254.0.0', 16, 'ipv4');
RESTRICTED_IPS.addSubnet('172.16.0.0', 12, 'ipv4');
RESTRICTED_IPS.addSubnet('192.0.0.0', 24, 'ipv4');
RESTRICTED_IPS.addSubnet('192.168.0.0', 16, 'ipv4');
RESTRICTED_IPS.addSubnet('198.18.0.0', 15, 'ipv4');
RESTRICTED_IPS.addSubnet('224.0.0.0', 4, 'ipv4');
RESTRICTED_IPS.addSubnet('240.0.0.0', 4, 'ipv4');
RESTRICTED_IPS.addAddress('::', 'ipv6');
RESTRICTED_IPS.addSubnet('fe80::', 10, 'ipv6');
RESTRICTED_IPS.addSubnet('fc00::', 7, 'ipv6');
RESTRICTED_IPS.addSubnet('ff00::', 8, 'ipv6');
RESTRICTED_IPS.addSubnet('64:ff9b::', 96, 'ipv6');
RESTRICTED_IPS.addSubnet('64:ff9b:1::', 48, 'ipv6');
RESTRICTED_IPS.addSubnet('2002::', 16, 'ipv6');
RESTRICTED_IPS.addSubnet('100::', 64, 'ipv6');
RESTRICTED_IPS.addSubnet('2001:db8::', 32, 'ipv6');

function bareHost(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

function stripZone(address: string): string {
  const index = address.indexOf('%');
  return index === -1 ? address : address.slice(0, index);
}

function extractEmbeddedIpv4(address: string): string | undefined {
  const canonical = URL.parse(`http://[${address}]`)?.hostname;
  const mapped = canonical?.match(/^\[::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/i);
  if (!mapped) return undefined;
  const hi = Number.parseInt(mapped[1], 16);
  const lo = Number.parseInt(mapped[2], 16);
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

function isLoopbackAddress(address: string, family: 4 | 6): boolean {
  if (family === 4) return LOOPBACK_IPS.check(address, 'ipv4');
  if (LOOPBACK_IPS.check(address, 'ipv6')) return true;
  const mapped = extractEmbeddedIpv4(address);
  return mapped ? LOOPBACK_IPS.check(mapped, 'ipv4') : false;
}

export function isRestrictedIpAddress(
  rawAddress: string,
  options?: { allowLoopback?: boolean },
): boolean {
  const address = stripZone(bareHost(rawAddress.trim()));
  const family = isIP(address);
  if (family === 4) {
    if (RESTRICTED_IPS.check(address, 'ipv4')) return true;
    return !options?.allowLoopback && LOOPBACK_IPS.check(address, 'ipv4');
  }
  if (family !== 6) return false;
  if (RESTRICTED_IPS.check(address, 'ipv6')) return true;
  if (LOOPBACK_IPS.check(address, 'ipv6')) return !options?.allowLoopback;
  const mapped = extractEmbeddedIpv4(address);
  if (!mapped) return false;
  if (RESTRICTED_IPS.check(mapped, 'ipv4')) return true;
  return !options?.allowLoopback && LOOPBACK_IPS.check(mapped, 'ipv4');
}

type PinnedAddress = { address: string; family: 4 | 6 };

function normalizeResolvedAddress(entry: {
  address: string;
  family?: number;
}): PinnedAddress | undefined {
  const address = stripZone(bareHost(entry.address.trim()));
  const family = isIP(address);
  if (family !== 4 && family !== 6) return undefined;
  return { address, family };
}

function createPinnedLookup(
  host: string,
  signal: AbortSignal,
  options: { lookup?: HostLookup; allowLoopback: boolean },
): LookupFunction {
  const resolver: HostLookup = options.lookup ?? dnsLookup;
  let resolved: Promise<PinnedAddress[]> | undefined;
  const resolveOnce = (): Promise<PinnedAddress[]> => {
    if (resolved) return resolved;
    resolved = (async () => {
      if (signal.aborted) throw new ToolError('ABORTED', 'Operation cancelled');
      let addresses: ReadonlyArray<{ address: string; family?: number }>;
      try {
        addresses = await resolver(host, { all: true, verbatim: true });
      } catch (error) {
        if (signal.aborted) throw new ToolError('ABORTED', 'Operation cancelled');
        if (error instanceof ToolError) throw error;
        throw new ToolError('NETWORK_FAILED', 'Could not resolve URL host');
      }
      if (signal.aborted) throw new ToolError('ABORTED', 'Operation cancelled');
      if (!addresses.length) throw new ToolError('NETWORK_FAILED', 'Could not resolve URL host');
      const validated: PinnedAddress[] = [];
      for (const entry of addresses) {
        const item = normalizeResolvedAddress(entry);
        if (!item) throw new ToolError('NETWORK_FAILED', 'Could not resolve URL host');
        if (isRestrictedIpAddress(item.address, { allowLoopback: options.allowLoopback })) {
          throw new ToolError(
            'SCOPE_DENIED',
            'URL host resolves to a restricted private or local address',
          );
        }
        validated.push(item);
      }
      return validated;
    })();
    return resolved;
  };

  return (_hostname, lookupOptions, callback) => {
    const cb =
      typeof lookupOptions === 'function'
        ? (lookupOptions as (
            err: NodeJS.ErrnoException | null,
            address?: string | ReadonlyArray<PinnedAddress>,
            family?: number,
          ) => void)
        : (callback as (
            err: NodeJS.ErrnoException | null,
            address?: string | ReadonlyArray<PinnedAddress>,
            family?: number,
          ) => void);
    const all =
      typeof lookupOptions === 'object' && lookupOptions !== null && Boolean(lookupOptions.all);
    void resolveOnce().then(
      (addresses) => {
        if (all) cb(null, addresses);
        else cb(null, addresses[0].address, addresses[0].family);
      },
      (error: unknown) => {
        cb(
          error instanceof Error
            ? error
            : new ToolError('NETWORK_FAILED', 'Could not resolve URL host'),
        );
      },
    );
  };
}

function headerValue(headers: http.IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

type WebResponse = {
  status: number;
  ok: boolean;
  headers: http.IncomingHttpHeaders;
  body: string;
};

/** Shared pinned transport. Callers authorize the URL and handle redirects explicitly. */
export async function requestWeb(
  url: URL,
  options: {
    accept: string;
    method?: 'POST' | 'DELETE';
    body?: string;
    headers?: Record<string, string>;
    contextSignal: AbortSignal;
    timeoutSignal: AbortSignal;
    lookup?: HostLookup;
    allowLoopback?: boolean;
    shouldReadBody?: (status: number, headers: http.IncomingHttpHeaders) => boolean;
  },
): Promise<WebResponse> {
  const signal = AbortSignal.any([options.timeoutSignal, options.contextSignal]);
  if (options.contextSignal.aborted) throw new ToolError('ABORTED', 'Operation cancelled');
  if (options.timeoutSignal.aborted) throw new ToolError('NETWORK_FAILED', 'Request timed out');

  const host = stripZone(bareHost(url.hostname).toLowerCase());
  const ipFamily = isIP(host);
  if (ipFamily === 4 || ipFamily === 6) {
    const allowThisLoopback = options.allowLoopback !== false && isLoopbackAddress(host, ipFamily);
    if (isRestrictedIpAddress(host, { allowLoopback: allowThisLoopback })) {
      throw new ToolError(
        'SCOPE_DENIED',
        'URL host resolves to a restricted private or local address',
      );
    }
  } else if (host === 'localhost' && options.allowLoopback === false) {
    throw new ToolError(
      'SCOPE_DENIED',
      'URL host resolves to a restricted private or local address',
    );
  }

  const allowHostLoopback = host === 'localhost' && options.allowLoopback !== false;
  const pinnedLookup =
    ipFamily === 0
      ? createPinnedLookup(host, signal, {
          lookup: options.lookup,
          allowLoopback: allowHostLoopback,
        })
      : undefined;

  const transport = url.protocol === 'https:' ? https : http;
  const requestOptions: http.RequestOptions & https.RequestOptions = {
    protocol: url.protocol,
    hostname: host,
    port: url.port || undefined,
    path: `${url.pathname}${url.search}`,
    method: options.method ?? 'GET',
    agent: false,
    headers: {
      ...options.headers,
      host: url.host,
      accept: options.accept,
      'accept-encoding': 'identity',
    },
    ...(pinnedLookup ? { lookup: pinnedLookup } : {}),
    ...(url.protocol === 'https:' && ipFamily === 0 ? { servername: host } : {}),
  };

  return new Promise<WebResponse>((resolve, reject) => {
    let settled = false;
    let activeResponse: http.IncomingMessage | undefined;

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    const succeed = (result: WebResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error instanceof ToolError) {
        reject(error);
      } else if (options.contextSignal.aborted) {
        reject(new ToolError('ABORTED', 'Operation cancelled'));
      } else if (options.timeoutSignal.aborted) {
        reject(new ToolError('NETWORK_FAILED', 'Request timed out'));
      } else {
        reject(new ToolError('NETWORK_FAILED', 'Could not reach or read the URL'));
      }
    };
    const onAbort = () => {
      activeResponse?.destroy();
      req.destroy();
      fail(
        options.contextSignal.aborted
          ? new ToolError('ABORTED', 'Operation cancelled')
          : new ToolError('NETWORK_FAILED', 'Request timed out'),
      );
    };

    const req = transport.request(requestOptions, (res) => {
      activeResponse = res;
      const status = res.statusCode ?? 0;
      const ok = status >= 200 && status < 300;
      if (options.shouldReadBody && !options.shouldReadBody(status, res.headers)) {
        res.destroy();
        succeed({ status, ok, headers: res.headers, body: '' });
        return;
      }

      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        bytes += buf.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) {
          res.destroy();
          req.destroy();
          fail(new ToolError('SIZE_LIMIT', 'Web response exceeds 1 MiB'));
          return;
        }
        chunks.push(buf);
      });
      res.on('end', () => {
        succeed({
          status,
          ok,
          headers: res.headers,
          body: Buffer.concat(chunks, bytes).toString('utf8'),
        });
      });
      res.on('error', (error) => fail(error));
      res.on('close', () => {
        if (!settled && !res.complete) {
          fail(new ToolError('NETWORK_FAILED', 'Response stream closed unexpectedly'));
        }
      });
    });

    req.on('error', (error) => fail(error));
    signal.addEventListener('abort', onAbort, { once: true });
    req.end(options.body);
  });
}

function sourceAllowed(url: URL, hosts: ReadonlySet<string>): boolean {
  return (
    ['https:', 'http:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    hosts.has(url.hostname.toLowerCase())
  );
}

function authorizedSources(context: ToolContext): Set<string> {
  if (!context.scope.allowNetwork)
    throw new ToolError('SCOPE_DENIED', 'Network permission is required');
  return new Set(context.scope.allowedHosts.map((host) => host.toLowerCase()));
}

function configuredSearchService(context: ToolContext): URL | undefined {
  const endpoint = context.scope.searchEndpoint;
  if (typeof endpoint === 'string' && isSearchEndpoint(endpoint)) return new URL(endpoint);
}

export async function webRead(
  url: string,
  context: ToolContext,
  options: {
    accept?: string;
    allowedOrigin?: string;
    fullOutput?: boolean;
    lookup?: HostLookup;
    allowLoopback?: boolean;
  } = {},
): Promise<ToolResult> {
  const hosts = authorizedSources(context);
  const searchService = configuredSearchService(context);
  const timeoutSignal = AbortSignal.timeout(WEB_TIMEOUT);
  let current = new URL(url);
  for (let count = 0; count <= 5; count++) {
    if (
      !sourceAllowed(current, hosts) ||
      (options.allowedOrigin &&
        (current.origin !== options.allowedOrigin ||
          current.href.length > MAX_SOURCE_URL ||
          current.href !== redact(current.href)))
    )
      throw new ToolError('SCOPE_DENIED', 'URL host or protocol is not authorized');
    if (context.pinnedWebReadUrls && !context.pinnedWebReadUrls.has(current.href))
      throw new ToolError('SCOPE_DENIED', 'Only pinned source URLs are authorized for this task');
    if (searchService && isSearchServiceUrl(current, searchService))
      throw new ToolError('SCOPE_DENIED', 'Use web_search for the configured search endpoint');

    const response = await requestWeb(current, {
      accept: options.accept ?? 'text/plain,text/html,application/json',
      contextSignal: context.signal,
      timeoutSignal,
      lookup: options.lookup,
      allowLoopback: options.allowLoopback,
      shouldReadBody: (status) => !(status >= 300 && status < 400),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = headerValue(response.headers, 'location');
      if (!location) throw new ToolError('NETWORK_FAILED', 'Redirect has no destination');
      current = new URL(location, current);
      if (options.allowedOrigin) current.hash = '';
      continue;
    }
    const output = redact(response.body);
    const metadata: Record<string, unknown> = { status: response.status };
    if (redact(current.href) === current.href) metadata.url = current.href;
    return {
      ok: response.ok,
      output:
        !options.fullOutput && output.length > MAX_READ_OUTPUT
          ? `${output.slice(0, MAX_READ_OUTPUT)}\n[output truncated]`
          : output,
      metadata,
    };
  }
  throw new ToolError('NETWORK_FAILED', 'Redirect limit exceeded');
}

function boundedField(value: unknown, length: number): string {
  return typeof value === 'string'
    ? redact(value).replace(/\s+/gu, ' ').trim().slice(0, length)
    : '';
}

function sourceResults(body: string, hosts: ReadonlySet<string>, endpoint: URL) {
  let parsed: { results?: unknown } | undefined;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new ToolError('NETWORK_FAILED', 'Search service returned invalid JSON');
  }
  if (!Array.isArray(parsed?.results))
    throw new ToolError('NETWORK_FAILED', 'Search service JSON has no results array');
  const results: { url: string; title: string; snippet: string }[] = [];
  const seen = new Set<string>();
  for (const entry of parsed.results as { url?: unknown; title?: unknown; content?: unknown }[]) {
    if (typeof entry?.url !== 'string' || entry.url.length > MAX_SOURCE_URL) continue;
    const url = URL.parse(entry.url);
    if (!url || !sourceAllowed(url, hosts)) continue;
    if (isSearchServiceUrl(url, endpoint)) continue;
    url.hash = '';
    const href = url.href;
    if (href.length > MAX_SOURCE_URL || seen.has(href) || redact(href) !== href) continue;
    seen.add(href);
    results.push({
      url: href,
      title: boundedField(entry.title, 200),
      snippet: boundedField(entry.content, 500),
    });
    if (results.length === MAX_SEARCH_RESULTS) break;
  }
  return results;
}

function siteScopedQuery(query: string, hosts: ReadonlySet<string>): string {
  const sites = [...hosts]
    .filter((host) => /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(host))
    .map((host) => `site:${host}`);
  if (!sites.length || sites.length !== hosts.size) return query;
  const group = sites.join(' OR ');
  if (group.length > 1024) return query;
  return `${sites.length === 1 ? group : `(${group})`} ${query}`;
}

export async function webSearch(
  rawQuery: string,
  context: ToolContext,
  options: { lookup?: HostLookup; allowLoopback?: boolean } = {},
): Promise<ToolResult> {
  const hosts = authorizedSources(context);
  const url = configuredSearchService(context);
  if (!url)
    throw new ToolError(
      'SCOPE_DENIED',
      'Configure a valid SearXNG search endpoint in the commission',
    );
  if (![...hosts].some(isSourceHostname))
    throw new ToolError('SCOPE_DENIED', 'An authorized source hostname is required');

  const query = rawQuery.trim();
  if (!query || rawQuery.length > MAX_WEB_QUERY)
    throw new ToolError(
      'INVALID_ARGUMENT',
      `Search query must contain 1 to ${MAX_WEB_QUERY} characters`,
    );
  url.searchParams.set('q', siteScopedQuery(query, hosts));
  url.searchParams.set('format', 'json');

  const timeout = AbortSignal.timeout(WEB_TIMEOUT);
  try {
    const response = await requestWeb(url, {
      accept: 'application/json',
      contextSignal: context.signal,
      timeoutSignal: timeout,
      lookup: options.lookup,
      allowLoopback: options.allowLoopback,
      shouldReadBody: (status, headers) =>
        status >= 200 &&
        status < 300 &&
        /^application\/json(?:\s*;|$)/i.test(headerValue(headers, 'content-type') ?? ''),
    });
    const json = /^application\/json(?:\s*;|$)/i.test(
      headerValue(response.headers, 'content-type') ?? '',
    );
    if (!response.ok || !json) {
      if (response.status >= 300 && response.status < 400)
        throw new ToolError('NETWORK_FAILED', 'Search service redirected; configure its final URL');
      if (response.status === 403)
        throw new ToolError(
          'NETWORK_FAILED',
          'Search service returned HTTP 403; check that JSON is enabled and the service permits access',
        );
      if (!response.ok)
        throw new ToolError('NETWORK_FAILED', `Search service returned HTTP ${response.status}`);
      throw new ToolError('NETWORK_FAILED', 'Search service must return JSON');
    }
    const results = sourceResults(response.body, hosts, url);
    return { ok: true, output: JSON.stringify(results), metadata: { resultCount: results.length } };
  } catch (error) {
    if (context.signal.aborted) throw new ToolError('ABORTED', 'Search cancelled');
    if (timeout.aborted) throw new ToolError('NETWORK_FAILED', 'Search service timed out');
    if (error instanceof ToolError) throw error;
    throw new ToolError('NETWORK_FAILED', 'Could not reach or read the search service');
  }
}
