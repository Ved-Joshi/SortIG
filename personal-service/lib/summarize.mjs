function cleanWhitespace(input) {
  return String(input ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function sourceText(item) {
  return [
    item.semanticSummary,
    item.summaryText,
    item.captionText,
    item.visibleText,
    item.altText,
    item.subtitleText,
    item.audioTranscript,
    item.ocrText,
    item.enrichedText,
    ...(item.hashtags ?? []),
  ]
    .filter(Boolean)
    .join(" ");
}

function fallbackSummary(item) {
  const text = cleanWhitespace(sourceText(item));
  if (!text) {
    return item.creatorHandle
      ? `Instagram reel from @${item.creatorHandle} with limited extracted text.`
      : "Instagram reel with limited extracted text.";
  }

  const sentences = text.split(/(?<=[.!?])\s+/).map((sentence) => cleanWhitespace(sentence)).filter(Boolean);
  if (sentences.length > 0) {
    return sentences.slice(0, 2).join(" ").slice(0, 280);
  }

  const words = text.split(/\s+/).slice(0, 42).join(" ");
  return words.slice(0, 280);
}

async function geminiSummary(item, apiKey, model) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text:
                  "Write a concise, useful description of what this Instagram reel is actually about. Focus on the main topic, lesson, recipe, trip, tutorial, or idea. Avoid mentioning OCR, transcript quality, or metadata. Return plain text only in 1 or 2 sentences.",
              },
              {
                text: JSON.stringify(
                  {
                    creatorHandle: item.creatorHandle,
                    captionText: item.captionText,
                    visibleText: item.visibleText,
                    altText: item.altText,
                    subtitleText: item.subtitleText,
                    audioTranscript: item.audioTranscript,
                    ocrText: item.ocrText,
                    hashtags: item.hashtags,
                    canonicalUrl: item.canonicalUrl,
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        ],
      }),
    },
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini summary failed: ${response.status} ${errorText}`.slice(0, 400));
  }

  const json = await response.json();
  const text = cleanWhitespace(json.candidates?.[0]?.content?.parts?.[0]?.text ?? "");
  return text || fallbackSummary(item);
}

export async function summarizeItem(item, config) {
  if (config.apiKey) {
    try {
      return {
        semanticSummary: await geminiSummary(item, config.apiKey, config.model),
        summarySource: "gemini",
      };
    } catch {
      // Fall back to deterministic local summary.
    }
  }

  return {
    semanticSummary: fallbackSummary(item),
    summarySource: "local",
  };
}

export async function refreshSummaries(store, config, onlyMissing = false) {
  const items = Object.values(store.items);
  let updatedCount = 0;
  for (const item of items) {
    if (onlyMissing && item.semanticSummary) {
      continue;
    }
    const next = await summarizeItem(item, config);
    store.items[item.id] = {
      ...item,
      semanticSummary: next.semanticSummary,
      summarySource: next.summarySource,
      summaryUpdatedAt: new Date().toISOString(),
    };
    updatedCount += 1;
  }
  await config.writeStore(store);
  return updatedCount;
}
