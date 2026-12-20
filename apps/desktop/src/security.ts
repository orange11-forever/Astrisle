import { extname } from 'node:path';
import { z } from 'zod';
import { isSearchEndpoint, isSourceHostname, type ProviderInput } from '@astrisle/contracts';

export const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const bool = z.boolean();
export const budgetSchema = z
  .object({
    maxSteps: z.number().int().min(1).max(10000),
    maxMinutes: z.number().min(1).max(1440),
    maxRework: z.number().int().min(0).max(20),
  })
  .strict();
const scope = z
  .object({
    readRoots: z.array(z.string().max(4096)).max(64),
    writeRoots: z.array(z.string().max(4096)).max(64),
    allowProcess: bool,
    allowNetwork: bool,
    allowedHosts: z
      .array(z.string().max(255).refine(isSourceHostname, 'Invalid source hostname'))
      .max(100),
    searchEndpoint: z
      .string()
      .refine(isSearchEndpoint, 'Invalid SearXNG search endpoint')
      .optional(),
  })
  .strict()
  .refine(
    ({ searchEndpoint, allowNetwork, allowedHosts }) =>
      !searchEndpoint ||
      (allowNetwork && allowedHosts.length > 0 && allowedHosts.every(isSourceHostname)),
    {
      path: ['searchEndpoint'],
      message: 'A search endpoint requires network permission and valid source hostnames',
    },
  );
export const submitSchema = z
  .object({
    requestId: identifier,
    workspaceId: identifier,
    leadAgentId: identifier.optional(),
    goal: z.string().trim().min(1).max(32000),
    criteria: z.array(z.string().min(1).max(2000)).min(1).max(100),
    scope,
    budget: budgetSchema,
    planningMode: z.enum(['auto', 'review_first']),
    gitDeliveryRequested: z.boolean().optional(),
  })
  .strict();

const providerSchema = z
  .object({
    kind: z.enum(['openai-compatible', 'openai-responses', 'anthropic', 'gemini']),
    baseUrl: z.string().trim().min(1).max(2048),
    model: z.string().trim().min(1, '请填写模型名称').max(200),
    apiKey: z.string().max(8192).optional(),
  })
  .strict();

export function validateProvider(input: unknown): ProviderInput {
  const value = providerSchema.parse(input);
  const url = new URL(value.baseUrl);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Error('模型地址必须使用 HTTPS，本机模型可使用 HTTP');
  if (url.username || url.password || url.search || url.hash)
    throw new Error('模型地址不能包含凭据、查询参数或片段');
  return { ...value, baseUrl: value.baseUrl.replace(/\/+$/, '') };
}

export function isTrustedSender(actual: string, expected: string, mainFrame: boolean): boolean {
  if (!mainFrame) return false;
  try {
    const a = new URL(actual);
    const b = new URL(expected);
    a.hash = '';
    b.hash = '';
    return a.href === b.href;
  } catch {
    return false;
  }
}

export function contentSecurityPolicy(devOrigin?: string): string {
  if (devOrigin && devOrigin !== 'http://127.0.0.1:5173')
    throw new Error('Unsupported development origin');
  const dev = devOrigin === 'http://127.0.0.1:5173';
  return [
    "default-src 'self'",
    dev ? "script-src 'self' 'unsafe-inline' http://127.0.0.1:5173" : "script-src 'self'",
    dev
      ? "style-src 'self' 'unsafe-inline' http://127.0.0.1:5173"
      : "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    dev
      ? "connect-src 'self' data: blob: http://127.0.0.1:5173 ws://127.0.0.1:5173"
      : "connect-src 'self' data: blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "form-action 'none'",
  ].join('; ');
}

export function canOpenExternally(path: string): boolean {
  return new Set([
    '.docx',
    '.xlsx',
    '.pptx',
    '.pdf',
    '.txt',
    '.md',
    '.csv',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
  ]).has(extname(path).toLowerCase());
}
