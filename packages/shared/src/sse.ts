import { z } from 'zod';
import { CitationSchema, RepoStatusSchema } from './schemas.js';

export const RepoProgressEventSchema = z.object({
  repoId: z.string().min(1),
  status: RepoStatusSchema,
  stageMessage: z.string(),
  progressPercent: z.number().min(0).max(100),
  errorMessage: z.string().optional(),
  totalFiles: z.number().int().nonnegative().optional(),
  totalChunks: z.number().int().nonnegative().optional(),
  timestamp: z.string(),
});
export type RepoProgressEvent = z.infer<typeof RepoProgressEventSchema>;

export const ChatToolCallEventSchema = z.object({
  type: z.literal('tool_call'),
  sessionId: z.string().min(1),
  toolName: z.enum(['readFile', 'listFiles']),
  args: z.record(z.unknown()),
  status: z.enum(['started', 'completed']),
});
export type ChatToolCallEvent = z.infer<typeof ChatToolCallEventSchema>;

export const ChatCitationEventSchema = z.object({
  type: z.literal('citation'),
  sessionId: z.string().min(1),
  citations: z.array(CitationSchema),
});
export type ChatCitationEvent = z.infer<typeof ChatCitationEventSchema>;

export const ChatTokenEventSchema = z.object({
  type: z.literal('token'),
  sessionId: z.string().min(1),
  token: z.string(),
});
export type ChatTokenEvent = z.infer<typeof ChatTokenEventSchema>;

export const ChatDoneEventSchema = z.object({
  type: z.literal('done'),
  sessionId: z.string().min(1),
  messageId: z.string().min(1),
  content: z.string(),
  citations: z.array(CitationSchema),
});
export type ChatDoneEvent = z.infer<typeof ChatDoneEventSchema>;

export const ChatErrorEventSchema = z.object({
  type: z.literal('error'),
  sessionId: z.string().min(1),
  error: z.string(),
});
export type ChatErrorEvent = z.infer<typeof ChatErrorEventSchema>;

export const ChatSseEventSchema = z.discriminatedUnion('type', [
  ChatTokenEventSchema,
  ChatToolCallEventSchema,
  ChatCitationEventSchema,
  ChatDoneEventSchema,
  ChatErrorEventSchema,
]);
export type ChatSseEvent = z.infer<typeof ChatSseEventSchema>;
