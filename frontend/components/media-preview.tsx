import { getApiBase } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function MediaPreview({
  previewUrl,
  mediaType,
  title,
}: {
  previewUrl?: string | null;
  mediaType?: string | null;
  title?: string;
}) {
  const resolvedPreviewUrl = resolvePreviewUrl(previewUrl);
  const isVideo = mediaType === "reel" || mediaType === "video";

  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader>
        <CardTitle>{title || "Preview"}</CardTitle>
      </CardHeader>
      <CardContent className="min-w-0">
        {!resolvedPreviewUrl ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-sm text-muted-foreground">
            No local preview is available.
          </div>
        ) : isVideo ? (
          <div className="mx-auto w-full max-w-[360px] overflow-hidden rounded-[28px] border border-border bg-black shadow-panel">
            <video
              className="aspect-[9/16] w-full bg-black object-contain"
              controls
              playsInline
              preload="metadata"
              src={resolvedPreviewUrl}
            />
          </div>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img alt={title || "Media preview"} className="mx-auto max-h-[520px] w-full rounded-xl object-contain" src={resolvedPreviewUrl} />
        )}
      </CardContent>
    </Card>
  );
}

function resolvePreviewUrl(previewUrl?: string | null) {
  if (!previewUrl) {
    return null;
  }
  if (previewUrl.startsWith("http://") || previewUrl.startsWith("https://")) {
    return previewUrl;
  }
  if (previewUrl.startsWith("/")) {
    return `${getApiBase()}${previewUrl}`;
  }
  return previewUrl;
}
