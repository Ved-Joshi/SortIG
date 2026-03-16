import { z } from "zod";
import { deriveFolderSuggestions } from "@/lib/classifier";
import type { Folder, FolderSuggestion, SavedItem, Settings } from "@/lib/types";

const providerResponseSchema = z.object({
  suggestions: z.array(
    z.object({
      name: z.string().min(2),
      description: z.string().min(8),
      keywords: z.array(z.string()).default([]),
      sampleItemIds: z.array(z.string()).default([]),
      confidence: z.number().min(0).max(1).default(0.65),
    }),
  ),
});

type AgentCandidate = {
  clusterId: string;
  localName: string;
  localDescription: string;
  keywords: string[];
  sampleItemIds: string[];
  supportingItemCount: number;
  sampleItems: Array<{
    id: string;
    creatorHandle: string;
    summaryText: string;
    hashtags: string[];
  }>;
};

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const normalized = value.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(value.trim());
  }
  return result;
}

function itemPreview(item: SavedItem) {
  return {
    id: item.id,
    creatorHandle: item.creatorHandle,
    summaryText: item.summaryText || item.captionText || item.visibleText || item.canonicalUrl,
    hashtags: item.hashtags.slice(0, 6),
  };
}

export function buildAgentFolderSuggestionCandidates(items: SavedItem[], folders: Folder[], settings: Settings): AgentCandidate[] {
  const localSuggestions = deriveFolderSuggestions(items, folders, settings)
    .filter((suggestion) => suggestion.supportingItemCount >= 2)
    .slice(0, settings.aiSuggestionMaxClusters);
  const itemsById = new Map(items.map((item) => [item.id, item] as const));

  return localSuggestions.map((suggestion) => ({
    clusterId: suggestion.id,
    localName: suggestion.name,
    localDescription: suggestion.description,
    keywords: suggestion.keywords,
    sampleItemIds: suggestion.sampleItemIds,
    supportingItemCount: suggestion.supportingItemCount,
    sampleItems: suggestion.sampleItemIds
      .map((itemId) => itemsById.get(itemId))
      .filter((item): item is SavedItem => Boolean(item))
      .slice(0, 4)
      .map((item) => itemPreview(item)),
  }));
}

function responseText(responseJson: Record<string, unknown>): string {
  const direct = responseJson.output_text;
  if (typeof direct === "string" && direct.trim()) {
    return direct.trim();
  }

  const output = Array.isArray(responseJson.output) ? responseJson.output : [];
  for (const entry of output) {
    const content = typeof entry === "object" && entry !== null && "content" in entry ? (entry as { content?: unknown }).content : undefined;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const part of content) {
      if (
        typeof part === "object" &&
        part !== null &&
        "type" in part &&
        (part as { type?: string }).type === "output_text" &&
        "text" in part &&
        typeof (part as { text?: unknown }).text === "string"
      ) {
        return ((part as { text: string }).text || "").trim();
      }
    }
  }

  return "";
}

function normalizeProviderSuggestions(
  rawSuggestions: z.infer<typeof providerResponseSchema>["suggestions"],
  candidates: AgentCandidate[],
  folders: Folder[],
): FolderSuggestion[] {
  const existingFolderNames = new Set(folders.map((folder) => folder.name.toLowerCase()));
  const candidateItemIds = new Set(candidates.flatMap((candidate) => candidate.sampleItemIds));
  const normalized: FolderSuggestion[] = [];
  const seenNames = new Set<string>();

  for (const suggestion of rawSuggestions) {
    const name = suggestion.name.trim();
    const lowered = name.toLowerCase();
    if (!name || seenNames.has(lowered) || existingFolderNames.has(lowered)) {
      continue;
    }

    const sampleItemIds = uniqueStrings(suggestion.sampleItemIds).filter((itemId) => candidateItemIds.has(itemId)).slice(0, 8);
    const matchingCandidate = candidates.find((candidate) => sampleItemIds.some((itemId) => candidate.sampleItemIds.includes(itemId)));
    const supportingItemCount = Math.max(sampleItemIds.length, matchingCandidate?.supportingItemCount ?? 0, 2);
    const keywords = uniqueStrings([name, ...suggestion.keywords]).slice(0, 6);

    normalized.push({
      id: `agent-${slugify(name)}`,
      name,
      description: suggestion.description.trim(),
      keywords,
      sampleItemIds,
      supportingItemCount,
      confidence: suggestion.confidence,
      source: "agent",
    });
    seenNames.add(lowered);
  }

  return normalized;
}

export async function generateProviderFolderSuggestions(input: {
  apiKey: string;
  model: string;
  items: SavedItem[];
  folders: Folder[];
  settings: Settings;
}): Promise<FolderSuggestion[]> {
  const candidates = buildAgentFolderSuggestionCandidates(input.items, input.folders, input.settings);
  if (candidates.length === 0) {
    return [];
  }

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.apiKey}`,
    },
    body: JSON.stringify({
      model: input.model,
      input: [
        {
          role: "system",
          content: [
            {
              type: "input_text",
              text:
                "You are categorizing saved Instagram reels into useful evergreen folders. Return JSON only with a top-level `suggestions` array. Merge overlapping clusters. Prefer durable categories like `High Protein Meal Prep`, `Japan Travel Planning`, or `Living Room Decor Ideas` instead of weak hashtags or generic labels. Use the sample reels as retrieval context. Do not invent sample item ids.",
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: JSON.stringify(
                {
                  existingFolders: input.folders.map((folder) => ({
                    name: folder.name,
                    description: folder.description,
                    keywords: folder.keywords,
                  })),
                  candidates,
                  outputRequirements: {
                    maxSuggestions: input.settings.aiSuggestionMaxClusters,
                    keywordLimit: 6,
                    descriptionStyle: "One concise sentence explaining the theme and why the reels belong together.",
                  },
                },
                null,
                2,
              ),
            },
          ],
        },
      ],
      text: {
        format: {
          type: "json_object",
        },
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI request failed: ${response.status} ${errorText}`.slice(0, 400));
  }

  const json = (await response.json()) as Record<string, unknown>;
  const parsedText = responseText(json);
  if (!parsedText) {
    throw new Error("OpenAI returned an empty response for folder suggestions.");
  }

  const parsed = providerResponseSchema.parse(JSON.parse(parsedText));
  return normalizeProviderSuggestions(parsed.suggestions, candidates, input.folders).slice(0, input.settings.aiSuggestionMaxClusters);
}
