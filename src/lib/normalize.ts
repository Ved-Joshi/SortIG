import {
  savedItemSchema,
  scannedSavedItemSchema,
  type SavedItem,
  type ScannedSavedItem,
} from "@/lib/types";

const SUMMARY_NOISE_PATTERNS = [
  /^(like|comment|share|follow|save|reels?|instagram|more|watch more|original audio)$/i,
  /^(tap|click|link in bio|part \d+|episode \d+)$/i,
];

function normalizeWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function compressRepeatedWords(input: string): string {
  return input.replace(/\b(\w+)(?:\s+\1\b){1,}/gi, "$1");
}

function looksLikeNoise(input: string): boolean {
  if (!input) {
    return true;
  }

  const letters = (input.match(/[A-Za-z\u00C0-\u024F\u3040-\u30ff\u3400-\u9fbf\uac00-\ud7af]/g) ?? []).length;
  const digits = (input.match(/\d/g) ?? []).length;
  const symbols = (input.match(/[^A-Za-z0-9\s\u00C0-\u024F\u3040-\u30ff\u3400-\u9fbf\uac00-\ud7af]/g) ?? []).length;
  const tokens = input.split(/\s+/).filter(Boolean);
  const uniqueTokens = new Set(tokens.map((token) => token.toLowerCase()));
  const alphaRatio = letters / Math.max(input.replace(/\s+/g, "").length, 1);
  const uniqueRatio = uniqueTokens.size / Math.max(tokens.length, 1);
  const lower = input.toLowerCase();
  const ctaMatches = (lower.match(/\b(like|comment|share|follow|save)\b/g) ?? []).length;
  const averageTokenLength = tokens.reduce((sum, token) => sum + token.length, 0) / Math.max(tokens.length, 1);

  if (SUMMARY_NOISE_PATTERNS.some((pattern) => pattern.test(input))) {
    return true;
  }
  if (ctaMatches >= 2) {
    return true;
  }
  if (tokens.length === 1 && input.length < 5) {
    return true;
  }
  if (tokens.length <= 2 && symbols >= 3) {
    return true;
  }
  if (tokens.length <= 6 && averageTokenLength < 4 && symbols >= 3) {
    return true;
  }
  if (alphaRatio < 0.45 && digits > letters) {
    return true;
  }
  if (symbols > letters && letters < 8) {
    return true;
  }
  if (tokens.length >= 4 && uniqueRatio < 0.45) {
    return true;
  }
  if (/(.)\1{4,}/.test(input)) {
    return true;
  }

  return false;
}

export function sanitizeExtractedText(input: string | undefined | null): string {
  if (!input) {
    return "";
  }

  const fragments = input
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    .replace(/@\w+/g, " ")
    .split(/[\n\r|]+|(?<=[.!?])\s+/)
    .map((fragment) => compressRepeatedWords(normalizeWhitespace(fragment)))
    .filter((fragment) => fragment.length >= 4)
    .filter((fragment) => !looksLikeNoise(fragment));

  const uniqueFragments: string[] = [];
  const seen = new Set<string>();

  for (const fragment of fragments) {
    const normalized = fragment.toLowerCase();
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    uniqueFragments.push(fragment);
  }

  return uniqueFragments.join(". ").slice(0, 700).trim();
}

function tokenCount(input: string): number {
  return input.split(/\s+/).filter(Boolean).length;
}

function qualityScore(input: string): number {
  if (!input) {
    return -1;
  }

  const tokens = input.split(/\s+/).filter(Boolean);
  const uniqueRatio = new Set(tokens.map((token) => token.toLowerCase())).size / Math.max(tokens.length, 1);
  const letters = (input.match(/[A-Za-z\u00C0-\u024F\u3040-\u30ff\u3400-\u9fbf\uac00-\ud7af]/g) ?? []).length;
  const alphaRatio = letters / Math.max(input.replace(/\s+/g, "").length, 1);

  let score = 0;
  if (tokens.length >= 4 && tokens.length <= 22) {
    score += 0.45;
  } else if (tokens.length <= 32) {
    score += 0.2;
  }
  score += uniqueRatio * 0.35;
  score += alphaRatio * 0.3;
  if (/[.!?]/.test(input)) {
    score += 0.08;
  }
  if (/#\w+/.test(input)) {
    score += 0.04;
  }
  return score;
}

export function buildEnrichedText(input: {
  captionText?: string;
  visibleText?: string;
  altText?: string;
  subtitleText?: string;
  ocrText?: string;
  audioTranscript?: string;
  enrichedText?: string;
}): string {
  const parts = [
    sanitizeExtractedText(input.captionText),
    sanitizeExtractedText(input.visibleText),
    sanitizeExtractedText(input.subtitleText),
    sanitizeExtractedText(input.audioTranscript),
    sanitizeExtractedText(input.ocrText),
    sanitizeExtractedText(input.altText),
    sanitizeExtractedText(input.enrichedText),
  ].filter(Boolean);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const normalized = part.toLowerCase();
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    unique.push(part);
  }

  return unique.join(". ").slice(0, 900).trim();
}

export function canonicalizeInstagramUrl(input: string): string {
  const url = new URL(input);
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length >= 2 && ["reel", "p"].includes(parts[0])) {
    url.pathname = `/${parts[0]}/${parts[1]}/`;
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function extractShortcode(input: string): string {
  const path = new URL(input).pathname.split("/").filter(Boolean);
  return path[1] ?? path[0] ?? crypto.randomUUID();
}

export function buildSummaryText(input: {
  summaryText?: string;
  enrichedText?: string;
  audioTranscript?: string;
  subtitleText?: string;
  ocrText?: string;
  captionText?: string;
  visibleText?: string;
  altText?: string;
}): string {
  const candidates = [
    { source: "summary", text: sanitizeExtractedText(input.summaryText), weight: 1.2 },
    { source: "caption", text: sanitizeExtractedText(input.captionText), weight: 1.1 },
    { source: "visible", text: sanitizeExtractedText(input.visibleText), weight: 1.05 },
    { source: "subtitle", text: sanitizeExtractedText(input.subtitleText), weight: 0.92 },
    { source: "audio", text: sanitizeExtractedText(input.audioTranscript), weight: 0.88 },
    { source: "ocr", text: sanitizeExtractedText(input.ocrText), weight: 0.72 },
    { source: "alt", text: sanitizeExtractedText(input.altText), weight: 0.55 },
    { source: "enriched", text: sanitizeExtractedText(input.enrichedText), weight: 0.45 },
  ]
    .filter((candidate) => candidate.text)
    .map((candidate) => ({
      ...candidate,
      score: candidate.weight + qualityScore(candidate.text),
    }))
    .sort((left, right) => right.score - left.score);

  if (candidates.length === 0) {
    return "";
  }

  const selected: string[] = [];
  const selectedTokens = new Set<string>();

  for (const candidate of candidates) {
    const tokens = candidate.text
      .toLowerCase()
      .split(/\s+/)
      .filter((token) => token.length >= 3);
    const overlap = tokens.filter((token) => selectedTokens.has(token)).length / Math.max(tokens.length, 1);
    if (selected.length > 0 && overlap > 0.75) {
      continue;
    }
    selected.push(candidate.text);
    for (const token of tokens) {
      selectedTokens.add(token);
    }
    if (selected.length >= 2) {
      break;
    }
  }

  return selected
    .join(". ")
    .slice(0, 220)
    .trim();
}

function detectLanguageHints(text: string): string[] {
  const hints: string[] = [];
  if (/[ぁ-んァ-ヶ]/.test(text)) {
    hints.push("ja");
  }
  if (/[가-힣]/.test(text)) {
    hints.push("ko");
  }
  if (/[一-龯]/.test(text)) {
    hints.push("zh");
  }
  if (/[áéíóúñ]/i.test(text)) {
    hints.push("latin-accented");
  }
  return hints;
}

export function normalizeScannedItem(
  scanned: ScannedSavedItem,
  timestamp = new Date().toISOString(),
  importSource: SavedItem["importSource"] = "scan",
): SavedItem {
  const parsed = scannedSavedItemSchema.parse({
    ...scanned,
    canonicalUrl: canonicalizeInstagramUrl(scanned.canonicalUrl),
  });
  const shortcode = extractShortcode(parsed.canonicalUrl);
  const languageHints = parsed.languageHints.length > 0 ? parsed.languageHints : detectLanguageHints(parsed.visibleText);

  return savedItemSchema.parse({
    id: shortcode,
    shortcode,
    canonicalUrl: parsed.canonicalUrl,
    mediaType: parsed.mediaType,
    creatorHandle: parsed.creatorHandle.trim().replace(/^@/, ""),
    captionText: parsed.captionText.trim(),
    hashtags: Array.from(new Set(parsed.hashtags.map((tag) => tag.toLowerCase()))),
    thumbnailUrl: parsed.thumbnailUrl,
    importSource,
    ingestVersion: 2,
    status: "new",
    visibleText: parsed.visibleText.trim(),
    altText: parsed.altText.trim(),
    subtitleText: sanitizeExtractedText(parsed.subtitleText),
    ocrText: sanitizeExtractedText(parsed.ocrText),
    audioTranscript: sanitizeExtractedText(parsed.audioTranscript),
    enrichedText: buildEnrichedText(parsed),
    summaryText: buildSummaryText(parsed),
    enrichmentDiagnostics: parsed.enrichmentDiagnostics,
    enrichmentState:
      parsed.subtitleText || parsed.ocrText || parsed.audioTranscript || parsed.enrichedText ? "partial" : "pending",
    enrichedAt: parsed.subtitleText || parsed.ocrText || parsed.audioTranscript || parsed.enrichedText ? timestamp : null,
    languageHints,
    diagnostics: parsed.diagnostics,
    lastSeenAt: timestamp,
    lastImportedAt: timestamp,
  });
}

export function mergeSavedItem(existing: SavedItem | undefined, incoming: SavedItem): SavedItem {
  if (!existing) {
    return incoming;
  }

  return savedItemSchema.parse({
    ...existing,
    canonicalUrl: incoming.canonicalUrl,
    mediaType: incoming.mediaType === "unknown" ? existing.mediaType : incoming.mediaType,
    creatorHandle: incoming.creatorHandle || existing.creatorHandle,
    captionText: incoming.captionText.length >= existing.captionText.length ? incoming.captionText : existing.captionText,
    hashtags: Array.from(new Set([...existing.hashtags, ...incoming.hashtags])),
    thumbnailUrl: incoming.thumbnailUrl || existing.thumbnailUrl,
    visibleText: incoming.visibleText.length >= existing.visibleText.length ? incoming.visibleText : existing.visibleText,
    altText: incoming.altText.length >= existing.altText.length ? incoming.altText : existing.altText,
    subtitleText:
      sanitizeExtractedText(incoming.subtitleText).length >= sanitizeExtractedText(existing.subtitleText).length
        ? sanitizeExtractedText(incoming.subtitleText)
        : existing.subtitleText,
    ocrText:
      sanitizeExtractedText(incoming.ocrText).length >= sanitizeExtractedText(existing.ocrText).length
        ? sanitizeExtractedText(incoming.ocrText)
        : existing.ocrText,
    audioTranscript:
      sanitizeExtractedText(incoming.audioTranscript).length >= sanitizeExtractedText(existing.audioTranscript).length
        ? sanitizeExtractedText(incoming.audioTranscript)
        : existing.audioTranscript,
    enrichedText: buildEnrichedText({
      captionText: incoming.captionText.length >= existing.captionText.length ? incoming.captionText : existing.captionText,
      visibleText: incoming.visibleText.length >= existing.visibleText.length ? incoming.visibleText : existing.visibleText,
      altText: incoming.altText.length >= existing.altText.length ? incoming.altText : existing.altText,
      subtitleText:
        sanitizeExtractedText(incoming.subtitleText).length >= sanitizeExtractedText(existing.subtitleText).length
          ? sanitizeExtractedText(incoming.subtitleText)
          : existing.subtitleText,
      ocrText:
        sanitizeExtractedText(incoming.ocrText).length >= sanitizeExtractedText(existing.ocrText).length
          ? sanitizeExtractedText(incoming.ocrText)
          : existing.ocrText,
      audioTranscript:
        sanitizeExtractedText(incoming.audioTranscript).length >= sanitizeExtractedText(existing.audioTranscript).length
          ? sanitizeExtractedText(incoming.audioTranscript)
          : existing.audioTranscript,
      enrichedText: incoming.enrichedText.length >= existing.enrichedText.length ? incoming.enrichedText : existing.enrichedText,
    }),
    summaryText: buildSummaryText({
      summaryText: incoming.summaryText.length >= existing.summaryText.length ? incoming.summaryText : existing.summaryText,
      enrichedText: buildEnrichedText({
        captionText: incoming.captionText.length >= existing.captionText.length ? incoming.captionText : existing.captionText,
        visibleText: incoming.visibleText.length >= existing.visibleText.length ? incoming.visibleText : existing.visibleText,
        altText: incoming.altText.length >= existing.altText.length ? incoming.altText : existing.altText,
        subtitleText:
          sanitizeExtractedText(incoming.subtitleText).length >= sanitizeExtractedText(existing.subtitleText).length
            ? sanitizeExtractedText(incoming.subtitleText)
            : existing.subtitleText,
        ocrText:
          sanitizeExtractedText(incoming.ocrText).length >= sanitizeExtractedText(existing.ocrText).length
            ? sanitizeExtractedText(incoming.ocrText)
            : existing.ocrText,
        audioTranscript:
          sanitizeExtractedText(incoming.audioTranscript).length >= sanitizeExtractedText(existing.audioTranscript).length
            ? sanitizeExtractedText(incoming.audioTranscript)
            : existing.audioTranscript,
        enrichedText: incoming.enrichedText.length >= existing.enrichedText.length ? incoming.enrichedText : existing.enrichedText,
      }),
      audioTranscript:
        sanitizeExtractedText(incoming.audioTranscript).length >= sanitizeExtractedText(existing.audioTranscript).length
          ? sanitizeExtractedText(incoming.audioTranscript)
          : existing.audioTranscript,
      subtitleText:
        sanitizeExtractedText(incoming.subtitleText).length >= sanitizeExtractedText(existing.subtitleText).length
          ? sanitizeExtractedText(incoming.subtitleText)
          : existing.subtitleText,
      ocrText:
        sanitizeExtractedText(incoming.ocrText).length >= sanitizeExtractedText(existing.ocrText).length
          ? sanitizeExtractedText(incoming.ocrText)
          : existing.ocrText,
      captionText: incoming.captionText.length >= existing.captionText.length ? incoming.captionText : existing.captionText,
      visibleText: incoming.visibleText.length >= existing.visibleText.length ? incoming.visibleText : existing.visibleText,
      altText: incoming.altText.length >= existing.altText.length ? incoming.altText : existing.altText,
    }),
    enrichmentDiagnostics: Array.from(new Set([...existing.enrichmentDiagnostics, ...incoming.enrichmentDiagnostics])),
    enrichmentState:
      incoming.enrichedText || incoming.subtitleText || incoming.ocrText || incoming.audioTranscript
        ? incoming.audioTranscript || incoming.ocrText || incoming.subtitleText
          ? "complete"
          : "partial"
        : existing.enrichmentState,
    enrichedAt:
      incoming.enrichedText || incoming.subtitleText || incoming.ocrText || incoming.audioTranscript
        ? incoming.enrichedAt ?? incoming.lastImportedAt
        : existing.enrichedAt,
    languageHints: Array.from(new Set([...existing.languageHints, ...incoming.languageHints])),
    diagnostics: Array.from(new Set([...existing.diagnostics, ...incoming.diagnostics])),
    importSource: incoming.importSource,
    lastSeenAt: incoming.lastSeenAt,
    lastImportedAt: incoming.lastImportedAt,
  });
}

export function dedupeScannedItems(
  scannedItems: ScannedSavedItem[],
  importSource: SavedItem["importSource"] = "scan",
): SavedItem[] {
  const map = new Map<string, SavedItem>();
  const timestamp = new Date().toISOString();

  for (const scanned of scannedItems) {
    const normalized = normalizeScannedItem(scanned, timestamp, importSource);
    map.set(normalized.id, mergeSavedItem(map.get(normalized.id), normalized));
  }

  return [...map.values()];
}
