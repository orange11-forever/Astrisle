import { z } from 'zod';
import type { CommandResult } from './index';
import { identifier, projectNoteRefSchema } from './submission';

const sourceSchema = z.strictObject({
  commissionId: identifier,
  revision: z.number().int().positive(),
  kind: z.enum(['commission', 'plan', 'review', 'acceptance']),
  id: identifier,
});
const sourceInput = {
  requestId: identifier,
  workspaceId: identifier,
  source: sourceSchema,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
};
export const projectNoteDraftSchema = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s)),
  body: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .refine((s) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(s)),
});
export const saveProjectNoteSchema = z.strictObject({
  ...sourceInput,
  ...projectNoteDraftSchema.shape,
  expected: projectNoteRefSchema.optional(),
});
export const changeProjectNoteSchema = z.strictObject({
  requestId: identifier,
  workspaceId: identifier,
  note: projectNoteRefSchema,
  action: z.enum(['revoke', 'delete']),
});
export const draftProjectNoteSchema = z.strictObject({
  ...sourceInput,
  provider: z.strictObject({
    kind: z.enum(['openai-compatible', 'openai-responses', 'anthropic', 'gemini']),
    baseUrl: z.string().min(1).max(4096),
    model: z.string().trim().min(1).max(256),
  }),
});

export type ProjectNoteRef = z.infer<typeof projectNoteRefSchema>;
export type ProjectNoteSource = z.infer<typeof sourceSchema>;
export type ProjectNoteDraft = z.infer<typeof projectNoteDraftSchema>;
export type SaveProjectNoteInput = z.infer<typeof saveProjectNoteSchema>;
export type ChangeProjectNoteInput = z.infer<typeof changeProjectNoteSchema>;
export type DraftProjectNoteInput = z.infer<typeof draftProjectNoteSchema>;
export interface ProjectNoteSourcePreview {
  source: ProjectNoteSource;
  sourceHash: string;
  label: string;
  /** Exact user content of an optional, explicitly requested model draft. */
  excerpt: string;
}
export interface ProjectNote extends ProjectNoteRef, ProjectNoteDraft {
  workspaceId: string;
  source: ProjectNoteSource;
  sourceHash: string;
  sourceLabel: string;
  createdAt: string;
  updatedAt: string;
  status: 'active' | 'revoked' | 'stale';
}
export interface ProjectNoteResult extends CommandResult {
  note?: ProjectNoteRef;
}
export interface ProjectNoteAPI {
  listProjectNotes(workspaceId: string): Promise<ProjectNote[]>;
  getProjectNoteSources(commissionId: string): Promise<ProjectNoteSourcePreview[]>;
  saveProjectNote(input: SaveProjectNoteInput): Promise<ProjectNoteResult>;
  changeProjectNote(input: ChangeProjectNoteInput): Promise<ProjectNoteResult>;
  draftProjectNote(input: DraftProjectNoteInput): Promise<ProjectNoteDraft>;
}
