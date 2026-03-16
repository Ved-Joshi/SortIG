const EMBEDDING_DIMENSION = 256;

function textForItem(item) {
  return [
    item.semanticSummary,
    item.summaryText,
    item.captionText,
    item.visibleText,
    item.subtitleText,
    item.audioTranscript,
    item.ocrText,
    item.enrichedText,
    item.creatorHandle,
    ...(item.hashtags ?? []),
  ]
    .filter(Boolean)
    .join(" ");
}

function normalizeText(input) {
  return String(input ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function cosineSimilarity(left, right) {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  if (leftNorm === 0 || rightNorm === 0) {
    return 0;
  }
  return dot / Math.sqrt(leftNorm * rightNorm);
}

export function fallbackEmbedding(input, dimension = EMBEDDING_DIMENSION) {
  const vector = new Array(dimension).fill(0);
  const text = normalizeText(input);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    vector[(code + index) % dimension] += 1;
    if (index < text.length - 1) {
      vector[(code * 31 + text.charCodeAt(index + 1)) % dimension] += 0.5;
    }
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

async function geminiEmbedText(apiKey, text, model) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        content: {
          parts: [{ text }],
        },
        taskType: "RETRIEVAL_DOCUMENT",
      }),
    },
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini embedding failed: ${response.status} ${errorText}`.slice(0, 400));
  }

  const json = await response.json();
  return Array.isArray(json.embedding?.values) ? json.embedding.values : fallbackEmbedding(text);
}

async function geminiGenerateCategories(apiKey, model, clusters) {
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
                  "You are naming semantic clusters of saved Instagram reels for a personal knowledge base. Return JSON only: {\"categories\":[{\"name\":\"...\",\"description\":\"...\",\"keywords\":[...],\"sampleItemIds\":[...],\"confidence\":0.0}]}",
              },
              {
                text: JSON.stringify({ clusters }, null, 2),
              },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
        },
      }),
    },
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini category generation failed: ${response.status} ${errorText}`.slice(0, 400));
  }

  const json = await response.json();
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  if (!text) {
    return [];
  }
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed.categories) ? parsed.categories : [];
  } catch {
    return [];
  }
}

export async function embedItem(item, config) {
  const text = textForItem(item);
  if (!text) {
    return fallbackEmbedding(item.id);
  }
  if (!config.apiKey) {
    return fallbackEmbedding(text);
  }
  return geminiEmbedText(config.apiKey, text, config.embeddingModel);
}

export async function embedQuery(query, config) {
  if (!config.apiKey) {
    return fallbackEmbedding(query);
  }
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${config.embeddingModel}:embedContent?key=${encodeURIComponent(config.apiKey)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.embeddingModel,
        content: {
          parts: [{ text: query }],
        },
        taskType: "RETRIEVAL_QUERY",
      }),
    },
  );
  if (!response.ok) {
    return fallbackEmbedding(query);
  }
  const json = await response.json();
  return Array.isArray(json.embedding?.values) ? json.embedding.values : fallbackEmbedding(query);
}

function clusterItems(items, similarityThreshold = 0.58) {
  const visited = new Set();
  const clusters = [];

  for (const item of items) {
    if (visited.has(item.id)) {
      continue;
    }

    const cluster = [item];
    visited.add(item.id);
    for (const candidate of items) {
      if (visited.has(candidate.id)) {
        continue;
      }
      const similarity = cosineSimilarity(item.embedding, candidate.embedding);
      if (similarity >= similarityThreshold) {
        cluster.push(candidate);
        visited.add(candidate.id);
      }
    }

    if (cluster.length >= 2) {
      clusters.push(cluster);
    }
  }

  return clusters.sort((left, right) => right.length - left.length);
}

function localCategoryForCluster(cluster, index) {
  const combined = cluster
    .flatMap((item) => [...(item.hashtags ?? []), ...String(item.semanticSummary ?? item.summaryText ?? "").split(/\s+/)])
    .filter(Boolean);
  const frequencies = new Map();
  for (const token of combined) {
    const normalized = normalizeText(token).replace(/^#/, "");
    if (normalized.length < 3) {
      continue;
    }
    frequencies.set(normalized, (frequencies.get(normalized) ?? 0) + 1);
  }
  const keywords = [...frequencies.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([token]) => token)
    .slice(0, 5);
  const name = keywords[0]
    ? keywords[0]
        .split(" ")
        .map((part) => part[0]?.toUpperCase() + part.slice(1))
        .join(" ")
    : `Cluster ${index + 1}`;
  return {
    id: `category-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    name,
    description: `Generated from ${cluster.length} semantically similar saved reels around ${keywords.slice(0, 3).join(", ") || "a recurring theme"}.`,
    confidence: Math.min(0.92, 0.45 + cluster.length * 0.08),
    source: "local",
    supportingItemCount: cluster.length,
    sampleItemIds: cluster.slice(0, 6).map((item) => item.id),
    keywords,
    updatedAt: new Date().toISOString(),
  };
}

export async function generateCategories(items, config) {
  const clusters = clusterItems(items);
  if (clusters.length === 0) {
    return [];
  }

  if (config.apiKey) {
    const promptClusters = clusters.slice(0, config.maxClusters).map((cluster, index) => ({
      clusterId: `cluster-${index + 1}`,
      sampleItemIds: cluster.slice(0, 6).map((item) => item.id),
      summaries: cluster.slice(0, 4).map((item) => ({
        id: item.id,
        summaryText: item.summaryText,
        creatorHandle: item.creatorHandle,
        hashtags: item.hashtags,
      })),
    }));
    const generated = await geminiGenerateCategories(config.apiKey, config.generatorModel, promptClusters);
    if (generated.length > 0) {
      return generated.slice(0, config.maxClusters).map((category, index) => ({
        id: `category-${String(category.name ?? `generated-${index + 1}`).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        name: category.name,
        description: category.description,
        confidence: Math.max(0.4, Math.min(0.98, Number(category.confidence ?? 0.72))),
        source: "gemini",
        supportingItemCount: Math.max(2, category.sampleItemIds?.length ?? 2),
        sampleItemIds: Array.isArray(category.sampleItemIds) ? category.sampleItemIds.slice(0, 8) : [],
        keywords: Array.isArray(category.keywords) ? category.keywords.slice(0, 6) : [],
        updatedAt: new Date().toISOString(),
      }));
    }
  }

  return clusters.slice(0, config.maxClusters).map((cluster, index) => localCategoryForCluster(cluster, index));
}
