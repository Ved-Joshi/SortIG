import { db } from "@/lib/db";
import { classifyItems, deriveFolderSuggestions } from "@/lib/classifier";
import { buildEnrichedText, buildSummaryText, dedupeScannedItems, mergeSavedItem, sanitizeExtractedText } from "@/lib/normalize";
import {
  agentSuggestionProgressSchema,
  classificationSuggestionSchema,
  enrichmentProgressSchema,
  folderSchema,
  folderSuggestionSchema,
  importJobSchema,
  importSavedResponseSchema,
  savedItemSchema,
  scanSavedPayloadSchema,
  settingsSchema,
  syncJobSchema,
  syncResultSchema,
  type AgentSuggestionProgress,
  type ClassificationSuggestion,
  type DashboardSnapshot,
  type EnrichmentProgress,
  type Folder,
  type FolderSuggestion,
  type ImportJob,
  type ImportSavedResponse,
  type SavedItem,
  type ScanSavedPayload,
  type ScannedSavedItem,
  type Settings,
  type SyncJob,
} from "@/lib/types";

export async function ensureDefaultSettings(): Promise<Settings> {
  const existing = await db.settings.get("main");
  if (existing) {
    return settingsSchema.parse(existing);
  }

  const settings = settingsSchema.parse({ id: "main" });
  await db.settings.put(settings);
  return settings;
}

export async function ensureDefaultEnrichmentProgress(): Promise<EnrichmentProgress> {
  const existing = await db.enrichmentProgress.get("main");
  if (existing) {
    return enrichmentProgressSchema.parse(existing);
  }

  const progress = enrichmentProgressSchema.parse({ id: "main" });
  await db.enrichmentProgress.put(progress);
  return progress;
}

export async function ensureDefaultAgentSuggestionProgress(): Promise<AgentSuggestionProgress> {
  const existing = await db.agentSuggestionProgress.get("main");
  if (existing) {
    return agentSuggestionProgressSchema.parse(existing);
  }

  const progress = agentSuggestionProgressSchema.parse({ id: "main" });
  await db.agentSuggestionProgress.put(progress);
  return progress;
}

function hydrateSuggestion(item: SavedItem, suggestion: ClassificationSuggestion): SavedItem {
  return savedItemSchema.parse({
    ...item,
    status: suggestion.primaryFolderId ? "classified" : item.reviewState === "approved" ? item.status : "new",
    primaryFolderId: item.reviewState === "approved" ? item.primaryFolderId : suggestion.primaryFolderId,
    secondaryFolderIds: item.reviewState === "approved" ? item.secondaryFolderIds : suggestion.secondaryFolderIds,
  });
}

export async function getSnapshot(): Promise<DashboardSnapshot> {
  const [items, folders, suggestions, syncJobs, syncResults, importJobs, enrichmentProgress, agentFolderSuggestions, agentSuggestionProgress, settings] = await Promise.all([
    db.items.orderBy("lastSeenAt").reverse().toArray(),
    db.folders.orderBy("createdAt").reverse().toArray(),
    db.suggestions.orderBy("updatedAt").reverse().toArray(),
    db.syncJobs.orderBy("startedAt").reverse().toArray(),
    db.syncResults.orderBy("lastAttemptAt").reverse().toArray(),
    db.importJobs.orderBy("startedAt").reverse().toArray(),
    ensureDefaultEnrichmentProgress(),
    db.agentFolderSuggestions.orderBy("confidence").reverse().toArray(),
    ensureDefaultAgentSuggestionProgress(),
    ensureDefaultSettings(),
  ]);
  const localFolderSuggestions = deriveFolderSuggestions(items, folders, settings);
  const seenSuggestionNames = new Set<string>();
  const folderSuggestions = [...agentFolderSuggestions, ...localFolderSuggestions].filter((suggestion) => {
    const normalized = suggestion.name.toLowerCase();
    if (seenSuggestionNames.has(normalized)) {
      return false;
    }
    seenSuggestionNames.add(normalized);
    return true;
  });

  return {
    items,
    folders,
    folderSuggestions,
    suggestions,
    syncJobs,
    syncResults,
    importJobs,
    enrichmentProgress,
    agentFolderSuggestions,
    agentSuggestionProgress,
    settings,
    counts: {
      totalItems: items.length,
      pendingReview: suggestions.filter((suggestion) => suggestion.reviewState === "pending").length,
      approved: items.filter((item) => item.reviewState === "approved").length,
      rejected: items.filter((item) => item.reviewState === "rejected").length,
      synced: items.filter((item) => item.status === "synced").length,
      unassigned: items.filter((item) => !item.primaryFolderId).length,
    },
  };
}

export async function updateEnrichmentProgress(
  patch: Partial<EnrichmentProgress> & Pick<EnrichmentProgress, "status">,
): Promise<EnrichmentProgress> {
  const existing = await ensureDefaultEnrichmentProgress();
  const merged = enrichmentProgressSchema.parse({
    ...existing,
    ...patch,
    id: "main",
  });
  await db.enrichmentProgress.put(merged);
  return merged;
}

export async function updateAgentSuggestionProgress(
  patch: Partial<AgentSuggestionProgress> & Pick<AgentSuggestionProgress, "status">,
): Promise<AgentSuggestionProgress> {
  const existing = await ensureDefaultAgentSuggestionProgress();
  const merged = agentSuggestionProgressSchema.parse({
    ...existing,
    ...patch,
    id: "main",
  });
  await db.agentSuggestionProgress.put(merged);
  return merged;
}

export async function replaceAgentFolderSuggestions(suggestions: FolderSuggestion[]): Promise<void> {
  await db.transaction("rw", db.agentFolderSuggestions, async () => {
    await db.agentFolderSuggestions.clear();
    if (suggestions.length > 0) {
      await db.agentFolderSuggestions.bulkPut(suggestions.map((suggestion) => folderSuggestionSchema.parse(suggestion)));
    }
  });
}

export async function createImportJob(): Promise<ImportJob> {
  const job = importJobSchema.parse({
    id: crypto.randomUUID(),
    status: "running",
    startedAt: new Date().toISOString(),
    lastMessage: "Opening Instagram Saved scan.",
  });
  await db.importJobs.put(job);
  return job;
}

export async function updateImportJob(job: ImportJob): Promise<void> {
  await db.importJobs.put(importJobSchema.parse(job));
}

export async function reportImportProgress(jobId: string, patch: Partial<ImportJob>): Promise<void> {
  const existing = await db.importJobs.get(jobId);
  if (!existing) {
    return;
  }
  await updateImportJob({
    ...existing,
    ...patch,
  });
}

export async function importScannedItems(
  scannedInput: ScannedSavedItem[] | ScanSavedPayload,
  importSource: SavedItem["importSource"] = "scan",
): Promise<ImportSavedResponse> {
  const payload = Array.isArray(scannedInput)
    ? scanSavedPayloadSchema.parse({
        items: scannedInput,
        discoveredCount: scannedInput.length,
        scrollCount: 0,
      })
    : scanSavedPayloadSchema.parse(scannedInput);

  const deduped = dedupeScannedItems(payload.items, importSource);
  let importedCount = 0;
  let updatedCount = 0;

  await db.transaction("rw", db.items, async () => {
    for (const incoming of deduped) {
      const existing = await db.items.get(incoming.id);
      const merged = mergeSavedItem(existing, incoming);
      if (!existing) {
        importedCount += 1;
      } else if (JSON.stringify(existing) !== JSON.stringify(merged)) {
        updatedCount += 1;
      }
      await db.items.put(savedItemSchema.parse(merged));
    }
  });

  await runClassification();

  return importSavedResponseSchema.parse({
    scannedCount: payload.discoveredCount,
    dedupedCount: deduped.length,
    importedCount,
    updatedCount,
    warnings:
      deduped.length === 0 ? ["No saved reels or posts were detected in the current import scan."] : [],
  });
}

export async function captureCurrentItem(scannedItem: ScannedSavedItem): Promise<void> {
  await importScannedItems([scannedItem], "auto_capture");
}

export async function applyItemEnrichment(itemId: string, enrichment: Partial<ScannedSavedItem>): Promise<void> {
  const item = await db.items.get(itemId);
  if (!item) {
    throw new Error("Item not found");
  }

  const merged = savedItemSchema.parse({
    ...item,
    subtitleText: sanitizeExtractedText(enrichment.subtitleText) || item.subtitleText,
    ocrText: sanitizeExtractedText(enrichment.ocrText) || item.ocrText,
    audioTranscript: sanitizeExtractedText(enrichment.audioTranscript) || item.audioTranscript,
    enrichedText: buildEnrichedText({
      captionText: item.captionText,
      visibleText: item.visibleText,
      altText: item.altText,
      subtitleText: sanitizeExtractedText(enrichment.subtitleText) || item.subtitleText,
      ocrText: sanitizeExtractedText(enrichment.ocrText) || item.ocrText,
      audioTranscript: sanitizeExtractedText(enrichment.audioTranscript) || item.audioTranscript,
      enrichedText: sanitizeExtractedText(enrichment.enrichedText) || item.enrichedText,
    }),
    summaryText: buildSummaryText({
      summaryText: enrichment.summaryText,
      enrichedText: sanitizeExtractedText(enrichment.enrichedText) || item.enrichedText,
      audioTranscript: sanitizeExtractedText(enrichment.audioTranscript) || item.audioTranscript,
      subtitleText: sanitizeExtractedText(enrichment.subtitleText) || item.subtitleText,
      ocrText: sanitizeExtractedText(enrichment.ocrText) || item.ocrText,
      captionText: item.captionText,
      visibleText: item.visibleText,
      altText: item.altText,
    }),
    enrichmentDiagnostics: Array.from(
      new Set([...(item.enrichmentDiagnostics ?? []), ...(enrichment.enrichmentDiagnostics ?? [])]),
    ),
    enrichmentState:
      enrichment.audioTranscript || enrichment.ocrText || enrichment.subtitleText || enrichment.enrichedText
        ? "complete"
        : enrichment.enrichmentDiagnostics?.length
          ? "failed"
          : item.enrichmentState,
    enrichedAt:
      enrichment.audioTranscript || enrichment.ocrText || enrichment.subtitleText || enrichment.enrichedText
        ? new Date().toISOString()
        : item.enrichedAt,
  });

  await db.items.put(merged);
  await runClassification();
}

export async function runClassification(): Promise<void> {
  const [items, folders, settings] = await Promise.all([
    db.items.toArray(),
    db.folders.toArray(),
    ensureDefaultSettings(),
  ]);

  const suggestions = classifyItems(items, folders, settings);

  await db.transaction("rw", db.suggestions, db.items, async () => {
    for (const suggestion of suggestions) {
      await db.suggestions.put(classificationSuggestionSchema.parse(suggestion));
      const item = await db.items.get(suggestion.itemId);
      if (!item) {
        continue;
      }
      await db.items.put(hydrateSuggestion(item, suggestion));
    }
  });
}

export async function upsertFolder(folder: Partial<Folder> & Pick<Folder, "name">): Promise<Folder> {
  const entry = folderSchema.parse({
    id: folder.id ?? crypto.randomUUID(),
    name: folder.name.trim(),
    description: folder.description ?? "",
    keywords: folder.keywords ?? [],
    examples: folder.examples ?? [],
    isUserCreated: folder.isUserCreated ?? true,
    isApproved: folder.isApproved ?? true,
    instagramCollectionName: folder.instagramCollectionName ?? folder.name.trim(),
    createdAt: folder.createdAt ?? new Date().toISOString(),
  });
  await db.folders.put(entry);
  await runClassification();
  return entry;
}

export async function deleteFolder(folderId: string): Promise<void> {
  await db.transaction("rw", db.folders, db.items, db.suggestions, async () => {
    await db.folders.delete(folderId);
    const affectedItems = await db.items.toArray();
    for (const item of affectedItems) {
      if (
        item.primaryFolderId === folderId ||
        item.secondaryFolderIds.includes(folderId) ||
        item.approvedFolderIds.includes(folderId)
      ) {
        await db.items.put(
          savedItemSchema.parse({
            ...item,
            primaryFolderId: item.primaryFolderId === folderId ? null : item.primaryFolderId,
            secondaryFolderIds: item.secondaryFolderIds.filter((id) => id !== folderId),
            approvedFolderIds: item.approvedFolderIds.filter((id) => id !== folderId),
            reviewState: item.reviewState === "approved" && item.primaryFolderId === folderId ? "pending" : item.reviewState,
            status: item.primaryFolderId === folderId ? "classified" : item.status,
          }),
        );
      }
    }
  });
  await runClassification();
}

async function pushHistory(itemId: string, item: SavedItem, suggestion: ClassificationSuggestion | undefined): Promise<void> {
  await db.history.add({
    id: crypto.randomUUID(),
    itemId,
    previousItem: item,
    previousSuggestion: suggestion ?? null,
    createdAt: new Date().toISOString(),
  });
}

export async function assignItemFolder(itemId: string, folderId: string | null, approve = false): Promise<void> {
  await db.transaction("rw", db.items, db.suggestions, db.history, async () => {
    const [item, suggestion] = await Promise.all([db.items.get(itemId), db.suggestions.get(itemId)]);
    if (!item) {
      throw new Error("Item not found");
    }
    await pushHistory(itemId, item, suggestion);

    const nextItem = savedItemSchema.parse({
      ...item,
      primaryFolderId: folderId,
      approvedFolderIds: folderId ? Array.from(new Set([folderId, ...item.secondaryFolderIds])) : [],
      reviewState: approve ? "approved" : "pending",
      status: approve ? "approved" : folderId ? "classified" : "new",
    });
    await db.items.put(nextItem);

    if (suggestion) {
      await db.suggestions.put(
        classificationSuggestionSchema.parse({
          ...suggestion,
          primaryFolderId: folderId,
          reviewState: approve ? "approved" : "pending",
          updatedAt: new Date().toISOString(),
        }),
      );
    }
  });
}

export async function approveSuggestion(itemId: string, folderId?: string): Promise<void> {
  await assignItemFolder(itemId, folderId ?? (await db.suggestions.get(itemId))?.primaryFolderId ?? null, true);
}

export async function bulkApproveSuggestions(itemIds: string[], folderId?: string): Promise<void> {
  for (const itemId of itemIds) {
    await approveSuggestion(itemId, folderId);
  }
}

export async function rejectSuggestion(itemId: string): Promise<void> {
  await db.transaction("rw", db.items, db.suggestions, db.history, async () => {
    const [item, suggestion] = await Promise.all([db.items.get(itemId), db.suggestions.get(itemId)]);
    if (!item) {
      throw new Error("Item not found");
    }
    await pushHistory(itemId, item, suggestion);

    await db.items.put(
      savedItemSchema.parse({
        ...item,
        reviewState: "rejected",
        status: "rejected",
        primaryFolderId: null,
        secondaryFolderIds: [],
        approvedFolderIds: [],
      }),
    );

    if (suggestion) {
      await db.suggestions.put(
        classificationSuggestionSchema.parse({
          ...suggestion,
          primaryFolderId: null,
          secondaryFolderIds: [],
          reviewState: "rejected",
          updatedAt: new Date().toISOString(),
        }),
      );
    }
  });
}

export async function bulkRejectSuggestions(itemIds: string[]): Promise<void> {
  for (const itemId of itemIds) {
    await rejectSuggestion(itemId);
  }
}

export async function approveProposedFolder(itemId: string, folderName: string): Promise<Folder> {
  const folder = await upsertFolder({
    name: folderName,
    description: `Proposed from saved reel import on ${new Date().toLocaleDateString()}.`,
    keywords: [folderName],
    examples: [],
  });
  await approveSuggestion(itemId, folder.id);
  return folder;
}

export async function undoReview(): Promise<boolean> {
  const lastEntry = await db.history.orderBy("createdAt").last();
  if (!lastEntry) {
    return false;
  }

  await db.transaction("rw", db.items, db.suggestions, db.history, async () => {
    await db.items.put(lastEntry.previousItem);
    if (lastEntry.previousSuggestion) {
      await db.suggestions.put(lastEntry.previousSuggestion);
    }
    await db.history.delete(lastEntry.id);
  });

  return true;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const existing = await ensureDefaultSettings();
  const merged = settingsSchema.parse({
    ...existing,
    ...patch,
    id: "main",
  });
  await db.settings.put(merged);
  await runClassification();
  return merged;
}

export async function createSyncJob(mode: SyncJob["mode"], totalItems: number): Promise<SyncJob> {
  const job = syncJobSchema.parse({
    id: crypto.randomUUID(),
    mode,
    status: "running",
    startedAt: new Date().toISOString(),
    totalItems,
    processedItems: 0,
    failedItems: 0,
    lastMessage: "Preparing sync job.",
  });
  await db.syncJobs.put(job);
  return job;
}

export async function updateSyncJob(job: SyncJob): Promise<void> {
  await db.syncJobs.put(syncJobSchema.parse(job));
}

export async function putSyncResult(input: Parameters<typeof syncResultSchema.parse>[0]): Promise<void> {
  await db.syncResults.put(syncResultSchema.parse(input));
}

export async function exportData(): Promise<string> {
  const snapshot = await getSnapshot();
  return JSON.stringify(snapshot, null, 2);
}

export async function importData(payload: string): Promise<void> {
  const parsed = JSON.parse(payload) as DashboardSnapshot;
  const settings = settingsSchema.parse(parsed.settings);
  const enrichmentProgress = enrichmentProgressSchema.parse(parsed.enrichmentProgress ?? { id: "main" });
  const agentSuggestionProgress = agentSuggestionProgressSchema.parse(parsed.agentSuggestionProgress ?? { id: "main" });
  await db.transaction(
    "rw",
    [
      db.items,
      db.folders,
      db.suggestions,
      db.syncJobs,
      db.syncResults,
      db.importJobs,
      db.enrichmentProgress,
      db.agentFolderSuggestions,
      db.agentSuggestionProgress,
      db.settings,
    ],
    async () => {
      await db.items.bulkPut(parsed.items.map((item) => savedItemSchema.parse(item)));
      await db.folders.bulkPut(parsed.folders.map((folder) => folderSchema.parse(folder)));
      await db.suggestions.bulkPut(parsed.suggestions.map((suggestion) => classificationSuggestionSchema.parse(suggestion)));
      await db.syncJobs.bulkPut(parsed.syncJobs.map((job) => syncJobSchema.parse(job)));
      await db.syncResults.bulkPut(parsed.syncResults.map((result) => syncResultSchema.parse(result)));
      await db.importJobs.bulkPut((parsed.importJobs ?? []).map((job) => importJobSchema.parse(job)));
      await db.enrichmentProgress.put(enrichmentProgress);
      await db.agentFolderSuggestions.bulkPut((parsed.agentFolderSuggestions ?? []).map((suggestion) => folderSuggestionSchema.parse(suggestion)));
      await db.agentSuggestionProgress.put(agentSuggestionProgress);
      await db.settings.put(settings);
    },
  );
}
