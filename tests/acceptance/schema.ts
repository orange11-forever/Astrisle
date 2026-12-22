import { z } from 'zod';
import type { ProjectSnapshot } from '../../packages/contracts/src/index';

export const relativePath = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (value) =>
      !/[\\:\x00-\x1f]/.test(value) &&
      value.split('/').every((part) => part && part !== '.' && part !== '..'),
    'Expected a relative path without traversal',
  );
const assertion = z
  .object({
    at: z.array(z.union([z.string(), z.number().int().nonnegative()])).max(20),
    equals: z.unknown(),
  })
  .strict();
export const checkSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), path: relativePath, equals: z.string().max(65536) }).strict(),
  z.object({ kind: z.literal('json'), path: relativePath, equals: z.unknown() }).strict(),
  z
    .object({
      kind: z.literal('node'),
      path: relativePath,
      input: z.string().max(65536).default(''),
      json: z.unknown(),
      exitCode: z.number().int().min(0).max(255).default(0),
    })
    .strict(),
  z
    .object({
      // Older scenario files called this read-only structural check "office".
      kind: z.enum(['delivery', 'office']),
      path: relativePath,
      assertions: z.array(assertion).min(1).max(100),
      sums: z
        .array(z.object({ sheet: z.string(), range: z.string(), sum: z.number() }).strict())
        .max(100)
        .default([]),
    })
    .strict(),
]);
const renderHandoffSchema = z
  .object({
    path: relativePath,
    source: relativePath,
    // The primary source is always required, along with any additional declared inputs.
    pinnedSources: z.array(relativePath).min(1).max(50).optional(),
  })
  .strict()
  .refine(
    ({ path, source }) => path.toLowerCase() !== source.toLowerCase(),
    'Render output must differ from its source',
  );
export type RenderHandoff = z.infer<typeof renderHandoffSchema>;
export const scenarioSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    title: z.string().min(1).max(200),
    seed: z.record(relativePath, z.string().max(65536)).default({}),
    stages: z
      .array(
        z
          .object({
            goal: z.string().min(1).max(32000),
            criteria: z.array(z.string().min(1).max(2000)).min(1).max(30),
            checks: z.array(checkSchema).min(1).max(50),
            requirePeerCorrection: z.boolean().optional(),
            preserveFromPrevious: z.array(relativePath).min(1).max(50).optional(),
            renderHandoffs: z
              .array(renderHandoffSchema)
              .min(1)
              .max(50)
              .refine(
                (handoffs) =>
                  new Set(handoffs.map(({ path }) => path.toLowerCase())).size === handoffs.length,
                'Each render output path must be unique',
              )
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(5),
  })
  .strict()
  .refine((s) => !s.stages[0]?.preserveFromPrevious, {
    path: ['stages', 0, 'preserveFromPrevious'],
    message: 'The first stage has no previous export to preserve',
  })
  .refine((s) => Object.keys(s.seed).length <= 100, 'Too many input files');
export type AcceptanceScenario = z.infer<typeof scenarioSchema>;
export type DeliverableCheck = z.infer<typeof checkSchema>;
export type CheckRecord = { name: string; status: 'passed' | 'failed'; detail: string };
export type AcceptanceStatus = 'passed' | 'failed' | 'blocked' | 'cancelled' | 'not_run';
export interface StageReport {
  goal: string;
  status: AcceptanceStatus;
  checks: CheckRecord[];
  snapshot?: ProjectSnapshot;
  exportHashes?: Record<string, string>;
}
export interface AcceptanceReport {
  schemaVersion: 1;
  scenarioId: string;
  title: string;
  mode: 'live' | 'scripted';
  directory: string;
  startedAt: string;
  runnerSha256?: string;
  finishedAt?: string;
  status: AcceptanceStatus;
  reason: string;
  provider: { kind: string; baseUrl: string; model: string } | null;
  inputHashes: Record<string, string>;
  stages: StageReport[];
  interventions: number;
  limits: { maxSteps: number; maxMinutes: number; maxRework: number; timeoutMs: number };
  limitations: string[];
}
