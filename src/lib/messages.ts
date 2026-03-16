import type {
  ClassificationSuggestion,
  DashboardSnapshot,
  Folder,
  ImportSavedResponse,
  ScannedSavedItem,
  Settings,
  SyncJob,
} from "@/lib/types";
import type { PersonalSearchResponse, PersonalServiceSnapshot } from "@/lib/personalService";

export type RuntimeRequest =
  | { type: "GET_SNAPSHOT" }
  | { type: "START_IMPORT"; tabId?: number }
  | { type: "REPORT_IMPORT_PROGRESS"; jobId: string; discoveredCount: number; scrollCount: number; lastMessage: string }
  | { type: "CAPTURE_CURRENT_ITEM"; item: ScannedSavedItem }
  | { type: "START_ENRICHMENT"; itemIds?: string[]; limit?: number }
  | { type: "RUN_RECLASSIFY" }
  | { type: "UPSERT_FOLDER"; folder: Partial<Folder> & Pick<Folder, "name"> }
  | { type: "DELETE_FOLDER"; folderId: string }
  | { type: "APPROVE_SUGGESTION"; itemId: string; folderId?: string }
  | { type: "BULK_APPROVE_SUGGESTIONS"; itemIds: string[]; folderId?: string }
  | { type: "REJECT_SUGGESTION"; itemId: string }
  | { type: "BULK_REJECT_SUGGESTIONS"; itemIds: string[] }
  | { type: "ASSIGN_ITEM_FOLDER"; itemId: string; folderId: string | null; approve?: boolean }
  | { type: "APPROVE_PROPOSED_FOLDER"; itemId: string; folderName: string }
  | { type: "UNDO_REVIEW" }
  | { type: "START_SYNC"; tabId?: number; retryFailedOnly?: boolean }
  | { type: "SAVE_SETTINGS"; settings: Partial<Settings> }
  | { type: "SAVE_PROVIDER_API_KEY"; apiKey: string }
  | { type: "CLEAR_PROVIDER_API_KEY" }
  | { type: "RUN_AGENT_FOLDER_SUGGESTIONS" }
  | { type: "GET_PERSONAL_SERVICE_SNAPSHOT" }
  | { type: "SYNC_ITEMS_TO_PERSONAL_SERVICE"; itemIds?: string[]; refreshCategories?: boolean }
  | { type: "REFRESH_PERSONAL_RAG" }
  | { type: "SEARCH_PERSONAL_RAG"; query: string; limit?: number }
  | { type: "EXPORT_DATA" }
  | { type: "IMPORT_DATA"; payload: string };

export type RuntimeResponse =
  | { ok: true; snapshot: DashboardSnapshot }
  | {
      ok: true;
      result:
        | ImportSavedResponse
        | SyncJob
        | Folder
        | ClassificationSuggestion
        | Settings
        | PersonalServiceSnapshot
        | PersonalSearchResponse
        | { importedCount: number }
        | { indexedCount: number }
        | { categoryCount: number }
        | string
        | null
        | boolean;
    }
  | { ok: false; error: string };

export type ContentRequest =
  | { type: "SCAN_SAVED"; jobId?: string; maxScrolls?: number; pauseMs?: number; idleRounds?: number }
  | { type: "EXTRACT_ITEM_ENRICHMENT" }
  | { type: "SYNC_TO_COLLECTION"; collectionName: string; attempt?: number };

export type ContentResponse =
  | {
      ok: true;
      payload?: unknown;
      warnings?: string[];
    }
  | { ok: false; error: string };
