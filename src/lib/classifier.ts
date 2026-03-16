import type { ClassificationSuggestion, Folder, FolderSuggestion, SavedItem, Settings } from "@/lib/types";

export const MODEL_VERSION = "local-hybrid-rag-v4";

const STOPWORDS = new Set([
  "about",
  "after",
  "again",
  "all",
  "also",
  "and",
  "are",
  "back",
  "been",
  "best",
  "but",
  "can",
  "day",
  "dont",
  "for",
  "from",
  "get",
  "good",
  "here",
  "how",
  "ideas",
  "into",
  "just",
  "like",
  "look",
  "make",
  "more",
  "most",
  "need",
  "now",
  "our",
  "out",
  "over",
  "post",
  "reel",
  "save",
  "saved",
  "some",
  "that",
  "the",
  "their",
  "them",
  "this",
  "tips",
  "using",
  "very",
  "want",
  "what",
  "when",
  "with",
  "your",
]);

type CorpusStats = {
  itemVectors: Map<string, Map<string, number>>;
  idf: Map<string, number>;
  documentCount: number;
};

type SemanticCluster = {
  itemIds: string[];
  items: SavedItem[];
  centroid: Map<string, number>;
};

function tokenize(input: string): string[] {
  return input
    .toLowerCase()
    .split(/[^a-z0-9#@._]+/i)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function normalizeCandidate(token: string): string | null {
  const cleaned = token.replace(/^[@#]+/, "").replace(/[._]/g, " ").trim();
  if (cleaned.length < 3 || STOPWORDS.has(cleaned)) {
    return null;
  }
  if (/^\d+$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function weightedTokenMap(tokens: string[], baseWeight: number): Map<string, number> {
  const map = new Map<string, number>();
  for (const token of tokens) {
    map.set(token, (map.get(token) ?? 0) + baseWeight);
  }
  return map;
}

function itemCorpusText(item: SavedItem): string {
  return [
    item.captionText,
    item.visibleText,
    item.altText,
    item.subtitleText,
    item.ocrText,
    item.audioTranscript,
    item.enrichedText,
    item.summaryText,
  ]
    .filter(Boolean)
    .join(" ");
}

function mergeWeightedMaps(maps: Array<Map<string, number>>): Map<string, number> {
  const merged = new Map<string, number>();
  for (const map of maps) {
    for (const [token, weight] of map) {
      merged.set(token, (merged.get(token) ?? 0) + weight);
    }
  }
  return merged;
}

function textBigrams(text: string): string[] {
  const filtered = tokenize(text)
    .map((token) => normalizeCandidate(token))
    .filter((token): token is string => Boolean(token));
  const result: string[] = [];
  for (let index = 0; index < filtered.length - 1; index += 1) {
    result.push(`${filtered[index]} ${filtered[index + 1]}`);
  }
  return result;
}

function itemVector(item: SavedItem): Map<string, number> {
  const text = itemCorpusText(item);
  return mergeWeightedMaps([
    weightedTokenMap(tokenize(text).map((token) => normalizeCandidate(token)).filter((token): token is string => Boolean(token)), 1.1),
    weightedTokenMap(item.hashtags.map((tag) => normalizeCandidate(tag)).filter((token): token is string => Boolean(token)), 2.8),
    weightedTokenMap(textBigrams(text), 2.1),
    weightedTokenMap(tokenize(item.creatorHandle).map((token) => normalizeCandidate(token)).filter((token): token is string => Boolean(token)), 1.6),
    weightedTokenMap(
      tokenize([item.subtitleText, item.ocrText, item.audioTranscript].join(" "))
        .map((token) => normalizeCandidate(token))
        .filter((token): token is string => Boolean(token)),
      2.6,
    ),
  ]);
}

function folderVector(folder: Folder): Map<string, number> {
  return mergeWeightedMaps([
    weightedTokenMap(tokenize(folder.name).map((token) => normalizeCandidate(token)).filter((token): token is string => Boolean(token)), 3.4),
    weightedTokenMap(tokenize(folder.description).map((token) => normalizeCandidate(token)).filter((token): token is string => Boolean(token)), 2),
    weightedTokenMap(folder.keywords.map((token) => normalizeCandidate(token)).filter((token): token is string => Boolean(token)), 3),
    weightedTokenMap(folder.examples.flatMap((example) => textBigrams(example)), 2.2),
    weightedTokenMap(folder.examples.flatMap((example) => tokenize(example).map((token) => normalizeCandidate(token)).filter((token): token is string => Boolean(token))), 1.5),
  ]);
}

function buildCorpusStats(items: SavedItem[]): CorpusStats {
  const itemVectors = new Map<string, Map<string, number>>();
  const documentFrequency = new Map<string, number>();

  for (const item of items) {
    const vector = itemVector(item);
    itemVectors.set(item.id, vector);
    for (const token of new Set(vector.keys())) {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
    }
  }

  const idf = new Map<string, number>();
  const documentCount = Math.max(items.length, 1);
  for (const [token, count] of documentFrequency) {
    idf.set(token, Math.log((documentCount + 1) / (count + 1)) + 1);
  }

  return {
    itemVectors,
    idf,
    documentCount,
  };
}

function applyIdf(vector: Map<string, number>, idf: Map<string, number>): Map<string, number> {
  const weighted = new Map<string, number>();
  for (const [token, value] of vector) {
    weighted.set(token, value * (idf.get(token) ?? 1.2));
  }
  return weighted;
}

function cosineSimilarity(left: Map<string, number>, right: Map<string, number>): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;

  for (const [token, value] of left) {
    leftNorm += value * value;
    dot += value * (right.get(token) ?? 0);
  }
  for (const value of right.values()) {
    rightNorm += value * value;
  }

  if (leftNorm === 0 || rightNorm === 0) {
    return 0;
  }
  return dot / Math.sqrt(leftNorm * rightNorm);
}

function buildCentroid(vectors: Map<string, number>[]): Map<string, number> {
  const centroid = new Map<string, number>();
  if (vectors.length === 0) {
    return centroid;
  }

  for (const vector of vectors) {
    for (const [token, weight] of vector) {
      centroid.set(token, (centroid.get(token) ?? 0) + weight);
    }
  }

  for (const [token, weight] of centroid) {
    centroid.set(token, weight / vectors.length);
  }

  return centroid;
}

function creatorSignature(item: SavedItem): string[] {
  return tokenize(item.creatorHandle)
    .map((token) => normalizeCandidate(token))
    .filter((token): token is string => Boolean(token));
}

function normalizedHashtags(item: SavedItem): string[] {
  return item.hashtags
    .map((tag) => normalizeCandidate(tag))
    .filter((tag): tag is string => Boolean(tag));
}

function sharedValuesCount(left: string[], right: string[]): number {
  const rightSet = new Set(right);
  return left.filter((entry) => rightSet.has(entry)).length;
}

function buildSemanticClusters(items: SavedItem[], stats: CorpusStats): SemanticCluster[] {
  if (items.length < 2) {
    return [];
  }

  const weightedVectors = new Map<string, Map<string, number>>();
  for (const item of items) {
    weightedVectors.set(item.id, applyIdf(stats.itemVectors.get(item.id) ?? new Map(), stats.idf));
  }

  const adjacency = new Map<string, Set<string>>();
  for (const item of items) {
    adjacency.set(item.id, new Set());
  }

  for (let leftIndex = 0; leftIndex < items.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < items.length; rightIndex += 1) {
      const left = items[leftIndex]!;
      const right = items[rightIndex]!;
      const similarity = cosineSimilarity(weightedVectors.get(left.id) ?? new Map(), weightedVectors.get(right.id) ?? new Map());
      const sharedHashtags = sharedValuesCount(normalizedHashtags(left), normalizedHashtags(right));
      const sharedCreators = sharedValuesCount(creatorSignature(left), creatorSignature(right));
      const shouldConnect =
        similarity >= 0.34 || (similarity >= 0.24 && (sharedHashtags > 0 || sharedCreators > 0));

      if (shouldConnect) {
        adjacency.get(left.id)?.add(right.id);
        adjacency.get(right.id)?.add(left.id);
      }
    }
  }

  const itemsById = new Map(items.map((item) => [item.id, item] as const));
  const visited = new Set<string>();
  const clusters: SemanticCluster[] = [];

  for (const item of items) {
    if (visited.has(item.id)) {
      continue;
    }

    const queue = [item.id];
    const component: string[] = [];
    visited.add(item.id);

    while (queue.length > 0) {
      const nextId = queue.shift()!;
      component.push(nextId);
      for (const neighborId of adjacency.get(nextId) ?? []) {
        if (!visited.has(neighborId)) {
          visited.add(neighborId);
          queue.push(neighborId);
        }
      }
    }

    if (component.length < 2) {
      continue;
    }

    const clusterItems = component
      .map((id) => itemsById.get(id))
      .filter((clusterItem): clusterItem is SavedItem => Boolean(clusterItem));
    const centroid = buildCentroid(clusterItems.map((clusterItem) => weightedVectors.get(clusterItem.id) ?? new Map()));
    clusters.push({
      itemIds: clusterItems.map((clusterItem) => clusterItem.id),
      items: clusterItems,
      centroid,
    });
  }

  return clusters.sort((left, right) => right.items.length - left.items.length);
}

function bestClusterLabel(
  cluster: SemanticCluster,
  existingNames: Set<string>,
  existingKeywords: Set<string>,
): { label: string; keywords: string[]; source: FolderSuggestion["source"]; confidence: number } | null {
  const supportByToken = new Map<string, number>();
  const keywordWeights = new Map<string, number>();
  const hashtagSet = new Set(cluster.items.flatMap((item) => normalizedHashtags(item)));

  for (const item of cluster.items) {
    const itemTokens = new Set<string>();
    for (const token of statsAwareCandidateTokens(item)) {
      itemTokens.add(token);
    }
    for (const token of itemTokens) {
      supportByToken.set(token, (supportByToken.get(token) ?? 0) + 1);
    }
  }

  const ranked = [...cluster.centroid.entries()]
    .filter(([token]) => {
      if (existingNames.has(token) || existingKeywords.has(token)) {
        return false;
      }
      const normalized = normalizeCandidate(token);
      return Boolean(normalized);
    })
    .map(([token, weight]) => {
      const support = supportByToken.get(token) ?? 0;
      const isPhrase = token.includes(" ");
      const isHashtagTheme = hashtagSet.has(token);
      const score = weight * (1 + support * 0.28) + (isPhrase ? 1.2 : 0) + (isHashtagTheme ? 0.6 : 0);
      return {
        token,
        weight,
        support,
        isPhrase,
        isHashtagTheme,
        score,
      };
    })
    .filter((entry) => entry.support >= Math.min(2, cluster.items.length))
    .sort((left, right) => right.score - left.score);

  const primary = ranked[0];
  if (!primary) {
    return null;
  }

  for (const candidate of ranked.slice(0, 8)) {
    keywordWeights.set(candidate.token, candidate.score);
  }

  const keywords = [...keywordWeights.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([token]) => token)
    .filter((token) => token !== primary.token)
    .slice(0, 5);

  return {
    label: titleCase(primary.token),
    keywords: [primary.token, ...keywords].slice(0, 6),
    source: primary.isHashtagTheme ? "hashtag" : primary.isPhrase ? "phrase" : "hybrid",
    confidence: Math.min(0.97, 0.42 + cluster.items.length * 0.08 + primary.support * 0.06 + primary.weight * 0.04),
  };
}

function statsAwareCandidateTokens(item: SavedItem): string[] {
  const text = itemCorpusText(item);
  return [
    ...normalizedHashtags(item),
    ...textBigrams(text)
      .map((token) => normalizeCandidate(token))
      .filter((token): token is string => Boolean(token)),
    ...tokenize(text)
      .map((token) => normalizeCandidate(token))
      .filter((token): token is string => Boolean(token)),
  ];
}

function scoreFolder(item: SavedItem, folder: Folder, stats: CorpusStats): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  const itemWeights = applyIdf(stats.itemVectors.get(item.id) ?? new Map(), stats.idf);
  const folderWeights = applyIdf(folderVector(folder), stats.idf);
  let score = cosineSimilarity(itemWeights, folderWeights) * 0.85;

  const normalizedKeywords = folder.keywords
    .map((keyword) => normalizeCandidate(keyword))
    .filter((keyword): keyword is string => Boolean(keyword));
  const textCorpus = [
    item.captionText,
    item.visibleText,
    item.altText,
    item.subtitleText,
    item.ocrText,
    item.audioTranscript,
    item.enrichedText,
  ]
    .join(" ")
    .toLowerCase();
  const hashtags = item.hashtags.map((tag) => normalizeCandidate(tag)).filter((tag): tag is string => Boolean(tag));
  const creatorTokens = tokenize(item.creatorHandle)
    .map((token) => normalizeCandidate(token))
    .filter((token): token is string => Boolean(token));

  const exactKeywordMatches = normalizedKeywords.filter((keyword) => textCorpus.includes(keyword));
  if (exactKeywordMatches.length > 0) {
    score += Math.min(0.25, exactKeywordMatches.length * 0.08);
    reasons.push(`Keyword hits: ${exactKeywordMatches.slice(0, 3).join(", ")}`);
  }

  const hashtagMatches = hashtags.filter((tag) => normalizedKeywords.includes(tag));
  if (hashtagMatches.length > 0) {
    score += Math.min(0.18, hashtagMatches.length * 0.08);
    reasons.push(`Hashtag hits: ${hashtagMatches.slice(0, 3).join(", ")}`);
  }

  const exampleMatches = folder.examples.filter((example) => textCorpus.includes(example.toLowerCase()));
  if (exampleMatches.length > 0) {
    score += Math.min(0.14, exampleMatches.length * 0.07);
    reasons.push("Matched folder examples");
  }

  const creatorMatch = creatorTokens.some((token) => folder.name.toLowerCase().includes(token) || normalizedKeywords.includes(token));
  if (creatorMatch) {
    score += 0.07;
    reasons.push("Creator metadata overlaps");
  }

  const sharedTokens = [...itemWeights.keys()].filter((token) => folderWeights.has(token)).slice(0, 4);
  if (sharedTokens.length > 0) {
    reasons.push(`Context overlap: ${sharedTokens.join(", ")}`);
  }

  return {
    score: Math.min(score, 0.99),
    reasons: reasons.length > 0 ? reasons : ["Weak lexical match only"],
  };
}

function titleCase(input: string): string {
  return input
    .split(" ")
    .filter(Boolean)
    .map((token) => token[0]!.toUpperCase() + token.slice(1))
    .join(" ");
}

export function deriveFolderSuggestions(items: SavedItem[], folders: Folder[], settings: Settings): FolderSuggestion[] {
  const existingNames = new Set(folders.map((folder) => folder.name.toLowerCase()));
  const existingKeywords = new Set(folders.flatMap((folder) => folder.keywords.map((keyword) => keyword.toLowerCase())));
  const stats = buildCorpusStats(items);
  const clusters = buildSemanticClusters(items, stats);
  const mergedSuggestions = new Map<string, FolderSuggestion>();

  for (const cluster of clusters) {
    const label = bestClusterLabel(cluster, existingNames, existingKeywords);
    if (!label) {
      continue;
    }

    const key = label.label.toLowerCase();
    const descriptionKeywords = label.keywords.filter((keyword) => keyword.toLowerCase() !== key).slice(0, 3);
    const nextSuggestion = {
      id: `suggested-${key.replace(/\s+/g, "-")}`,
      name: label.label,
      description: `Suggested from ${cluster.items.length} semantically similar saved items with signals around ${descriptionKeywords.join(", ") || label.label}.`,
      keywords: label.keywords,
      sampleItemIds: cluster.itemIds.slice(0, 8),
      supportingItemCount: cluster.items.length,
      confidence: label.confidence,
      source: label.source,
    } satisfies FolderSuggestion;

    const existing = mergedSuggestions.get(key);
    if (!existing || nextSuggestion.supportingItemCount > existing.supportingItemCount || nextSuggestion.confidence > existing.confidence) {
      mergedSuggestions.set(key, nextSuggestion);
    }
  }

  return [...mergedSuggestions.values()]
    .sort((left, right) => {
      if (right.supportingItemCount !== left.supportingItemCount) {
        return right.supportingItemCount - left.supportingItemCount;
      }
      return right.confidence - left.confidence;
    })
    .slice(0, Math.max(6, settings.maxProposedFolders + 4));
}

function proposeFolders(item: SavedItem, folders: Folder[], folderSuggestions: FolderSuggestion[], settings: Settings): string[] {
  const knownTokens = new Set(folders.flatMap((folder) => [folder.name, ...folder.keywords].map((token) => token.toLowerCase())));

  const relatedClusterSuggestions = folderSuggestions
    .filter((suggestion) => suggestion.sampleItemIds.includes(item.id))
    .map((suggestion) => suggestion.name);

  const candidates = [
    ...relatedClusterSuggestions,
    ...item.hashtags.map((tag) => normalizeCandidate(tag)),
    ...textBigrams(itemCorpusText(item)).map((token) => normalizeCandidate(token)),
  ]
    .filter((token): token is string => Boolean(token))
    .filter((token) => !knownTokens.has(token.toLowerCase()));

  return Array.from(new Set(candidates.map((token) => titleCase(token)))).slice(0, settings.maxProposedFolders);
}

function classifyItemWithContext(
  item: SavedItem,
  folders: Folder[],
  stats: CorpusStats,
  folderSuggestions: FolderSuggestion[],
  settings: Settings,
): ClassificationSuggestion {
  const ranked = folders
    .filter((folder) => folder.isApproved)
    .map((folder) => ({
      folder,
      ...scoreFolder(item, folder, stats),
    }))
    .sort((left, right) => right.score - left.score);

  const primary = ranked[0];
  const secondBest = ranked[1];
  const margin = primary && secondBest ? Math.max(0, primary.score - secondBest.score) : 0.18;
  const evidenceBoost = primary?.reasons.length ? Math.min(0.12, primary.reasons.length * 0.03) : 0;
  const confidence = Math.min(0.99, (primary?.score ?? 0) * 0.82 + margin * 0.42 + evidenceBoost);
  const primaryFolderId = primary && confidence >= settings.minConfidence ? primary.folder.id : null;
  const secondaryFolderIds = ranked
    .slice(1, 4)
    .filter((entry) => entry.score >= settings.minConfidence * 0.9 && entry.folder.id !== primaryFolderId)
    .map((entry) => entry.folder.id);

  return {
    itemId: item.id,
    primaryFolderId,
    secondaryFolderIds: primaryFolderId ? secondaryFolderIds : [],
    proposedNewFolders: primaryFolderId ? [] : proposeFolders(item, folders, folderSuggestions, settings),
    confidence,
    reasons: primary ? primary.reasons : ["No strong folder match"],
    competingFolderIds: ranked.slice(0, 3).map((entry) => entry.folder.id),
    modelVersion: MODEL_VERSION,
    reviewState: "pending",
    updatedAt: new Date().toISOString(),
  };
}

export function classifyItem(item: SavedItem, folders: Folder[], settings: Settings): ClassificationSuggestion {
  const stats = buildCorpusStats([item]);
  const folderSuggestions = deriveFolderSuggestions([item], folders, settings);
  return classifyItemWithContext(item, folders, stats, folderSuggestions, settings);
}

export function classifyItems(items: SavedItem[], folders: Folder[], settings: Settings): ClassificationSuggestion[] {
  const stats = buildCorpusStats(items);
  const folderSuggestions = deriveFolderSuggestions(items, folders, settings);
  return items.map((item) => classifyItemWithContext(item, folders, stats, folderSuggestions, settings));
}
