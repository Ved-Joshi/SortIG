import { useEffect, useState } from "react";
import type { PersonalSearchResponse, PersonalServiceSnapshot } from "@/lib/personalService";
import { runtimeRequest } from "@/lib/runtime";
import type { ClassificationSuggestion, DashboardSnapshot, Folder, SavedItem } from "@/lib/types";

type Section = "inbox" | "review" | "folders" | "library" | "sync" | "settings";

const sections: Section[] = ["inbox", "review", "folders", "library", "sync", "settings"];

function emptySnapshot(): DashboardSnapshot {
  return {
    items: [],
    folders: [],
    folderSuggestions: [],
    suggestions: [],
    syncJobs: [],
    syncResults: [],
    importJobs: [],
    enrichmentProgress: {
      id: "main",
      status: "idle",
      startedAt: null,
      completedAt: null,
      totalItems: 0,
      processedItems: 0,
      failedItems: 0,
      pendingItems: 0,
      currentItemId: null,
      lastMessage: "Background enrichment is idle.",
      failureReason: null,
    },
    agentFolderSuggestions: [],
    agentSuggestionProgress: {
      id: "main",
      status: "idle",
      startedAt: null,
      completedAt: null,
      generatedCount: 0,
      candidateCount: 0,
      lastMessage: "AI folder suggestions are idle.",
      failureReason: null,
    },
    settings: {
      id: "main",
      minConfidence: 0.55,
      maxProposedFolders: 2,
      syncDelayMs: 1200,
      maxImportScrolls: 60,
      scanPauseMs: 700,
      importIdleRounds: 3,
      maxSyncAttempts: 3,
      autoCaptureSaved: true,
      personalServiceUrl: "http://127.0.0.1:4318",
      autoSyncToPersonalService: true,
      autoRefreshPersonalCategories: true,
      ragQueryLimit: 8,
      aiProviderEnabled: false,
      aiProviderConfigured: false,
      aiProviderModel: "gpt-4o-mini",
      aiSuggestionAutoRun: true,
      aiSuggestionMaxClusters: 6,
    },
    counts: {
      totalItems: 0,
      pendingReview: 0,
      approved: 0,
      rejected: 0,
      synced: 0,
      unassigned: 0,
    },
  };
}

function emptyPersonalServiceSnapshot(baseUrl = "http://127.0.0.1:4318"): PersonalServiceSnapshot {
  return {
    healthy: false,
    baseUrl,
    itemCount: 0,
    indexedCount: 0,
    embeddingModel: "gemini-embedding-2-preview",
    generatorModel: "gemini-2.0-flash",
    categories: [],
    lastIndexedAt: null,
    lastCategorizedAt: null,
    statusMessage: "Personal service unavailable.",
  };
}

function itemSubtitle(item: SavedItem): string {
  return (
    item.enrichedText ||
    item.audioTranscript ||
    item.subtitleText ||
    item.ocrText ||
    item.captionText ||
    item.visibleText ||
    item.altText ||
    item.creatorHandle ||
    item.canonicalUrl
  );
}

function folderName(folders: Folder[], folderId: string | null | undefined): string {
  if (!folderId) {
    return "Unassigned";
  }
  return folders.find((folder) => folder.id === folderId)?.name ?? "Missing folder";
}

function progressPercent(processed: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.round((processed / total) * 100);
}

function ItemPreview({ item }: { item: SavedItem }) {
  if (item.thumbnailUrl) {
    return <img className="thumbnail" src={item.thumbnailUrl} alt="" />;
  }
  return <div className="thumbnail thumbnail-fallback">IG</div>;
}

export function SidePanelApp() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot>(emptySnapshot);
  const [activeSection, setActiveSection] = useState<Section>("review");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string>("Open Instagram Saved and run your first import.");
  const [folderForm, setFolderForm] = useState({
    name: "",
    description: "",
    keywords: "",
    examples: "",
  });
  const [reviewSearch, setReviewSearch] = useState("");
  const [reviewFilter, setReviewFilter] = useState<"all" | "unassigned" | "high">("all");
  const [librarySearch, setLibrarySearch] = useState("");
  const [libraryFilter, setLibraryFilter] = useState<"all" | "approved" | "pending" | "rejected" | "synced">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [folderOverrides, setFolderOverrides] = useState<Record<string, string>>({});
  const [serviceSnapshot, setServiceSnapshot] = useState<PersonalServiceSnapshot>(emptyPersonalServiceSnapshot());
  const [semanticQuery, setSemanticQuery] = useState("");
  const [semanticResults, setSemanticResults] = useState<PersonalSearchResponse>({ query: "", hits: [] });

  async function refreshSnapshot() {
    const response = await runtimeRequest({ type: "GET_SNAPSHOT" });
    if (response.ok && "snapshot" in response) {
      setSnapshot(response.snapshot);
    } else if (!response.ok) {
      setMessage(response.error);
    }
  }

  async function refreshPersonalService() {
    const response = await runtimeRequest({ type: "GET_PERSONAL_SERVICE_SNAPSHOT" });
    if (response.ok && "result" in response && response.result && typeof response.result === "object" && "healthy" in response.result) {
      setServiceSnapshot(response.result as PersonalServiceSnapshot);
    } else if (!response.ok) {
      setServiceSnapshot(emptyPersonalServiceSnapshot(snapshot.settings.personalServiceUrl));
    }
  }

  useEffect(() => {
    void refreshSnapshot();
    void refreshPersonalService();
    const interval = window.setInterval(() => {
      void refreshSnapshot();
      void refreshPersonalService();
    }, 2000);
    return () => window.clearInterval(interval);
  }, []);

  const latestSyncJob = snapshot.syncJobs[0];
  const enrichmentProgress = snapshot.enrichmentProgress;
  const currentEnrichmentItem = enrichmentProgress.currentItemId
    ? snapshot.items.find((item) => item.id === enrichmentProgress.currentItemId)
    : undefined;
  const enrichmentTotal =
    enrichmentProgress.totalItems > 0
      ? enrichmentProgress.totalItems
      : enrichmentProgress.processedItems + enrichmentProgress.failedItems + enrichmentProgress.pendingItems;
  const enrichmentProcessed = enrichmentProgress.processedItems + enrichmentProgress.failedItems;

  const pendingSuggestions = snapshot.suggestions
    .filter((suggestion) => suggestion.reviewState === "pending")
    .filter((suggestion) => {
      const item = snapshot.items.find((entry) => entry.id === suggestion.itemId);
      if (!item) {
        return false;
      }
      const haystack = [itemSubtitle(item), item.creatorHandle, suggestion.reasons.join(" "), suggestion.proposedNewFolders.join(" ")].join(" ").toLowerCase();
      const matchesSearch = !reviewSearch.trim() || haystack.includes(reviewSearch.toLowerCase());
      const matchesFilter =
        reviewFilter === "all" ||
        (reviewFilter === "unassigned" && !suggestion.primaryFolderId) ||
        (reviewFilter === "high" && suggestion.confidence >= Math.max(snapshot.settings.minConfidence, 0.7));
      return matchesSearch && matchesFilter;
    });

  const filteredLibrary = snapshot.items.filter((item) => {
    const haystack = [itemSubtitle(item), item.creatorHandle, item.canonicalUrl, folderName(snapshot.folders, item.primaryFolderId)].join(" ").toLowerCase();
    const matchesSearch = !librarySearch.trim() || haystack.includes(librarySearch.toLowerCase());
    const matchesFilter =
      libraryFilter === "all" ||
      (libraryFilter === "approved" && item.reviewState === "approved") ||
      (libraryFilter === "pending" && item.reviewState === "pending") ||
      (libraryFilter === "rejected" && item.reviewState === "rejected") ||
      (libraryFilter === "synced" && item.status === "synced");
    return matchesSearch && matchesFilter;
  });

  async function runAction(label: string, action: () => Promise<void>) {
    setBusy(label);
    try {
      await action();
      await refreshSnapshot();
      await refreshPersonalService();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unknown action error");
    } finally {
      setBusy(null);
    }
  }

  function toggleSelection(itemId: string) {
    setSelectedIds((current) => (current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId]));
  }

  async function submitFolder() {
    if (!folderForm.name.trim()) {
      setMessage("Folder name is required.");
      return;
    }

    await runAction("Saving folder", async () => {
      const response = await runtimeRequest({
        type: "UPSERT_FOLDER",
        folder: {
          name: folderForm.name.trim(),
          description: folderForm.description.trim(),
          keywords: folderForm.keywords
            .split(",")
            .map((keyword) => keyword.trim())
            .filter(Boolean),
          examples: folderForm.examples
            .split("\n")
            .map((example) => example.trim())
            .filter(Boolean),
        },
      });

      if (!response.ok) {
        throw new Error(response.error);
      }

      const savedName = folderForm.name.trim();
      setFolderForm({ name: "", description: "", keywords: "", examples: "" });
      setMessage(`Saved folder "${savedName}".`);
    });
  }

  async function saveSettings<K extends keyof DashboardSnapshot["settings"]>(key: K, value: DashboardSnapshot["settings"][K]) {
    await runAction("Saving settings", async () => {
      const response = await runtimeRequest({ type: "SAVE_SETTINGS", settings: { [key]: value } });
      if (!response.ok) {
        throw new Error(response.error);
      }
      setMessage("Settings updated.");
    });
  }

  function itemForSuggestion(suggestion: ClassificationSuggestion): SavedItem | undefined {
    return snapshot.items.find((item) => item.id === suggestion.itemId);
  }

  const onboardingNeeded = snapshot.folders.length === 0 || snapshot.items.length === 0;

  return (
    <div className="shell">
      <section className="hero">
        <div className="section-title">
          <div>
            <h1>SortIG</h1>
            <p>Local-first Instagram Saved organization with scrolling imports, reviewable suggestions, and guarded sync.</p>
          </div>
          <div className="inline-actions">
            <button
              disabled={busy !== null}
              onClick={() =>
                void runAction("Importing", async () => {
                  const response = await runtimeRequest({ type: "START_IMPORT" });
                  if (!response.ok) {
                    throw new Error(response.error);
                  }
                  if ("result" in response && response.result && typeof response.result !== "string") {
                    const result = response.result as {
                      importedCount: number;
                      updatedCount: number;
                      scannedCount: number;
                      warnings: string[];
                    };
                    setMessage(
                      `Import complete. ${result.importedCount} new, ${result.updatedCount} updated, ${result.scannedCount} scanned.` +
                        (result.warnings.length ? ` ${result.warnings.join(" ")}` : ""),
                    );
                  }
                })
              }
            >
              {busy === "Importing" ? "Importing..." : "Import Saved"}
            </button>
            <button
              className="secondary"
              disabled={busy !== null}
              onClick={() =>
                void runAction("Syncing", async () => {
                  const response = await runtimeRequest({ type: "START_SYNC" });
                  if (!response.ok) {
                    throw new Error(response.error);
                  }
                  setMessage("Sync job started.");
                })
              }
            >
              {busy === "Syncing" ? "Syncing..." : "Sync to Instagram"}
            </button>
          </div>
        </div>
        <div className="stats">
          <div className="stat">
            <strong>{snapshot.counts.totalItems}</strong>
            <span className="muted">Items</span>
          </div>
          <div className="stat">
            <strong>{snapshot.counts.pendingReview}</strong>
            <span className="muted">Pending review</span>
          </div>
          <div className="stat">
            <strong>{snapshot.counts.approved}</strong>
            <span className="muted">Approved</span>
          </div>
          <div className="stat">
            <strong>{snapshot.counts.synced}</strong>
            <span className="muted">Synced</span>
          </div>
        </div>
        <div className="progress-panel">
          <div className="progress-card">
            <div className="section-title">
              <strong>Background enrichment</strong>
              <span className="pill">{enrichmentProgress.status}</span>
            </div>
            <div className="meta">{enrichmentProgress.lastMessage}</div>
            {currentEnrichmentItem && enrichmentProgress.status === "running" && (
              <div className="meta">
                Current reel: {currentEnrichmentItem.creatorHandle ? `@${currentEnrichmentItem.creatorHandle}` : currentEnrichmentItem.shortcode}
              </div>
            )}
            {(enrichmentTotal > 0 || enrichmentProgress.pendingItems > 0 || enrichmentProgress.status !== "idle") && (
              <>
                <div className="progress-bar">
                  <span style={{ width: `${progressPercent(enrichmentProcessed, enrichmentTotal)}%` }} />
                </div>
                <div className="meta">
                  {enrichmentProcessed}/{enrichmentTotal || enrichmentProgress.pendingItems} processed • {enrichmentProgress.pendingItems} pending
                  {" "}• {enrichmentProgress.failedItems} failed
                </div>
              </>
            )}
          </div>
          <div className="progress-card">
            <div className="section-title">
              <strong>Personal RAG Service</strong>
              <span className="pill">{serviceSnapshot.healthy ? "online" : "offline"}</span>
            </div>
            <div className="meta">{serviceSnapshot.statusMessage}</div>
            <div className="meta">
              {serviceSnapshot.itemCount} items • {serviceSnapshot.indexedCount} indexed • {serviceSnapshot.categories.length} categories
            </div>
            <div className="inline-actions">
              <button
                className="ghost"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Syncing to service", async () => {
                    const response = await runtimeRequest({ type: "SYNC_ITEMS_TO_PERSONAL_SERVICE", refreshCategories: true });
                    if (!response.ok) {
                      throw new Error(response.error);
                    }
                    setMessage("Synced your local library to the personal RAG service.");
                  })
                }
              >
                Sync to Service
              </button>
              <button
                className="ghost"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Refreshing RAG", async () => {
                    const response = await runtimeRequest({ type: "REFRESH_PERSONAL_RAG" });
                    if (!response.ok) {
                      throw new Error(response.error);
                    }
                    setMessage("result" in response && typeof response.result === "string" ? response.result : "Refreshed the personal RAG index.");
                  })
                }
              >
                Refresh RAG
              </button>
            </div>
          </div>
          <div className="progress-card">
            <div className="section-title">
              <strong>Latest sync</strong>
              <span className="pill">{latestSyncJob?.status ?? "idle"}</span>
            </div>
            <div className="meta">{latestSyncJob?.lastMessage ?? "No sync has run yet."}</div>
            {latestSyncJob && (
              <>
                <div className="progress-bar">
                  <span style={{ width: `${progressPercent(latestSyncJob.processedItems, latestSyncJob.totalItems)}%` }} />
                </div>
                <div className="meta">
                  {latestSyncJob.processedItems}/{latestSyncJob.totalItems} processed • {latestSyncJob.failedItems} failed
                </div>
              </>
            )}
          </div>
        </div>
        <div className="nav">
          {sections.map((section) => (
            <button
              key={section}
              className={activeSection === section ? "active" : "secondary"}
              onClick={() => setActiveSection(section)}
            >
              {section[0].toUpperCase() + section.slice(1)}
            </button>
          ))}
        </div>
        <div className="muted">{message}</div>
      </section>

      {onboardingNeeded && (
        <section className="card onboarding">
          <h2>First Run</h2>
          <div className="onboarding-grid">
            <div>
              <strong>1. Create folders</strong>
              <p className="muted">You can still create your own, but after import SortIG now proposes folders from the saved library automatically.</p>
            </div>
            <div>
              <strong>2. Open Instagram Saved</strong>
              <p className="muted">Use Instagram web and scroll into your Saved page so the importer can crawl the backlog.</p>
            </div>
            <div>
              <strong>3. Import and review</strong>
              <p className="muted">Approve high-confidence items, reject weak matches, and create proposed folders only when they are useful.</p>
            </div>
          </div>
        </section>
      )}

      {activeSection === "inbox" && (
        <section className="card">
          <div className="section-title">
            <h2>Inbox</h2>
            <button className="ghost" disabled={busy !== null} onClick={() => void refreshSnapshot()}>
              Refresh
            </button>
          </div>
          <div className="list">
            {snapshot.items
              .filter((item) => item.reviewState === "pending" || !item.primaryFolderId)
              .slice(0, 18)
              .map((item) => (
                <article className="list-item" key={item.id}>
                  <div className="item-grid">
                    <ItemPreview item={item} />
                    <div className="stack">
                      <div className="section-title">
                        <div className="item-title">{folderName(snapshot.folders, item.primaryFolderId)}</div>
                        <div className="pill-row">
                          <span>{item.mediaType}</span>
                          <span>{item.reviewState}</span>
                          <span>{item.enrichmentState}</span>
                        </div>
                      </div>
                      <div className="meta">{item.summaryText || itemSubtitle(item)}</div>
                      <div className="pill-row">
                        {item.subtitleText ? <span>subtitle</span> : null}
                        {item.ocrText ? <span>ocr</span> : null}
                        {item.audioTranscript ? <span>transcript</span> : null}
                      </div>
                    </div>
                  </div>
                </article>
              ))}
            {snapshot.items.length === 0 && <div className="muted">Nothing imported yet.</div>}
          </div>
        </section>
      )}

      {activeSection === "review" && (
        <section className="card">
          <div className="section-title">
            <h2>Review</h2>
            <div className="inline-actions">
              <button className="ghost" disabled={busy !== null} onClick={() => setSelectedIds(pendingSuggestions.map((entry) => entry.itemId))}>
                Select All
              </button>
              <button
                className="ghost"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Undoing", async () => {
                    const response = await runtimeRequest({ type: "UNDO_REVIEW" });
                    if (!response.ok) {
                      throw new Error(response.error);
                    }
                    setMessage("Restored the previous review decision.");
                  })
                }
              >
                Undo
              </button>
              <button
                className="ghost"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Reclassifying", async () => {
                    const response = await runtimeRequest({ type: "RUN_RECLASSIFY" });
                    if (!response.ok) {
                      throw new Error(response.error);
                    }
                    setMessage("Re-ran local classification.");
                  })
                }
              >
                Reclassify
              </button>
            </div>
          </div>
          <div className="toolbar">
            <input placeholder="Search pending review" value={reviewSearch} onChange={(event) => setReviewSearch(event.target.value)} />
            <select value={reviewFilter} onChange={(event) => setReviewFilter(event.target.value as typeof reviewFilter)}>
              <option value="all">All</option>
              <option value="unassigned">Unassigned only</option>
              <option value="high">High confidence</option>
            </select>
            <button
              disabled={busy !== null || selectedIds.length === 0}
              onClick={() =>
                void runAction("Bulk approving", async () => {
                  const response = await runtimeRequest({ type: "BULK_APPROVE_SUGGESTIONS", itemIds: selectedIds });
                  if (!response.ok) {
                    throw new Error(response.error);
                  }
                  setSelectedIds([]);
                  setMessage(`Approved ${selectedIds.length} suggestions.`);
                })
              }
            >
              Approve Selected
            </button>
            <button
              className="danger"
              disabled={busy !== null || selectedIds.length === 0}
              onClick={() =>
                void runAction("Bulk rejecting", async () => {
                  const response = await runtimeRequest({ type: "BULK_REJECT_SUGGESTIONS", itemIds: selectedIds });
                  if (!response.ok) {
                    throw new Error(response.error);
                  }
                  setSelectedIds([]);
                  setMessage(`Rejected ${selectedIds.length} suggestions.`);
                })
              }
            >
              Reject Selected
            </button>
          </div>
          <div className="list">
            {pendingSuggestions.map((suggestion) => {
              const item = itemForSuggestion(suggestion);
              if (!item) {
                return null;
              }

              const override = folderOverrides[item.id] ?? suggestion.primaryFolderId ?? "";
              return (
                <article className="list-item" key={suggestion.itemId}>
                  <div className="item-grid">
                    <ItemPreview item={item} />
                    <div className="stack">
                      <div className="section-title">
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(item.id)}
                            onChange={() => toggleSelection(item.id)}
                          />
                          <span className="item-title">{folderName(snapshot.folders, suggestion.primaryFolderId)}</span>
                        </label>
                        <span className="pill">{Math.round(suggestion.confidence * 100)}%</span>
                      </div>
                      <div className="meta">{itemSubtitle(item)}</div>
                      <div className="pill-row">
                        {suggestion.reasons.map((reason) => (
                          <span key={reason}>{reason}</span>
                        ))}
                      </div>
                      {suggestion.proposedNewFolders.length > 0 && (
                        <div className="inline-actions">
                          {suggestion.proposedNewFolders.map((folder) => (
                            <button
                              key={folder}
                              className="ghost"
                              disabled={busy !== null}
                              onClick={() =>
                                void runAction("Approving proposed folder", async () => {
                                  const response = await runtimeRequest({
                                    type: "APPROVE_PROPOSED_FOLDER",
                                    itemId: item.id,
                                    folderName: folder,
                                  });
                                  if (!response.ok) {
                                    throw new Error(response.error);
                                  }
                                  setMessage(`Created folder "${folder}" and approved ${item.shortcode}.`);
                                })
                              }
                            >
                              Create "{folder}"
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="toolbar toolbar-compact">
                        <select value={override} onChange={(event) => setFolderOverrides((current) => ({ ...current, [item.id]: event.target.value }))}>
                          <option value="">No folder</option>
                          {snapshot.folders.map((folder) => (
                            <option value={folder.id} key={folder.id}>
                              {folder.name}
                            </option>
                          ))}
                        </select>
                        <button
                          disabled={busy !== null || !override}
                          onClick={() =>
                            void runAction("Approving", async () => {
                              const response = await runtimeRequest({
                                type: "APPROVE_SUGGESTION",
                                itemId: item.id,
                                folderId: override || undefined,
                              });
                              if (!response.ok) {
                                throw new Error(response.error);
                              }
                              setMessage(`Approved "${item.shortcode}" into ${folderName(snapshot.folders, override)}.`);
                            })
                          }
                        >
                          Approve
                        </button>
                        <button
                          className="secondary"
                          disabled={busy !== null}
                          onClick={() =>
                            void runAction("Saving override", async () => {
                              const response = await runtimeRequest({
                                type: "ASSIGN_ITEM_FOLDER",
                                itemId: item.id,
                                folderId: override || null,
                              });
                              if (!response.ok) {
                                throw new Error(response.error);
                              }
                              setMessage(`Updated the folder override for "${item.shortcode}".`);
                            })
                          }
                        >
                          Save Override
                        </button>
                        <button
                          className="danger"
                          disabled={busy !== null}
                          onClick={() =>
                            void runAction("Rejecting", async () => {
                              const response = await runtimeRequest({
                                type: "REJECT_SUGGESTION",
                                itemId: item.id,
                              });
                              if (!response.ok) {
                                throw new Error(response.error);
                              }
                              setMessage(`Rejected the suggestion for "${item.shortcode}".`);
                            })
                          }
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
            {pendingSuggestions.length === 0 && <div className="muted">No pending suggestions match your current filters.</div>}
          </div>
        </section>
      )}

      {activeSection === "folders" && (
        <section className="card">
          <div className="section-title">
            <h2>Folders</h2>
            <div className="inline-actions">
              <button
                className="ghost"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Syncing to service", async () => {
                    const response = await runtimeRequest({ type: "SYNC_ITEMS_TO_PERSONAL_SERVICE", refreshCategories: true });
                    if (!response.ok) {
                      throw new Error(response.error);
                    }
                    setMessage("Synced your local library into the personal RAG service.");
                  })
                }
              >
                Sync Local Library
              </button>
              {snapshot.folderSuggestions.length > 0 && (
              <button
                className="secondary"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Adding suggested folders", async () => {
                    for (const suggestion of snapshot.folderSuggestions) {
                      const response = await runtimeRequest({
                        type: "UPSERT_FOLDER",
                        folder: {
                          name: suggestion.name,
                          description: suggestion.description,
                          keywords: suggestion.keywords,
                          examples: [],
                        },
                      });
                      if (!response.ok) {
                        throw new Error(response.error);
                      }
                    }
                    setMessage(`Added ${snapshot.folderSuggestions.length} suggested folders.`);
                  })
                }
              >
                Add All Suggested
              </button>
              )}
            </div>
          </div>
          {serviceSnapshot.categories.length > 0 && (
            <div className="card suggestion-panel">
              <div className="section-title">
                <h3>Service Categories</h3>
                <span className="pill">{serviceSnapshot.categories.length}</span>
              </div>
              <div className="list">
                {serviceSnapshot.categories.map((category) => (
                  <article className="list-item" key={category.id}>
                    <div className="section-title">
                      <div>
                        <strong>{category.name}</strong>
                        <div className="meta">{category.description}</div>
                      </div>
                      <span className="pill">{category.source}</span>
                    </div>
                    <div className="pill-row">
                      <span>{category.supportingItemCount} supporting items</span>
                      <span>{Math.round(category.confidence * 100)}% confidence</span>
                    </div>
                    <div className="pill-row">
                      {category.keywords.map((keyword) => (
                        <span key={keyword}>{keyword}</span>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
          {snapshot.folderSuggestions.length > 0 && (
            <div className="card suggestion-panel">
              <div className="section-title">
                <h3>Suggested Folders</h3>
                <span className="pill">{snapshot.folderSuggestions.length}</span>
              </div>
              <div className="list">
                {snapshot.folderSuggestions.map((suggestion) => (
                  <article className="list-item" key={suggestion.id}>
                    <div className="section-title">
                      <div>
                        <strong>{suggestion.name}</strong>
                        <div className="meta">{suggestion.description}</div>
                      </div>
                      <button
                        disabled={busy !== null}
                        onClick={() =>
                          void runAction("Saving suggested folder", async () => {
                            const response = await runtimeRequest({
                              type: "UPSERT_FOLDER",
                              folder: {
                                name: suggestion.name,
                                description: suggestion.description,
                                keywords: suggestion.keywords,
                                examples: [],
                              },
                            });
                            if (!response.ok) {
                              throw new Error(response.error);
                            }
                            setMessage(`Added suggested folder "${suggestion.name}".`);
                          })
                        }
                      >
                        Add Folder
                      </button>
                    </div>
                    <div className="pill-row">
                      <span>{suggestion.supportingItemCount} supporting items</span>
                      <span>{Math.round(suggestion.confidence * 100)}% confidence</span>
                      <span>{suggestion.source}</span>
                    </div>
                    <div className="pill-row">
                      {suggestion.keywords.map((keyword) => (
                        <span key={keyword}>{keyword}</span>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
          <div className="form-grid">
            <input
              placeholder="Folder name"
              value={folderForm.name}
              onChange={(event) => setFolderForm((state) => ({ ...state, name: event.target.value }))}
            />
            <textarea
              placeholder="Short description"
              rows={3}
              value={folderForm.description}
              onChange={(event) => setFolderForm((state) => ({ ...state, description: event.target.value }))}
            />
            <input
              placeholder="Keywords, comma separated"
              value={folderForm.keywords}
              onChange={(event) => setFolderForm((state) => ({ ...state, keywords: event.target.value }))}
            />
            <textarea
              placeholder="Examples, one per line"
              rows={3}
              value={folderForm.examples}
              onChange={(event) => setFolderForm((state) => ({ ...state, examples: event.target.value }))}
            />
            <div className="inline-actions">
              <button disabled={busy !== null} onClick={() => void submitFolder()}>
                Save Folder
              </button>
            </div>
          </div>
          <div className="list">
            {snapshot.folders.map((folder) => (
              <article className="list-item" key={folder.id}>
                <div className="section-title">
                  <div>
                    <h3>{folder.name}</h3>
                    <div className="meta">{folder.description || "No description"}</div>
                  </div>
                  <button
                    className="danger"
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction("Deleting folder", async () => {
                        const response = await runtimeRequest({ type: "DELETE_FOLDER", folderId: folder.id });
                        if (!response.ok) {
                          throw new Error(response.error);
                        }
                        setMessage(`Deleted folder "${folder.name}".`);
                      })
                    }
                  >
                    Delete
                  </button>
                </div>
                <div className="pill-row">
                  {folder.keywords.map((keyword) => (
                    <span key={keyword}>{keyword}</span>
                  ))}
                </div>
                <div className="meta">
                  {snapshot.items.filter((item) => item.primaryFolderId === folder.id).length} primary assignments
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {activeSection === "library" && (
        <section className="card">
          <div className="section-title">
            <h2>Library</h2>
          </div>
          <div className="toolbar">
            <input placeholder="Search library" value={librarySearch} onChange={(event) => setLibrarySearch(event.target.value)} />
            <select value={libraryFilter} onChange={(event) => setLibraryFilter(event.target.value as typeof libraryFilter)}>
              <option value="all">All statuses</option>
              <option value="approved">Approved</option>
              <option value="pending">Pending</option>
              <option value="rejected">Rejected</option>
              <option value="synced">Synced</option>
            </select>
          </div>
          <div className="toolbar">
            <input
              placeholder="Semantic search via personal RAG"
              value={semanticQuery}
              onChange={(event) => setSemanticQuery(event.target.value)}
            />
            <button
              disabled={busy !== null || !semanticQuery.trim()}
              onClick={() =>
                void runAction("Searching RAG", async () => {
                  const response = await runtimeRequest({ type: "SEARCH_PERSONAL_RAG", query: semanticQuery, limit: snapshot.settings.ragQueryLimit });
                  if (!response.ok) {
                    throw new Error(response.error);
                  }
                  if ("result" in response && response.result && typeof response.result === "object" && "hits" in response.result) {
                    setSemanticResults(response.result as PersonalSearchResponse);
                    setMessage(`Found ${(response.result as PersonalSearchResponse).hits.length} semantic matches.`);
                  }
                })
              }
            >
              Semantic Search
            </button>
          </div>
          {semanticResults.hits.length > 0 && (
            <div className="card suggestion-panel">
              <div className="section-title">
                <h3>Semantic Matches</h3>
                <span className="pill">{semanticResults.hits.length}</span>
              </div>
              <div className="list">
                {semanticResults.hits.map((hit) => (
                  <article className="list-item" key={hit.itemId}>
                    <div className="section-title">
                      <strong>{snapshot.items.find((item) => item.id === hit.itemId)?.shortcode ?? hit.itemId}</strong>
                      <span className="pill">{Math.round(hit.score * 100)}%</span>
                    </div>
                    <div className="meta">{hit.summaryText}</div>
                    <div className="pill-row">
                      {hit.categoryIds.map((categoryId) => (
                        <span key={categoryId}>{serviceSnapshot.categories.find((category) => category.id === categoryId)?.name ?? categoryId}</span>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
          <div className="list">
            {filteredLibrary.map((item) => (
              <article className="list-item" key={item.id}>
                <div className="item-grid">
                  <ItemPreview item={item} />
                  <div className="stack">
                    <div className="section-title">
                      <div>
                        <h3>{folderName(snapshot.folders, item.primaryFolderId)}</h3>
                        <div className="meta">{item.creatorHandle ? `@${item.creatorHandle}` : item.canonicalUrl}</div>
                      </div>
                      <div className="pill-row">
                        <span>{item.status}</span>
                        <span>{item.mediaType}</span>
                      </div>
                    </div>
                    <div className="meta">{item.summaryText || itemSubtitle(item)}</div>
                    {(item.subtitleText || item.ocrText || item.audioTranscript) && (
                      <div className="pill-row">
                        {item.subtitleText ? <span>subtitle</span> : null}
                        {item.ocrText ? <span>ocr</span> : null}
                        {item.audioTranscript ? <span>transcript</span> : null}
                      </div>
                    )}
                  </div>
                </div>
              </article>
            ))}
            {filteredLibrary.length === 0 && <div className="muted">No library items match the current search/filter.</div>}
          </div>
        </section>
      )}

      {activeSection === "sync" && (
        <section className="card">
          <div className="section-title">
            <h2>Sync</h2>
            <div className="inline-actions">
              <button
                className="secondary"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Retrying sync", async () => {
                    const response = await runtimeRequest({ type: "START_SYNC", retryFailedOnly: true });
                    if (!response.ok) {
                      throw new Error(response.error);
                    }
                    setMessage("Retry sync started.");
                  })
                }
              >
                Retry Failed
              </button>
            </div>
          </div>
          {latestSyncJob ? (
            <div className="list-item">
              <div className="pill-row">
                <span>{latestSyncJob.status}</span>
                <span>
                  {latestSyncJob.processedItems}/{latestSyncJob.totalItems}
                </span>
                <span>{latestSyncJob.failedItems} failed</span>
              </div>
              <div className="progress-bar">
                <span style={{ width: `${progressPercent(latestSyncJob.processedItems, latestSyncJob.totalItems)}%` }} />
              </div>
              <div className="meta">
                {latestSyncJob.lastMessage}
                {latestSyncJob.currentCollectionName ? ` • ${latestSyncJob.currentCollectionName}` : ""}
              </div>
            </div>
          ) : (
            <div className="muted">No sync job has run yet.</div>
          )}
          <div className="list">
            {snapshot.syncResults.slice(0, 20).map((result) => (
              <article className="list-item" key={result.id}>
                <div className="section-title">
                  <strong>{result.instagramCollectionName}</strong>
                  <div className="pill-row">
                    <span>{result.status}</span>
                    <span>{result.attempts} attempts</span>
                  </div>
                </div>
                <div className="meta">{result.lastError ?? result.itemId}</div>
              </article>
            ))}
          </div>
        </section>
      )}

      {activeSection === "settings" && (
        <section className="card">
          <div className="section-title">
            <h2>Settings</h2>
          </div>
          <div className="range-row">
            <label htmlFor="confidence">Minimum confidence: {snapshot.settings.minConfidence.toFixed(2)}</label>
            <input
              id="confidence"
              type="range"
              min="0.3"
              max="0.9"
              step="0.05"
              value={snapshot.settings.minConfidence}
              onChange={(event) => void saveSettings("minConfidence", Number(event.target.value))}
            />
          </div>
          <div className="range-row">
            <label htmlFor="proposed">Max proposed folders: {snapshot.settings.maxProposedFolders}</label>
            <input
              id="proposed"
              type="range"
              min="1"
              max="5"
              step="1"
              value={snapshot.settings.maxProposedFolders}
              onChange={(event) => void saveSettings("maxProposedFolders", Number(event.target.value))}
            />
          </div>
          <div className="range-row">
            <label htmlFor="delay">Sync delay: {snapshot.settings.syncDelayMs}ms</label>
            <input
              id="delay"
              type="range"
              min="500"
              max="4000"
              step="100"
              value={snapshot.settings.syncDelayMs}
              onChange={(event) => void saveSettings("syncDelayMs", Number(event.target.value))}
            />
          </div>
          <div className="range-row">
            <label htmlFor="scrolls">Import scroll budget: {snapshot.settings.maxImportScrolls}</label>
            <input
              id="scrolls"
              type="range"
              min="4"
              max="40"
              step="1"
              value={snapshot.settings.maxImportScrolls}
              onChange={(event) => void saveSettings("maxImportScrolls", Number(event.target.value))}
            />
          </div>
          <div className="range-row">
            <label htmlFor="pause">Scan pause: {snapshot.settings.scanPauseMs}ms</label>
            <input
              id="pause"
              type="range"
              min="200"
              max="1500"
              step="50"
              value={snapshot.settings.scanPauseMs}
              onChange={(event) => void saveSettings("scanPauseMs", Number(event.target.value))}
            />
          </div>
          <div className="range-row">
            <label htmlFor="attempts">Max sync attempts: {snapshot.settings.maxSyncAttempts}</label>
            <input
              id="attempts"
              type="range"
              min="1"
              max="5"
              step="1"
              value={snapshot.settings.maxSyncAttempts}
              onChange={(event) => void saveSettings("maxSyncAttempts", Number(event.target.value))}
            />
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={snapshot.settings.autoCaptureSaved}
              onChange={(event) => void saveSettings("autoCaptureSaved", event.target.checked)}
            />
            <span>Automatically capture saved items when you click Instagram's save button on desktop</span>
          </label>
          <div className="form-grid">
            <input
              placeholder="Personal service URL"
              value={snapshot.settings.personalServiceUrl}
              onChange={(event) => void saveSettings("personalServiceUrl", event.target.value)}
            />
            <div className="meta">
              Run the local service with `npm run service:dev`. Default: `http://127.0.0.1:4318`
            </div>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={snapshot.settings.autoSyncToPersonalService}
              onChange={(event) => void saveSettings("autoSyncToPersonalService", event.target.checked)}
            />
            <span>Automatically sync imported and enriched reels into the personal RAG service</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={snapshot.settings.autoRefreshPersonalCategories}
              onChange={(event) => void saveSettings("autoRefreshPersonalCategories", event.target.checked)}
            />
            <span>Refresh semantic categories after syncing to the personal service</span>
          </label>
          <div className="range-row">
            <label htmlFor="rag-limit">Semantic search limit: {snapshot.settings.ragQueryLimit}</label>
            <input
              id="rag-limit"
              type="range"
              min="3"
              max="15"
              step="1"
              value={snapshot.settings.ragQueryLimit}
              onChange={(event) => void saveSettings("ragQueryLimit", Number(event.target.value))}
            />
          </div>
        </section>
      )}
    </div>
  );
}
