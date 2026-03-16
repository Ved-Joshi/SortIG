import { z } from "zod";
import type { SavedItem } from "@/lib/types";

export const personalCategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  confidence: z.number().min(0).max(1),
  source: z.enum(["gemini", "local"]),
  supportingItemCount: z.number().int().nonnegative(),
  sampleItemIds: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  updatedAt: z.string(),
});

export const personalServiceSnapshotSchema = z.object({
  healthy: z.boolean(),
  baseUrl: z.string(),
  itemCount: z.number().int().nonnegative(),
  indexedCount: z.number().int().nonnegative(),
  embeddingModel: z.string(),
  generatorModel: z.string(),
  categories: z.array(personalCategorySchema).default([]),
  lastIndexedAt: z.string().nullable().default(null),
  lastCategorizedAt: z.string().nullable().default(null),
  statusMessage: z.string().default("Service unavailable."),
});

export const personalSearchHitSchema = z.object({
  itemId: z.string(),
  score: z.number(),
  summaryText: z.string(),
  creatorHandle: z.string(),
  canonicalUrl: z.string(),
  categoryIds: z.array(z.string()).default([]),
});

export const personalSearchResponseSchema = z.object({
  query: z.string(),
  hits: z.array(personalSearchHitSchema).default([]),
});

export type PersonalCategory = z.infer<typeof personalCategorySchema>;
export type PersonalServiceSnapshot = z.infer<typeof personalServiceSnapshotSchema>;
export type PersonalSearchHit = z.infer<typeof personalSearchHitSchema>;
export type PersonalSearchResponse = z.infer<typeof personalSearchResponseSchema>;

export function serviceItemPayload(item: SavedItem) {
  return {
    id: item.id,
    canonicalUrl: item.canonicalUrl,
    shortcode: item.shortcode,
    mediaType: item.mediaType,
    creatorHandle: item.creatorHandle,
    captionText: item.captionText,
    hashtags: item.hashtags,
    thumbnailUrl: item.thumbnailUrl,
    visibleText: item.visibleText,
    altText: item.altText,
    subtitleText: item.subtitleText,
    ocrText: item.ocrText,
    audioTranscript: item.audioTranscript,
    enrichedText: item.enrichedText,
    summaryText: item.summaryText,
    updatedAt: item.enrichedAt ?? item.lastImportedAt ?? item.lastSeenAt,
  };
}

function trimBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

async function parseJson<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Personal service request failed: ${response.status} ${errorText}`.slice(0, 400));
  }
  const data = (await response.json()) as unknown;
  return schema.parse(data);
}

export async function fetchPersonalServiceSnapshot(baseUrl: string): Promise<PersonalServiceSnapshot> {
  const response = await fetch(`${trimBaseUrl(baseUrl)}/snapshot`);
  return parseJson(response, personalServiceSnapshotSchema);
}

export async function importItemsToPersonalService(baseUrl: string, items: SavedItem[]): Promise<{ importedCount: number }> {
  const response = await fetch(`${trimBaseUrl(baseUrl)}/items/import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      items: items.map((item) => serviceItemPayload(item)),
    }),
  });
  return parseJson(response, z.object({ importedCount: z.number().int().nonnegative() }));
}

export async function rebuildPersonalServiceIndex(baseUrl: string): Promise<{ indexedCount: number }> {
  const response = await fetch(`${trimBaseUrl(baseUrl)}/index/rebuild`, {
    method: "POST",
  });
  return parseJson(response, z.object({ indexedCount: z.number().int().nonnegative() }));
}

export async function refreshPersonalServiceCategories(baseUrl: string): Promise<{ categoryCount: number }> {
  const response = await fetch(`${trimBaseUrl(baseUrl)}/categories/refresh`, {
    method: "POST",
  });
  return parseJson(response, z.object({ categoryCount: z.number().int().nonnegative() }));
}

export async function searchPersonalService(baseUrl: string, query: string, limit: number): Promise<PersonalSearchResponse> {
  const response = await fetch(`${trimBaseUrl(baseUrl)}/search`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, limit }),
  });
  return parseJson(response, personalSearchResponseSchema);
}
