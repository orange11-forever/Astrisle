import { z } from 'zod';
import { isSearchEndpoint, isSourceHostname } from './web-research';
import { canUseLearnMcp } from './learn-mcp';

export const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const projectNoteRefSchema = z.strictObject({
  id: identifier,
  version: z.number().int().positive(),
});
export const projectNoteSelectionSchema = z
  .array(projectNoteRefSchema)
  .max(5)
  .refine(
    (notes) => new Set(notes.map((note) => note.id)).size === notes.length,
    'Each project note can be selected only once',
  );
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
    microsoftLearnMcp: bool.optional(),
    allowedHosts: z
      .array(z.string().max(255).refine(isSourceHostname, 'Invalid source hostname'))
      .max(100),
    searchEndpoint: z
      .string()
      .refine(isSearchEndpoint, 'Invalid SearXNG search endpoint')
      .optional(),
  })
  .strict()
  .refine((scope) => !scope.microsoftLearnMcp || canUseLearnMcp(scope), {
    path: ['microsoftLearnMcp'],
    message:
      'Microsoft Learn MCP requires network permission and the exact host learn.microsoft.com',
  })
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
    projectNotes: projectNoteSelectionSchema.optional(),
    leadAgentId: identifier.optional(),
    goal: z.string().trim().min(1).max(32000),
    criteria: z.array(z.string().min(1).max(2000)).min(1).max(100),
    scope,
    budget: budgetSchema,
    planningMode: z.enum(['auto', 'review_first']),
    gitDeliveryRequested: z.boolean().optional(),
  })
  .strict();
