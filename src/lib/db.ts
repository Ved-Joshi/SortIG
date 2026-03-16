import Dexie, { type EntityTable } from "dexie";
import type {
  AgentSuggestionProgress,
  ClassificationSuggestion,
  EnrichmentProgress,
  Folder,
  FolderSuggestion,
  ImportJob,
  ReviewHistoryEntry,
  SavedItem,
  Settings,
  SyncJob,
  SyncResult,
} from "@/lib/types";

class SortIGDatabase extends Dexie {
  items!: EntityTable<SavedItem, "id">;
  folders!: EntityTable<Folder, "id">;
  suggestions!: EntityTable<ClassificationSuggestion, "itemId">;
  syncJobs!: EntityTable<SyncJob, "id">;
  syncResults!: EntityTable<SyncResult, "id">;
  importJobs!: EntityTable<ImportJob, "id">;
  enrichmentProgress!: EntityTable<EnrichmentProgress, "id">;
  agentFolderSuggestions!: EntityTable<FolderSuggestion, "id">;
  agentSuggestionProgress!: EntityTable<AgentSuggestionProgress, "id">;
  history!: EntityTable<ReviewHistoryEntry, "id">;
  settings!: EntityTable<Settings, "id">;

  constructor() {
    super("sortig");
    this.version(2).stores({
      items: "id,shortcode,canonicalUrl,status,primaryFolderId,reviewState,lastSeenAt,lastImportedAt",
      folders: "id,name,isApproved,instagramCollectionName,createdAt",
      suggestions: "itemId,reviewState,primaryFolderId,confidence,updatedAt",
      syncJobs: "id,status,startedAt,completedAt",
      syncResults: "id,jobId,itemId,status,lastAttemptAt",
      importJobs: "id,status,startedAt,completedAt",
      history: "id,itemId,createdAt",
      settings: "id",
    });
    this.version(3).stores({
      items: "id,shortcode,canonicalUrl,status,primaryFolderId,reviewState,enrichmentState,lastSeenAt,lastImportedAt",
      folders: "id,name,isApproved,instagramCollectionName,createdAt",
      suggestions: "itemId,reviewState,primaryFolderId,confidence,updatedAt",
      syncJobs: "id,status,startedAt,completedAt",
      syncResults: "id,jobId,itemId,status,lastAttemptAt",
      importJobs: "id,status,startedAt,completedAt",
      enrichmentProgress: "id,status,startedAt,completedAt",
      agentFolderSuggestions: "id,name,confidence,source",
      agentSuggestionProgress: "id,status,startedAt,completedAt",
      history: "id,itemId,createdAt",
      settings: "id",
    });
    this.version(4).stores({
      items: "id,shortcode,canonicalUrl,status,primaryFolderId,reviewState,enrichmentState,lastSeenAt,lastImportedAt",
      folders: "id,name,isApproved,instagramCollectionName,createdAt",
      suggestions: "itemId,reviewState,primaryFolderId,confidence,updatedAt",
      syncJobs: "id,status,startedAt,completedAt",
      syncResults: "id,jobId,itemId,status,lastAttemptAt",
      importJobs: "id,status,startedAt,completedAt",
      enrichmentProgress: "id,status,startedAt,completedAt",
      agentFolderSuggestions: "id,name,confidence,source",
      agentSuggestionProgress: "id,status,startedAt,completedAt",
      history: "id,itemId,createdAt",
      settings: "id",
    });
  }
}

export const db = new SortIGDatabase();
