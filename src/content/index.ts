import type { ContentRequest } from "@/lib/messages";
import { assignToCollection, installAutoCaptureWatcher, scanSavedGrid } from "@/content/domAdapter";
import { extractItemEnrichment } from "@/content/enrichment";

installAutoCaptureWatcher();

chrome.runtime.onMessage.addListener((message: ContentRequest, _sender, sendResponse) => {
  (async () => {
    if (message.type === "SCAN_SAVED") {
      const result = await scanSavedGrid(message);
      sendResponse({ ok: true, payload: result.payload, warnings: result.warnings });
      return;
    }

    if (message.type === "SYNC_TO_COLLECTION") {
      const result = await assignToCollection(message.collectionName, message.attempt);
      sendResponse(result.ok ? { ok: true, payload: result } : { ok: false, error: result.message ?? "Sync failed" });
      return;
    }

    if (message.type === "EXTRACT_ITEM_ENRICHMENT") {
      const result = await extractItemEnrichment();
      sendResponse({ ok: true, payload: result });
      return;
    }

    sendResponse({ ok: false, error: "Unsupported request" });
  })().catch((error: unknown) => {
    sendResponse({ ok: false, error: error instanceof Error ? error.message : "Unknown content-script error" });
  });

  return true;
});
