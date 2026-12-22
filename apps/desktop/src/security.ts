import { extname } from 'node:path';
import { z } from 'zod';
import { identifier, type ProviderInput } from '@astrisle/contracts';

export const islandViewSchema = z.strictObject({
  workspaceId: identifier,
  weatherMode: z.enum(['clear', 'auto', 'rain', 'clearing']),
  generation: z.uuid(),
});

export const lifeSettingsSchema = z.strictObject({
  requestId: identifier,
  expectedRevision: z.number().int().nonnegative(),
  enabled: z.boolean(),
  dailyLimit: z.number().int().min(0).max(10),
});

const forgetLifeBase = {
  requestId: identifier,
  workspaceId: identifier,
  expectedMemoryEpoch: z.number().int().nonnegative(),
};
export const forgetLifeSchema = z.discriminatedUnion('scope', [
  z.strictObject({ ...forgetLifeBase, scope: z.literal('event'), eventId: identifier }),
  z.strictObject({ ...forgetLifeBase, scope: z.literal('island') }),
]);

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
