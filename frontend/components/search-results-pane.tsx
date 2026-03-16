"use client";

import { ChevronDown, ExternalLink } from "lucide-react";

import { MarkdownContent } from "@/components/markdown-content";
import { MediaPreview } from "@/components/media-preview";
import { Badge } from "@/components/ui/badge";
import { SearchResponse } from "@/lib/types";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function SearchResultsPane({ result }: { result?: SearchResponse | null }) {
  if (!result) {
    return (
      <Card>
        <CardContent className="p-8 text-sm text-muted-foreground">Run a semantic search to inspect answer context, categories, and supporting media.</CardContent>
      </Card>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      <Card className="overflow-hidden">
        <CardHeader>
          <CardTitle>Answer</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <MarkdownContent className="min-w-0 break-words" content={result.answer} />
          <details className="rounded-2xl border border-border bg-secondary/50">
            <summary className="cursor-pointer list-none px-4 py-3 text-sm font-medium text-foreground">
              <span className="inline-flex items-center gap-2">
                Context used for the answer
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              </span>
            </summary>
            <div className="border-t border-border px-4 py-4">
              <pre className="overflow-x-auto whitespace-pre-wrap break-words text-xs leading-6 text-muted-foreground">{result.context}</pre>
            </div>
          </details>
        </CardContent>
      </Card>

      <div className="space-y-6">
        <ReferenceSection
          title="Category References"
          subtitle="High-level semantic category matches that shaped the answer."
          items={result.categoryMatches}
          tone="category"
        />
        <ReferenceSection
          title="Saved Item References"
          subtitle="Direct summary matches from individual saved reels and posts."
          items={result.itemMatches}
          tone="item"
        />
        <ReferenceSection
          title="Supporting Media References"
          subtitle="Native text, image, and video matches from the retrieval layer."
          items={result.mediaMatches}
          tone="media"
        />
      </div>
    </div>
  );
}

function ReferenceSection({
  title,
  subtitle,
  items,
  tone,
}: {
  title: string;
  subtitle: string;
  items: Array<Record<string, unknown>>;
  tone: "category" | "item" | "media";
}) {
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">{title}</div>
        <p className="text-sm text-muted-foreground">{subtitle}</p>
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        {items.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="p-4 text-sm text-muted-foreground">No matches.</CardContent>
          </Card>
        ) : (
          items.map((item, index) => <ReferenceCard key={`${title}-${index}`} item={item} tone={tone} />)
        )}
      </div>
    </section>
  );
}

function ReferenceCard({ item, tone }: { item: Record<string, unknown>; tone: "category" | "item" | "media" }) {
  const meta = deriveReferenceMeta(item, tone);

  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <CardTitle className="min-w-0 truncate text-base">{meta.title}</CardTitle>
            {meta.subtitle ? <div className="text-sm text-muted-foreground">{meta.subtitle}</div> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {meta.kind ? <Badge variant="outline">{meta.kind}</Badge> : null}
            {meta.status ? <Badge variant="warning">{meta.status}</Badge> : null}
            {meta.similarity ? <Badge variant="success">{meta.similarity}</Badge> : null}
          </div>
        </div>
        {meta.summary ? <p className="line-clamp-4 text-sm leading-6 text-foreground">{meta.summary}</p> : null}
      </CardHeader>
      <CardContent className="space-y-3">
        <details className="rounded-2xl border border-border bg-secondary/40">
          <summary className="cursor-pointer list-none px-4 py-3 text-sm font-medium text-foreground">
            <span className="inline-flex items-center gap-2">
              Expand reference
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            </span>
          </summary>
          <div className="space-y-4 border-t border-border px-4 py-4">
            {meta.previewUrl ? <MediaPreview previewUrl={meta.previewUrl} mediaType={meta.mediaType} title={meta.title} /> : null}
            {meta.url ? (
              <a
                className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"
                href={meta.url}
                rel="noreferrer"
                target="_blank"
              >
                Open source
                <ExternalLink className="h-4 w-4" />
              </a>
            ) : null}
            {meta.takeaways.length ? (
              <div className="space-y-3">
                <div className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Actionable Takeaways</div>
                <div className="grid gap-2">
                  {meta.takeaways.map((takeaway, index) => (
                    <div key={`${meta.title}-takeaway-${index}`} className="rounded-xl border border-border bg-background/80 px-3 py-2 text-sm text-foreground">
                      {takeaway}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            <div className={cn("grid gap-2 text-xs text-muted-foreground", meta.summary ? "sm:grid-cols-2" : "")}>
              {meta.extra.map((entry) => (
                <div key={`${meta.title}-${entry.label}`} className="rounded-xl border border-border bg-background/80 px-3 py-2">
                  <div className="uppercase tracking-[0.16em] text-[10px] text-muted-foreground">{entry.label}</div>
                  <div className="mt-1 break-words text-foreground">{entry.value}</div>
                </div>
              ))}
            </div>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}

function deriveReferenceMeta(item: Record<string, unknown>, tone: "category" | "item" | "media") {
  const title =
    stringValue(item.name) ||
    stringValue(item.instagram_shortcode) ||
    stringValue(item.source_file) ||
    stringValue(item.id) ||
    "Untitled reference";

  const subtitle =
    stringValue(item.primary_topic) ||
    stringValue(item.creator_handle) ||
    stringValue(item.source_type) ||
    stringValue(item.description) ||
    null;

  const summary =
    stringValue(item.summary_text) ||
    stringValue(item.content) ||
    stringValue(item.description) ||
    stringValue(item.caption_text) ||
    null;

  const rawSimilarity = item.similarity;
  const similarity =
    typeof rawSimilarity === "number"
      ? `${Math.round(rawSimilarity * 100)}% match`
      : null;

  const mediaType =
    stringValue(item.mediaType) ||
    stringValue(item.media_type) ||
    (tone === "media" ? stringValue(item.source_type) : null) ||
    null;

  const previewUrl =
    stringValue(item.previewUrl) ||
    stringValue(item.preview_url) ||
    previewUrlFromLocalPath(stringValue(item.local_media_path), mediaType) ||
    previewUrlFromLocalPath(stringValue(item.local_thumb_path), "image") ||
    null;

  const status =
    stringValue(item.summary_status) ||
    stringValue(item.status) ||
    null;

  const url =
    stringValue(item.canonical_url) ||
    stringValue(item.canonicalUrl) ||
    null;

  const takeaways = extractTakeaways(item);

  const extra = [
    asMeta("Shortcode", item.instagram_shortcode),
    asMeta("Title", item.title),
    asMeta("Source file", item.source_file),
    asMeta("Chunk", item.chunk_index),
    asMeta("Category", item.name && tone !== "category" ? item.name : item.approved_category_name),
    asMeta("Approved category", item.approved_category_name),
    asMeta("Creator", item.creator_handle),
    asMeta("Role", item.modality_role),
  ].filter((entry): entry is { label: string; value: string } => Boolean(entry));

  return {
    title,
    subtitle,
    summary,
    similarity,
    mediaType,
    previewUrl,
    status,
    url,
    kind: labelForKind(tone, mediaType || subtitle || ""),
    takeaways,
    extra,
  };
}

function asMeta(label: string, value: unknown) {
  const normalized = stringValue(value);
  if (!normalized) {
    return null;
  }
  return { label, value: normalized };
}

function stringValue(value: unknown) {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (typeof value === "number") {
    return String(value);
  }
  return null;
}

function labelForKind(tone: "category" | "item" | "media", hint: string) {
  if (tone === "category") {
    return "Category";
  }
  if (tone === "item") {
    return "Saved item";
  }
  if (!hint) {
    return "Media";
  }
  return hint.replaceAll("_", " ");
}

function extractTakeaways(item: Record<string, unknown>) {
  const summaryJson = item.summary_json;
  if (!summaryJson || typeof summaryJson !== "object" || !("actionable_takeaways" in summaryJson)) {
    return [];
  }
  const takeaways = (summaryJson as { actionable_takeaways?: unknown }).actionable_takeaways;
  if (!Array.isArray(takeaways)) {
    return [];
  }
  return takeaways.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}

function previewUrlFromLocalPath(path: string | null, mediaType: string | null) {
  if (!path) {
    return null;
  }
  const filename = path.split("/").pop();
  if (!filename) {
    return null;
  }
  if (mediaType === "reel" || mediaType === "video") {
    return `/api/media/reels/${filename}`;
  }
  if (path.includes("/thumbs/")) {
    return `/api/media/thumbs/${filename}`;
  }
  return `/api/media/images/${filename}`;
}
