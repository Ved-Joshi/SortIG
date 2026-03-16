import {
  applyItemEnrichment,
  approveSuggestion,
  assignItemFolder,
  bulkApproveSuggestions,
  getSnapshot,
  importScannedItems,
  rejectSuggestion,
  undoReview,
  updateEnrichmentProgress,
  upsertFolder,
} from "@/lib/store";

describe("store workflow", () => {
  it("imports items, classifies them, and supports undo review", async () => {
    await upsertFolder({
      name: "Food",
      description: "meal prep dinner quick easy dinner ideas",
      keywords: ["dinner", "mealprep", "quick", "ideas"],
      examples: ["weeknight dinner", "quick dinner ideas"],
    });

    const importResult = await importScannedItems([
      {
        canonicalUrl: "https://www.instagram.com/reel/ABC123/",
        mediaType: "reel",
        creatorHandle: "chef",
        captionText: "Quick dinner ideas #mealprep",
        hashtags: ["#mealprep"],
        thumbnailUrl: "",
        visibleText: "Quick dinner ideas #mealprep",
        altText: "Quick dinner ideas",
        subtitleText: "",
        ocrText: "",
        audioTranscript: "",
        enrichedText: "",
        summaryText: "",
        enrichmentDiagnostics: [],
        languageHints: [],
        diagnostics: [],
      },
    ]);

    expect(importResult.importedCount).toBe(1);
    expect(importResult.updatedCount).toBe(0);

    let snapshot = await getSnapshot();
    expect(snapshot.suggestions[0]?.primaryFolderId).toBeTruthy();

    await approveSuggestion(snapshot.items[0]!.id);
    snapshot = await getSnapshot();
    expect(snapshot.items[0]?.reviewState).toBe("approved");

    await rejectSuggestion(snapshot.items[0]!.id);
    snapshot = await getSnapshot();
    expect(snapshot.items[0]?.reviewState).toBe("rejected");

    const restored = await undoReview();
    expect(restored).toBe(true);

    snapshot = await getSnapshot();
    expect(snapshot.items[0]?.reviewState).toBe("approved");
  });

  it("supports manual overrides and bulk approvals", async () => {
    const food = await upsertFolder({
      name: "Food",
      description: "meal prep",
      keywords: ["mealprep"],
      examples: [],
    });
    const travel = await upsertFolder({
      name: "Travel",
      description: "travel ideas",
      keywords: ["travel"],
      examples: [],
    });

    await importScannedItems([
      {
        canonicalUrl: "https://www.instagram.com/reel/TRV111/",
        mediaType: "reel",
        creatorHandle: "creator",
        captionText: "Trip ideas #travel",
        hashtags: ["#travel"],
        thumbnailUrl: "",
        visibleText: "Trip ideas #travel",
        altText: "",
        subtitleText: "",
        ocrText: "",
        audioTranscript: "",
        enrichedText: "",
        summaryText: "",
        enrichmentDiagnostics: [],
        languageHints: [],
        diagnostics: [],
      },
      {
        canonicalUrl: "https://www.instagram.com/reel/FOO222/",
        mediaType: "reel",
        creatorHandle: "creator",
        captionText: "Meal prep #mealprep",
        hashtags: ["#mealprep"],
        thumbnailUrl: "",
        visibleText: "Meal prep #mealprep",
        altText: "",
        subtitleText: "",
        ocrText: "",
        audioTranscript: "",
        enrichedText: "",
        summaryText: "",
        enrichmentDiagnostics: [],
        languageHints: [],
        diagnostics: [],
      },
    ]);

    let snapshot = await getSnapshot();
    const first = snapshot.items.find((item) => item.shortcode === "TRV111")!;
    const second = snapshot.items.find((item) => item.shortcode === "FOO222")!;

    await assignItemFolder(first.id, travel.id);
    await bulkApproveSuggestions([first.id, second.id], food.id);

    snapshot = await getSnapshot();
    expect(snapshot.items.find((item) => item.id === first.id)?.reviewState).toBe("approved");
    expect(snapshot.items.find((item) => item.id === second.id)?.primaryFolderId).toBe(food.id);
  });

  it("suggests folders after import even when the user has not created any", async () => {
    await importScannedItems([
      {
        canonicalUrl: "https://www.instagram.com/reel/MEAL111/",
        mediaType: "reel",
        creatorHandle: "fitchef",
        captionText: "Healthy meal prep #mealprep",
        hashtags: ["#mealprep"],
        thumbnailUrl: "",
        visibleText: "Healthy meal prep",
        altText: "",
        subtitleText: "",
        ocrText: "",
        audioTranscript: "",
        enrichedText: "",
        summaryText: "",
        enrichmentDiagnostics: [],
        languageHints: [],
        diagnostics: [],
      },
      {
        canonicalUrl: "https://www.instagram.com/reel/MEAL222/",
        mediaType: "reel",
        creatorHandle: "fitchef",
        captionText: "Meal prep lunch bowls #mealprep",
        hashtags: ["#mealprep"],
        thumbnailUrl: "",
        visibleText: "Meal prep lunch bowls",
        altText: "",
        subtitleText: "",
        ocrText: "",
        audioTranscript: "",
        enrichedText: "",
        summaryText: "",
        enrichmentDiagnostics: [],
        languageHints: [],
        diagnostics: [],
      },
    ]);

    const snapshot = await getSnapshot();
    expect(snapshot.folderSuggestions.length).toBeGreaterThan(0);
    expect(snapshot.folderSuggestions[0]?.supportingItemCount).toBeGreaterThanOrEqual(2);
  });

  it("persists enrichment and uses it during classification", async () => {
    const travel = await upsertFolder({
      name: "Travel",
      description: "trip planning and hostels",
      keywords: ["travel", "hostel", "itinerary"],
      examples: ["budget travel itinerary"],
    });

    await importScannedItems([
      {
        canonicalUrl: "https://www.instagram.com/reel/TRN999/",
        mediaType: "reel",
        creatorHandle: "creator",
        captionText: "",
        hashtags: [],
        thumbnailUrl: "",
        visibleText: "",
        altText: "",
        subtitleText: "",
        ocrText: "",
        audioTranscript: "",
        enrichedText: "",
        summaryText: "",
        enrichmentDiagnostics: [],
        languageHints: [],
        diagnostics: [],
      },
    ]);

    let snapshot = await getSnapshot();
    const item = snapshot.items[0]!;
    expect(snapshot.suggestions[0]?.primaryFolderId).toBeNull();

    await applyItemEnrichment(item.id, {
      ocrText: "budget travel itinerary europe",
      audioTranscript: "hostel tips and cheap travel flights",
      enrichedText: "budget travel itinerary europe hostel tips and cheap travel flights",
      enrichmentDiagnostics: ["test-enrichment"],
    });

    snapshot = await getSnapshot();
    expect(snapshot.items[0]?.enrichmentState).toBe("complete");
    expect(snapshot.items[0]?.primaryFolderId).toBe(travel.id);
    expect(snapshot.items[0]?.audioTranscript).toContain("hostel");
  });

  it("persists background enrichment progress in the dashboard snapshot", async () => {
    await updateEnrichmentProgress({
      status: "running",
      totalItems: 12,
      processedItems: 5,
      failedItems: 1,
      pendingItems: 6,
      currentItemId: "item-123",
      lastMessage: "Enriching saved reels in the background.",
      failureReason: null,
    });

    const snapshot = await getSnapshot();
    expect(snapshot.enrichmentProgress.status).toBe("running");
    expect(snapshot.enrichmentProgress.processedItems).toBe(5);
    expect(snapshot.enrichmentProgress.pendingItems).toBe(6);
    expect(snapshot.enrichmentProgress.currentItemId).toBe("item-123");
  });
});
