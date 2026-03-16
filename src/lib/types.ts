import { z } from "zod";

export const itemStatusSchema = z.enum([
  "new",
  "classified",
  "approved",
  "rejected",
  "synced",
  "error",
]);

export const reviewStateSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "skipped",
]);

export const syncJobStatusSchema = z.enum([
  "idle",
  "running",
  "completed",
  "partial_failure",
  "failed",
]);

export const syncResultStatusSchema = z.enum([
  "pending",
  "synced",
  "failed",
  "skipped",
]);

export const importJobStatusSchema = z.enum([
  "idle",
  "running",
  "completed",
  "failed",
]);

export const enrichmentJobStatusSchema = z.enum([
  "idle",
  "running",
  "completed",
  "failed",
]);

export const savedItemSchema = z.object({
  id: z.string(),
  canonicalUrl: z.string().url(),
  shortcode: z.string(),
  mediaType: z.enum(["reel", "post", "unknown"]),
  creatorHandle: z.string().default(""),
  captionText: z.string().default(""),
  hashtags: z.array(z.string()).default([]),
  thumbnailUrl: z.string().default(""),
  savedAt: z.string().nullable().optional(),
  importSource: z.enum(["scan", "manual_import", "auto_capture"]).default("scan"),
  ingestVersion: z.number().default(2),
  status: itemStatusSchema.default("new"),
  primaryFolderId: z.string().nullable().default(null),
  secondaryFolderIds: z.array(z.string()).default([]),
  approvedFolderIds: z.array(z.string()).default([]),
  reviewState: reviewStateSchema.default("pending"),
  visibleText: z.string().default(""),
  altText: z.string().default(""),
  subtitleText: z.string().default(""),
  ocrText: z.string().default(""),
  audioTranscript: z.string().default(""),
  enrichedText: z.string().default(""),
  summaryText: z.string().default(""),
  enrichmentDiagnostics: z.array(z.string()).default([]),
  enrichmentState: z.enum(["pending", "complete", "partial", "failed"]).default("pending"),
  enrichedAt: z.string().nullable().default(null),
  languageHints: z.array(z.string()).default([]),
  diagnostics: z.array(z.string()).default([]),
  lastSeenAt: z.string(),
  lastImportedAt: z.string(),
});

export const folderSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string().default(""),
  keywords: z.array(z.string()).default([]),
  examples: z.array(z.string()).default([]),
  isUserCreated: z.boolean().default(true),
  isApproved: z.boolean().default(true),
  instagramCollectionName: z.string().nullable().default(null),
  createdAt: z.string(),
});

export const folderSuggestionSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  keywords: z.array(z.string()).default([]),
  sampleItemIds: z.array(z.string()).default([]),
  supportingItemCount: z.number().int().nonnegative(),
  confidence: z.number().min(0).max(1),
  source: z.enum(["hashtag", "phrase", "creator", "hybrid", "agent"]).default("hybrid"),
});

export const classificationSuggestionSchema = z.object({
  itemId: z.string(),
  primaryFolderId: z.string().nullable().default(null),
  secondaryFolderIds: z.array(z.string()).default([]),
  proposedNewFolders: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1),
  reasons: z.array(z.string()).default([]),
  competingFolderIds: z.array(z.string()).default([]),
  modelVersion: z.string(),
  reviewState: reviewStateSchema.default("pending"),
  updatedAt: z.string(),
});

export const syncJobSchema = z.object({
  id: z.string(),
  mode: z.enum(["approved_only", "retry_failed"]).default("approved_only"),
  status: syncJobStatusSchema.default("idle"),
  startedAt: z.string(),
  completedAt: z.string().nullable().default(null),
  totalItems: z.number().int().nonnegative(),
  processedItems: z.number().int().nonnegative(),
  failedItems: z.number().int().nonnegative(),
  currentItemId: z.string().nullable().default(null),
  currentCollectionName: z.string().nullable().default(null),
  lastMessage: z.string().nullable().default(null),
  failureReason: z.string().nullable().default(null),
});

export const syncResultSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  itemId: z.string(),
  folderId: z.string(),
  instagramCollectionName: z.string(),
  status: syncResultStatusSchema.default("pending"),
  attempts: z.number().int().positive().default(1),
  lastAttemptAt: z.string().nullable().default(null),
  lastError: z.string().nullable().default(null),
});

export const importJobSchema = z.object({
  id: z.string(),
  status: importJobStatusSchema.default("idle"),
  startedAt: z.string(),
  completedAt: z.string().nullable().default(null),
  discoveredCount: z.number().int().nonnegative().default(0),
  dedupedCount: z.number().int().nonnegative().default(0),
  importedCount: z.number().int().nonnegative().default(0),
  updatedCount: z.number().int().nonnegative().default(0),
  scrollCount: z.number().int().nonnegative().default(0),
  lastMessage: z.string().default("Waiting to start import."),
  warnings: z.array(z.string()).default([]),
  failureReason: z.string().nullable().default(null),
});

export const enrichmentProgressSchema = z.object({
  id: z.literal("main"),
  status: enrichmentJobStatusSchema.default("idle"),
  startedAt: z.string().nullable().default(null),
  completedAt: z.string().nullable().default(null),
  totalItems: z.number().int().nonnegative().default(0),
  processedItems: z.number().int().nonnegative().default(0),
  failedItems: z.number().int().nonnegative().default(0),
  pendingItems: z.number().int().nonnegative().default(0),
  currentItemId: z.string().nullable().default(null),
  lastMessage: z.string().default("Background enrichment is idle."),
  failureReason: z.string().nullable().default(null),
});

export const agentSuggestionProgressSchema = z.object({
  id: z.literal("main"),
  status: z.enum(["idle", "running", "completed", "failed"]).default("idle"),
  startedAt: z.string().nullable().default(null),
  completedAt: z.string().nullable().default(null),
  generatedCount: z.number().int().nonnegative().default(0),
  candidateCount: z.number().int().nonnegative().default(0),
  lastMessage: z.string().default("AI folder suggestions are idle."),
  failureReason: z.string().nullable().default(null),
});

export const settingsSchema = z.object({
  id: z.literal("main"),
  minConfidence: z.number().min(0).max(1).default(0.55),
  maxProposedFolders: z.number().int().positive().default(2),
  syncDelayMs: z.number().int().nonnegative().default(1200),
  maxImportScrolls: z.number().int().positive().default(60),
  scanPauseMs: z.number().int().positive().default(700),
  importIdleRounds: z.number().int().positive().default(3),
  maxSyncAttempts: z.number().int().positive().default(3),
  autoCaptureSaved: z.boolean().default(true),
  personalServiceUrl: z.string().default("http://127.0.0.1:4318"),
  autoSyncToPersonalService: z.boolean().default(true),
  autoRefreshPersonalCategories: z.boolean().default(true),
  ragQueryLimit: z.number().int().positive().default(8),
  aiProviderEnabled: z.boolean().default(false),
  aiProviderConfigured: z.boolean().default(false),
  aiProviderModel: z.string().default("gpt-4o-mini"),
  aiSuggestionAutoRun: z.boolean().default(true),
  aiSuggestionMaxClusters: z.number().int().positive().default(6),
});

export const reviewHistorySchema = z.object({
  id: z.string(),
  itemId: z.string(),
  previousItem: savedItemSchema,
  previousSuggestion: classificationSuggestionSchema.nullable(),
  createdAt: z.string(),
});

export const scannedSavedItemSchema = z.object({
  canonicalUrl: z.string().url(),
  mediaType: z.enum(["reel", "post", "unknown"]).default("unknown"),
  creatorHandle: z.string().default(""),
  captionText: z.string().default(""),
  hashtags: z.array(z.string()).default([]),
  thumbnailUrl: z.string().default(""),
  visibleText: z.string().default(""),
  altText: z.string().default(""),
  subtitleText: z.string().default(""),
  ocrText: z.string().default(""),
  audioTranscript: z.string().default(""),
  enrichedText: z.string().default(""),
  summaryText: z.string().default(""),
  enrichmentDiagnostics: z.array(z.string()).default([]),
  languageHints: z.array(z.string()).default([]),
  diagnostics: z.array(z.string()).default([]),
});

export const scanSavedPayloadSchema = z.object({
  items: z.array(scannedSavedItemSchema),
  discoveredCount: z.number().int().nonnegative(),
  scrollCount: z.number().int().nonnegative(),
});

export const importSavedResponseSchema = z.object({
  scannedCount: z.number().int().nonnegative(),
  dedupedCount: z.number().int().nonnegative(),
  importedCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  warnings: z.array(z.string()).default([]),
});

export type SavedItem = z.infer<typeof savedItemSchema>;
export type Folder = z.infer<typeof folderSchema>;
export type FolderSuggestion = z.infer<typeof folderSuggestionSchema>;
export type ClassificationSuggestion = z.infer<typeof classificationSuggestionSchema>;
export type SyncJob = z.infer<typeof syncJobSchema>;
export type SyncResult = z.infer<typeof syncResultSchema>;
export type ImportJob = z.infer<typeof importJobSchema>;
export type EnrichmentProgress = z.infer<typeof enrichmentProgressSchema>;
export type AgentSuggestionProgress = z.infer<typeof agentSuggestionProgressSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export type ReviewHistoryEntry = z.infer<typeof reviewHistorySchema>;
export type ScannedSavedItem = z.infer<typeof scannedSavedItemSchema>;
export type ScanSavedPayload = z.infer<typeof scanSavedPayloadSchema>;
export type ImportSavedResponse = z.infer<typeof importSavedResponseSchema>;

export type DashboardSnapshot = {
  items: SavedItem[];
  folders: Folder[];
  folderSuggestions: FolderSuggestion[];
  suggestions: ClassificationSuggestion[];
  syncJobs: SyncJob[];
  syncResults: SyncResult[];
  importJobs: ImportJob[];
  enrichmentProgress: EnrichmentProgress;
  agentFolderSuggestions: FolderSuggestion[];
  agentSuggestionProgress: AgentSuggestionProgress;
  settings: Settings;
  counts: {
    totalItems: number;
    pendingReview: number;
    approved: number;
    rejected: number;
    synced: number;
    unassigned: number;
  };
};
