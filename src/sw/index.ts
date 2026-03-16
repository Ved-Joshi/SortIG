import type { ContentRequest, RuntimeRequest, RuntimeResponse } from "@/lib/messages";
import { generateProviderFolderSuggestions } from "@/lib/agent";
import {
  applyItemEnrichment,
  approveProposedFolder,
  approveSuggestion,
  assignItemFolder,
  bulkApproveSuggestions,
  bulkRejectSuggestions,
  captureCurrentItem,
  createImportJob,
  createSyncJob,
  deleteFolder,
  ensureDefaultSettings,
  exportData,
  getSnapshot,
  importData,
  importScannedItems,
  putSyncResult,
  rejectSuggestion,
  replaceAgentFolderSuggestions,
  reportImportProgress,
  runClassification,
  saveSettings,
  undoReview,
  updateAgentSuggestionProgress,
  updateEnrichmentProgress,
  updateImportJob,
  updateSyncJob,
  upsertFolder,
} from "@/lib/store";
import { db } from "@/lib/db";
import {
  fetchPersonalServiceSnapshot,
  importItemsToPersonalService,
  rebuildPersonalServiceIndex,
  refreshPersonalServiceCategories,
  searchPersonalService,
} from "@/lib/personalService";
import { scanSavedPayloadSchema } from "@/lib/types";

const ENRICHMENT_ALARM = "sortig-enrichment";
const AGENT_SUGGESTION_ALARM = "sortig-agent-folder-suggestions";
const ENRICHMENT_BATCH_SIZE = 4;
let enrichmentInFlight = false;
let agentSuggestionsInFlight = false;

async function getInstagramTabId(explicitTabId?: number): Promise<number> {
  if (explicitTabId) {
    return explicitTabId;
  }

  const [activeTab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
    url: ["https://www.instagram.com/*"],
  });

  if (!activeTab?.id) {
    throw new Error("Open an Instagram tab in Chrome before running this action.");
  }

  return activeTab.id;
}

async function sendToContent<T>(tabId: number, message: ContentRequest): Promise<T> {
  return (await chrome.tabs.sendMessage(tabId, message)) as T;
}

async function sendToContentWithRetry<T>(tabId: number, message: ContentRequest, attempts = 6): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await sendToContent<T>(tabId, message);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => globalThis.setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not reach the content script.");
}

async function waitForTabComplete(tabId: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("Timed out waiting for Instagram to finish loading."));
    }, 15_000);

    const listener = (updatedTabId: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (updatedTabId === tabId && info.status === "complete") {
        globalThis.clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function handleStartImport(tabId?: number): Promise<RuntimeResponse> {
  const [targetTabId, settings] = await Promise.all([getInstagramTabId(tabId), ensureDefaultSettings()]);
  const job = await createImportJob();

  try {
    const response = (await sendToContent<{
      ok: boolean;
      payload?: unknown;
      warnings?: string[];
      error?: string;
    }>(targetTabId, {
      type: "SCAN_SAVED",
      jobId: job.id,
      maxScrolls: settings.maxImportScrolls,
      pauseMs: settings.scanPauseMs,
      idleRounds: settings.importIdleRounds,
    })) as {
      ok: boolean;
      payload?: unknown;
      warnings?: string[];
      error?: string;
    };

    if (!response.ok) {
      throw new Error(response.error ?? "Failed to scan Instagram's Saved page.");
    }

    const payload = scanSavedPayloadSchema.parse(response.payload);
    const result = await importScannedItems(payload);
    const completedJob = {
      ...job,
      status: "completed" as const,
      completedAt: new Date().toISOString(),
      discoveredCount: result.scannedCount,
      dedupedCount: result.dedupedCount,
      importedCount: result.importedCount,
      updatedCount: result.updatedCount,
      scrollCount: payload.scrollCount,
      warnings: [...result.warnings, ...(response.warnings ?? [])],
      lastMessage: `Imported ${result.importedCount} new items and refreshed ${result.updatedCount}.`,
    };
    await updateImportJob(completedJob);
    void queueAutomaticEnrichment("post-import");
    void queueAgentFolderSuggestions("post-import");
    if (settings.autoSyncToPersonalService) {
      void syncItemsToPersonalService(undefined, settings.autoRefreshPersonalCategories);
    }

    return {
      ok: true,
      result: {
        ...result,
        warnings: completedJob.warnings,
      },
    };
  } catch (error) {
    await updateImportJob({
      ...job,
      status: "failed",
      completedAt: new Date().toISOString(),
      failureReason: error instanceof Error ? error.message : "Unknown import error",
      lastMessage: "Import failed.",
    });
    return { ok: false, error: error instanceof Error ? error.message : "Import failed." };
  }
}

async function getPendingEnrichmentCandidates(limit = ENRICHMENT_BATCH_SIZE, itemIds?: string[]) {
  const snapshot = await getSnapshot();
  const filtered = itemIds?.length
    ? snapshot.items.filter((item) => itemIds.includes(item.id))
    : snapshot.items.filter((item) => item.enrichmentState === "pending");
  return filtered.slice(0, limit);
}

async function hasPendingEnrichment(): Promise<boolean> {
  const candidate = await db.items.where("enrichmentState").equals("pending").first();
  return Boolean(candidate);
}

async function getPendingEnrichmentCount(): Promise<number> {
  return db.items.where("enrichmentState").equals("pending").count();
}

async function scheduleEnrichmentAlarm(delayMs = 4000): Promise<void> {
  await chrome.alarms.create(ENRICHMENT_ALARM, {
    when: Date.now() + delayMs,
  });
}

async function clearEnrichmentAlarm(): Promise<void> {
  await chrome.alarms.clear(ENRICHMENT_ALARM);
}

async function syncItemsToPersonalService(itemIds?: string[], refreshCategories = false): Promise<RuntimeResponse> {
  const snapshot = await getSnapshot();
  if (!snapshot.settings.personalServiceUrl.trim()) {
    return { ok: false, error: "Set a personal service URL in Settings first." };
  }

  const items = itemIds?.length
    ? snapshot.items.filter((item) => itemIds.includes(item.id))
    : snapshot.items;
  if (items.length === 0) {
    return { ok: false, error: "There are no imported items to sync to the personal service." };
  }

  const imported = await importItemsToPersonalService(snapshot.settings.personalServiceUrl, items);
  await rebuildPersonalServiceIndex(snapshot.settings.personalServiceUrl);
  if (refreshCategories || snapshot.settings.autoRefreshPersonalCategories) {
    await refreshPersonalServiceCategories(snapshot.settings.personalServiceUrl);
  }
  return { ok: true, result: imported };
}

async function getProviderApiKey(): Promise<string> {
  const stored = await chrome.storage.local.get("sortig.openaiApiKey");
  return typeof stored["sortig.openaiApiKey"] === "string" ? stored["sortig.openaiApiKey"].trim() : "";
}

async function saveProviderApiKey(apiKey: string): Promise<boolean> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return false;
  }
  await chrome.storage.local.set({ "sortig.openaiApiKey": trimmed });
  await saveSettings({ aiProviderConfigured: true });
  return true;
}

async function clearProviderApiKey(): Promise<void> {
  await chrome.storage.local.remove("sortig.openaiApiKey");
  await saveSettings({ aiProviderConfigured: false, aiProviderEnabled: false });
}

async function scheduleAgentSuggestionAlarm(delayMs = 5000): Promise<void> {
  await chrome.alarms.create(AGENT_SUGGESTION_ALARM, {
    when: Date.now() + delayMs,
  });
}

async function clearAgentSuggestionAlarm(): Promise<void> {
  await chrome.alarms.clear(AGENT_SUGGESTION_ALARM);
}

async function queueAgentFolderSuggestions(reason: string): Promise<void> {
  const snapshot = await getSnapshot();
  if (!snapshot.settings.aiProviderEnabled || !snapshot.settings.aiProviderConfigured) {
    return;
  }
  if (reason !== "manual" && !snapshot.settings.aiSuggestionAutoRun) {
    return;
  }

  const candidates = snapshot.agentFolderSuggestions.length > 0
    ? snapshot.agentFolderSuggestions.length
    : snapshot.folderSuggestions.filter((suggestion) => suggestion.source !== "agent").length;

  await updateAgentSuggestionProgress({
    status: agentSuggestionsInFlight ? "running" : "idle",
    candidateCount: candidates,
    generatedCount: snapshot.agentFolderSuggestions.length,
    lastMessage: `Queued AI folder suggestions after ${reason}.`,
    failureReason: null,
    completedAt: null,
  });

  if (agentSuggestionsInFlight) {
    await scheduleAgentSuggestionAlarm(5000);
    return;
  }

  void runAgentFolderSuggestionJob(reason);
}

async function queueAutomaticEnrichment(_reason: string): Promise<void> {
  const pendingItems = await getPendingEnrichmentCount();
  if (pendingItems > 0 && !enrichmentInFlight) {
    await updateEnrichmentProgress({
      status: "idle",
      totalItems: pendingItems,
      processedItems: 0,
      failedItems: 0,
      pendingItems,
      currentItemId: null,
      lastMessage: "Queued reels for background enrichment.",
      failureReason: null,
      completedAt: null,
    });
  }

  if (enrichmentInFlight) {
    await scheduleEnrichmentAlarm(4000);
    return;
  }

  void runEnrichmentBatch();
}

async function runEnrichmentBatch(itemIds?: string[], limit = ENRICHMENT_BATCH_SIZE): Promise<RuntimeResponse> {
  if (enrichmentInFlight) {
    return { ok: true, result: "Enrichment already running." };
  }
  enrichmentInFlight = true;

  const candidates = await getPendingEnrichmentCandidates(limit, itemIds);
  const initialPendingCount = itemIds?.length ? candidates.length : await getPendingEnrichmentCount();

  if (candidates.length === 0) {
    enrichmentInFlight = false;
    await clearEnrichmentAlarm();
    await updateEnrichmentProgress({
      status: "completed",
      completedAt: new Date().toISOString(),
      totalItems: 0,
      processedItems: 0,
      failedItems: 0,
      pendingItems: 0,
      currentItemId: null,
      lastMessage: "Background enrichment is caught up.",
      failureReason: null,
    });
    return { ok: false, error: "There are no items waiting for enrichment." };
  }

  let processedItems = 0;
  let failedItems = 0;
  await updateEnrichmentProgress({
    status: "running",
    startedAt: new Date().toISOString(),
    completedAt: null,
    totalItems: initialPendingCount,
    processedItems: 0,
    failedItems: 0,
    pendingItems: initialPendingCount,
    currentItemId: candidates[0]!.id,
    lastMessage: `Starting background enrichment for ${initialPendingCount} reel${initialPendingCount === 1 ? "" : "s"}.`,
    failureReason: null,
  });

  const tab = await chrome.tabs.create({
    url: candidates[0]!.canonicalUrl,
    active: false,
    pinned: true,
  });

  if (!tab.id) {
    enrichmentInFlight = false;
    await scheduleEnrichmentAlarm(10_000);
    await updateEnrichmentProgress({
      status: "failed",
      completedAt: new Date().toISOString(),
      currentItemId: null,
      lastMessage: "Could not open a background Instagram tab for enrichment.",
      failureReason: "Could not create a background Instagram tab for enrichment.",
      pendingItems: initialPendingCount,
      totalItems: initialPendingCount,
      processedItems: 0,
      failedItems: 0,
    });
    return { ok: false, error: "Could not create a background Instagram tab for enrichment." };
  }

  try {
    for (const [index, item] of candidates.entries()) {
      await updateEnrichmentProgress({
        status: "running",
        totalItems: Math.max(initialPendingCount, processedItems + failedItems + (await getPendingEnrichmentCount())),
        processedItems,
        failedItems,
        pendingItems: await getPendingEnrichmentCount(),
        currentItemId: item.id,
        lastMessage: `Enriching ${item.shortcode || item.creatorHandle || "saved reel"} (${index + 1}/${candidates.length} in this batch).`,
        failureReason: null,
      });
      await chrome.tabs.update(tab.id, { url: item.canonicalUrl, active: false });
      await waitForTabComplete(tab.id);
      const response = await sendToContentWithRetry<{ ok: boolean; payload?: { item?: Partial<typeof item> }; error?: string }>(
        tab.id,
        { type: "EXTRACT_ITEM_ENRICHMENT" },
      );
      if (!response.ok) {
        await applyItemEnrichment(item.id, {
          enrichmentDiagnostics: ["enrichment-request-failed", response.error ?? "unknown-enrichment-error"],
        });
        failedItems += 1;
        const pendingItems = itemIds?.length
          ? Math.max(candidates.length - (index + 1), 0)
          : await getPendingEnrichmentCount();
        await updateEnrichmentProgress({
          status: "running",
          totalItems: Math.max(initialPendingCount, processedItems + failedItems + pendingItems),
          processedItems,
          failedItems,
          pendingItems,
          currentItemId: item.id,
          lastMessage: `Enrichment failed for ${item.shortcode || item.creatorHandle || "saved reel"}.`,
          failureReason: response.error ?? "unknown-enrichment-error",
        });
        continue;
      }

      await applyItemEnrichment(item.id, (response.payload?.item as Partial<typeof item>) ?? {});
      processedItems += 1;
      const pendingItems = itemIds?.length
        ? Math.max(candidates.length - (index + 1), 0)
        : await getPendingEnrichmentCount();
      await updateEnrichmentProgress({
        status: "running",
        totalItems: Math.max(initialPendingCount, processedItems + failedItems + pendingItems),
        processedItems,
        failedItems,
        pendingItems,
        currentItemId: item.id,
        lastMessage: `Enriched ${item.shortcode || item.creatorHandle || "saved reel"}.`,
        failureReason: null,
      });
    }

    const pendingItems = await getPendingEnrichmentCount();
    if (pendingItems > 0) {
      await updateEnrichmentProgress({
        status: "running",
        totalItems: Math.max(initialPendingCount, processedItems + failedItems + pendingItems),
        processedItems,
        failedItems,
        pendingItems,
        currentItemId: null,
        lastMessage: `Background enrichment is continuing with ${pendingItems} reel${pendingItems === 1 ? "" : "s"} remaining.`,
        failureReason: null,
      });
      await scheduleEnrichmentAlarm(2500);
    } else {
      await clearEnrichmentAlarm();
      await updateEnrichmentProgress({
        status: failedItems > 0 ? "failed" : "completed",
        completedAt: new Date().toISOString(),
        totalItems: processedItems + failedItems,
        processedItems,
        failedItems,
        pendingItems: 0,
        currentItemId: null,
        lastMessage:
          failedItems > 0
            ? `Background enrichment finished with ${failedItems} failed reel${failedItems === 1 ? "" : "s"}.`
            : "Background enrichment is caught up.",
        failureReason: failedItems > 0 ? "One or more reels failed to enrich." : null,
      });
      void queueAgentFolderSuggestions("enrichment-complete");
      const latestSettings = await ensureDefaultSettings();
      if (latestSettings.autoSyncToPersonalService) {
        void syncItemsToPersonalService(undefined, latestSettings.autoRefreshPersonalCategories);
      }
    }

    return { ok: true, result: `${candidates.length} items enriched.` };
  } catch (error) {
    const pendingItems = await getPendingEnrichmentCount();
    await scheduleEnrichmentAlarm(10_000);
    await updateEnrichmentProgress({
      status: "failed",
      completedAt: new Date().toISOString(),
      totalItems: Math.max(initialPendingCount, processedItems + failedItems + pendingItems),
      processedItems,
      failedItems,
      pendingItems,
      currentItemId: null,
      lastMessage: error instanceof Error ? error.message : "Background enrichment crashed unexpectedly.",
      failureReason: error instanceof Error ? error.message : "Unknown enrichment error",
    });
    return { ok: false, error: error instanceof Error ? error.message : "Unknown enrichment error" };
  } finally {
    enrichmentInFlight = false;
    await chrome.tabs.remove(tab.id).catch(() => undefined);
  }
}

async function enrichItems(itemIds?: string[], limit = 8): Promise<RuntimeResponse> {
  return runEnrichmentBatch(itemIds, limit);
}

async function runAgentFolderSuggestionJob(reason = "manual"): Promise<RuntimeResponse> {
  if (agentSuggestionsInFlight) {
    return { ok: true, result: "AI folder suggestions already running." };
  }

  agentSuggestionsInFlight = true;
  try {
    const snapshot = await getSnapshot();
    if (!snapshot.settings.aiProviderEnabled) {
      await updateAgentSuggestionProgress({
        status: "idle",
        candidateCount: 0,
        generatedCount: snapshot.agentFolderSuggestions.length,
        lastMessage: "Enable AI folder suggestions in Settings to use the provider-backed agent.",
        failureReason: null,
      });
      return { ok: false, error: "AI folder suggestions are disabled in Settings." };
    }

    const apiKey = await getProviderApiKey();
    if (!apiKey) {
      await saveSettings({ aiProviderConfigured: false, aiProviderEnabled: false });
      await updateAgentSuggestionProgress({
        status: "failed",
        candidateCount: 0,
        generatedCount: 0,
        completedAt: new Date().toISOString(),
        lastMessage: "Missing OpenAI API key for AI folder suggestions.",
        failureReason: "Missing API key",
      });
      return { ok: false, error: "Add an OpenAI API key in Settings before running AI folder suggestions." };
    }

    const localCandidates = snapshot.folderSuggestions.filter((suggestion) => suggestion.source !== "agent");
    if (localCandidates.length === 0) {
      await replaceAgentFolderSuggestions([]);
      await updateAgentSuggestionProgress({
        status: "completed",
        candidateCount: 0,
        generatedCount: 0,
        completedAt: new Date().toISOString(),
        lastMessage: "There are no strong local clusters for the AI agent to refine yet.",
        failureReason: null,
      });
      return { ok: true, result: "No local folder candidates available." };
    }

    await updateAgentSuggestionProgress({
      status: "running",
      startedAt: new Date().toISOString(),
      completedAt: null,
      candidateCount: localCandidates.length,
      generatedCount: 0,
      lastMessage: `OpenAI is refining ${localCandidates.length} semantic cluster${localCandidates.length === 1 ? "" : "s"}.`,
      failureReason: null,
    });

    const suggestions = await generateProviderFolderSuggestions({
      apiKey,
      model: snapshot.settings.aiProviderModel,
      items: snapshot.items,
      folders: snapshot.folders,
      settings: snapshot.settings,
    });

    await replaceAgentFolderSuggestions(suggestions);
    await updateAgentSuggestionProgress({
      status: "completed",
      completedAt: new Date().toISOString(),
      candidateCount: localCandidates.length,
      generatedCount: suggestions.length,
      lastMessage:
        suggestions.length > 0
          ? `OpenAI generated ${suggestions.length} refined folder suggestion${suggestions.length === 1 ? "" : "s"}.`
          : "OpenAI did not return any stronger folder suggestions this run.",
      failureReason: null,
    });
    await clearAgentSuggestionAlarm();
    return { ok: true, result: `${suggestions.length} AI folder suggestions generated.` };
  } catch (error) {
    await updateAgentSuggestionProgress({
      status: "failed",
      completedAt: new Date().toISOString(),
      lastMessage: error instanceof Error ? error.message : "AI folder suggestion generation failed.",
      failureReason: error instanceof Error ? error.message : "Unknown AI suggestion error",
    });
    await scheduleAgentSuggestionAlarm(15_000);
    return { ok: false, error: error instanceof Error ? error.message : "AI folder suggestion generation failed." };
  } finally {
    agentSuggestionsInFlight = false;
  }
}

async function attemptSync(tabId: number, canonicalUrl: string, collectionName: string, maxAttempts: number): Promise<{ attempts: number; error?: string }> {
  let lastError = "Unknown sync failure";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await chrome.tabs.update(tabId, { url: canonicalUrl });
      await waitForTabComplete(tabId);
      const syncResponse = await sendToContent<{ ok: boolean; error?: string }>(tabId, {
        type: "SYNC_TO_COLLECTION",
        collectionName,
        attempt,
      });
      if (syncResponse.ok) {
        return { attempts: attempt };
      }
      lastError = syncResponse.error ?? "Instagram collection sync failed.";
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Unknown sync error";
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, 600 * attempt));
  }

  return { attempts: maxAttempts, error: lastError };
}

async function handleStartSync(tabId?: number, retryFailedOnly = false): Promise<RuntimeResponse> {
  const targetTabId = await getInstagramTabId(tabId);
  const snapshot = await getSnapshot();
  const eligibleItems = retryFailedOnly
    ? snapshot.syncResults
        .filter((result) => result.status === "failed")
        .map((result) => snapshot.items.find((item) => item.id === result.itemId))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
    : snapshot.items.filter((item) => item.reviewState === "approved" && item.primaryFolderId);

  if (eligibleItems.length === 0) {
    return { ok: false, error: "There are no approved items ready to sync." };
  }

  const job = await createSyncJob(retryFailedOnly ? "retry_failed" : "approved_only", eligibleItems.length);

  for (const [index, item] of eligibleItems.entries()) {
    const folder = snapshot.folders.find((entry) => entry.id === item.primaryFolderId);
    if (!folder) {
      await putSyncResult({
        id: crypto.randomUUID(),
        jobId: job.id,
        itemId: item.id,
        folderId: item.primaryFolderId ?? "",
        instagramCollectionName: "missing-folder",
        status: "failed",
        attempts: 1,
        lastAttemptAt: new Date().toISOString(),
        lastError: "Folder mapping could not be found.",
      });
      job.failedItems += 1;
      job.processedItems = index + 1;
      job.lastMessage = "Skipped an item because its folder mapping is missing.";
      await updateSyncJob({ ...job });
      continue;
    }

    job.currentItemId = item.id;
    job.currentCollectionName = folder.instagramCollectionName ?? folder.name;
    job.lastMessage = `Syncing ${item.shortcode} to ${job.currentCollectionName}.`;
    await updateSyncJob({ ...job });

    const attempted = await attemptSync(
      targetTabId,
      item.canonicalUrl,
      folder.instagramCollectionName ?? folder.name,
      snapshot.settings.maxSyncAttempts,
    );

    if (!attempted.error) {
      await db.items.put({
        ...item,
        status: "synced",
      });
      await putSyncResult({
        id: crypto.randomUUID(),
        jobId: job.id,
        itemId: item.id,
        folderId: folder.id,
        instagramCollectionName: folder.instagramCollectionName ?? folder.name,
        status: "synced",
        attempts: attempted.attempts,
        lastAttemptAt: new Date().toISOString(),
      });
    } else {
      job.failedItems += 1;
      await putSyncResult({
        id: crypto.randomUUID(),
        jobId: job.id,
        itemId: item.id,
        folderId: folder.id,
        instagramCollectionName: folder.instagramCollectionName ?? folder.name,
        status: "failed",
        attempts: attempted.attempts,
        lastAttemptAt: new Date().toISOString(),
        lastError: attempted.error,
      });
    }

    job.processedItems = index + 1;
    job.lastMessage = attempted.error
      ? `Failed to sync ${item.shortcode}: ${attempted.error}`
      : `Synced ${item.shortcode} to ${folder.instagramCollectionName ?? folder.name}.`;
    await updateSyncJob({ ...job });
    await new Promise((resolve) => globalThis.setTimeout(resolve, snapshot.settings.syncDelayMs));
  }

  job.status = job.failedItems > 0 ? "partial_failure" : "completed";
  job.completedAt = new Date().toISOString();
  job.currentItemId = null;
  job.currentCollectionName = null;
  await updateSyncJob({ ...job });
  return { ok: true, result: job };
}

async function handleMessage(message: RuntimeRequest): Promise<RuntimeResponse> {
  switch (message.type) {
    case "GET_SNAPSHOT":
      return { ok: true, snapshot: await getSnapshot() };
    case "START_IMPORT":
      return handleStartImport(message.tabId);
    case "REPORT_IMPORT_PROGRESS":
      await reportImportProgress(message.jobId, {
        discoveredCount: message.discoveredCount,
        scrollCount: message.scrollCount,
        lastMessage: message.lastMessage,
      });
      return { ok: true, result: null };
    case "CAPTURE_CURRENT_ITEM":
      await captureCurrentItem(message.item);
      void queueAutomaticEnrichment("auto-capture");
      void queueAgentFolderSuggestions("auto-capture");
      if ((await ensureDefaultSettings()).autoSyncToPersonalService) {
        void syncItemsToPersonalService(undefined, false);
      }
      return { ok: true, result: null };
    case "START_ENRICHMENT":
      return enrichItems(message.itemIds, message.limit);
    case "RUN_RECLASSIFY":
      await runClassification();
      return { ok: true, result: null };
    case "UPSERT_FOLDER":
      return { ok: true, result: await upsertFolder(message.folder) };
    case "DELETE_FOLDER":
      await deleteFolder(message.folderId);
      return { ok: true, result: null };
    case "APPROVE_SUGGESTION":
      await approveSuggestion(message.itemId, message.folderId);
      return { ok: true, result: null };
    case "BULK_APPROVE_SUGGESTIONS":
      await bulkApproveSuggestions(message.itemIds, message.folderId);
      return { ok: true, result: null };
    case "REJECT_SUGGESTION":
      await rejectSuggestion(message.itemId);
      return { ok: true, result: null };
    case "BULK_REJECT_SUGGESTIONS":
      await bulkRejectSuggestions(message.itemIds);
      return { ok: true, result: null };
    case "ASSIGN_ITEM_FOLDER":
      await assignItemFolder(message.itemId, message.folderId, message.approve);
      return { ok: true, result: null };
    case "APPROVE_PROPOSED_FOLDER":
      return { ok: true, result: await approveProposedFolder(message.itemId, message.folderName) };
    case "UNDO_REVIEW":
      return { ok: true, result: await undoReview() };
    case "START_SYNC":
      return handleStartSync(message.tabId, message.retryFailedOnly);
    case "SAVE_SETTINGS":
      {
        const saved = await saveSettings(message.settings);
        if (saved.aiProviderEnabled && saved.aiProviderConfigured && saved.aiSuggestionAutoRun) {
          void queueAgentFolderSuggestions("settings-update");
        }
        return { ok: true, result: saved };
      }
    case "GET_PERSONAL_SERVICE_SNAPSHOT":
      {
        const settings = await ensureDefaultSettings();
        return { ok: true, result: await fetchPersonalServiceSnapshot(settings.personalServiceUrl) };
      }
    case "SYNC_ITEMS_TO_PERSONAL_SERVICE":
      return syncItemsToPersonalService(message.itemIds, message.refreshCategories ?? false);
    case "REFRESH_PERSONAL_RAG":
      {
        const settings = await ensureDefaultSettings();
        const indexed = await rebuildPersonalServiceIndex(settings.personalServiceUrl);
        const categories = await refreshPersonalServiceCategories(settings.personalServiceUrl);
        return {
          ok: true,
          result: `Indexed ${indexed.indexedCount} items and refreshed ${categories.categoryCount} categories.`,
        };
      }
    case "SEARCH_PERSONAL_RAG":
      {
        const settings = await ensureDefaultSettings();
        return {
          ok: true,
          result: await searchPersonalService(settings.personalServiceUrl, message.query, message.limit ?? settings.ragQueryLimit),
        };
      }
    case "SAVE_PROVIDER_API_KEY":
      return { ok: true, result: await saveProviderApiKey(message.apiKey) };
    case "CLEAR_PROVIDER_API_KEY":
      await clearProviderApiKey();
      await replaceAgentFolderSuggestions([]);
      await updateAgentSuggestionProgress({
        status: "idle",
        candidateCount: 0,
        generatedCount: 0,
        lastMessage: "Cleared the OpenAI API key for AI folder suggestions.",
        failureReason: null,
      });
      return { ok: true, result: null };
    case "RUN_AGENT_FOLDER_SUGGESTIONS":
      return runAgentFolderSuggestionJob("manual");
    case "EXPORT_DATA":
      return { ok: true, result: await exportData() };
    case "IMPORT_DATA":
      await importData(message.payload);
      void queueAutomaticEnrichment("import-data");
      void queueAgentFolderSuggestions("import-data");
      if ((await ensureDefaultSettings()).autoSyncToPersonalService) {
        void syncItemsToPersonalService(undefined, false);
      }
      return { ok: true, result: null };
    default:
      return { ok: false, error: "Unsupported runtime request." };
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  const pendingItems = await getPendingEnrichmentCount();
  const apiKey = await getProviderApiKey();
  await saveSettings({ aiProviderConfigured: Boolean(apiKey) });
  await updateEnrichmentProgress({
    status: pendingItems > 0 ? "running" : "idle",
    currentItemId: null,
    pendingItems,
    totalItems: 0,
    processedItems: 0,
    failedItems: 0,
    lastMessage: pendingItems > 0 ? "Queued reels for background enrichment." : "Background enrichment is idle.",
    failureReason: null,
    completedAt: null,
  });
  await updateAgentSuggestionProgress({
    status: "idle",
    candidateCount: 0,
    generatedCount: 0,
    lastMessage: apiKey ? "AI folder suggestions are ready when local clusters are available." : "Add an OpenAI API key to enable AI folder suggestions.",
    failureReason: null,
    completedAt: null,
  });
  await scheduleEnrichmentAlarm(5000);
  await scheduleAgentSuggestionAlarm(7000);
});

chrome.runtime.onStartup?.addListener(() => {
  void (async () => {
    const pendingItems = await getPendingEnrichmentCount();
    const apiKey = await getProviderApiKey();
    await saveSettings({ aiProviderConfigured: Boolean(apiKey) });
    await updateEnrichmentProgress({
      status: pendingItems > 0 ? "running" : "idle",
      currentItemId: null,
      pendingItems,
      totalItems: 0,
      processedItems: 0,
      failedItems: 0,
      lastMessage: pendingItems > 0 ? "Queued reels for background enrichment." : "Checking for reels that still need enrichment.",
      failureReason: null,
      completedAt: null,
    });
    await updateAgentSuggestionProgress({
      status: "idle",
      candidateCount: 0,
      generatedCount: 0,
      lastMessage: apiKey ? "Checking whether AI folder suggestions should refresh." : "AI folder suggestions are disabled until an API key is added.",
      failureReason: null,
      completedAt: null,
    });
    await scheduleEnrichmentAlarm(5000);
    await scheduleAgentSuggestionAlarm(7000);
  })();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ENRICHMENT_ALARM) {
    void runEnrichmentBatch();
  }
  if (alarm.name === AGENT_SUGGESTION_ALARM) {
    void runAgentFolderSuggestionJob("scheduled");
  }
});

chrome.runtime.onMessage.addListener((message: RuntimeRequest, _sender, sendResponse) => {
  handleMessage(message)
    .then((response) => sendResponse(response))
    .catch((error: unknown) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : "Unknown background error",
      });
    });

  return true;
});
