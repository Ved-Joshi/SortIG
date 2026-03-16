import http from "node:http";
import { scrapeSavedReels } from "./lib/instagramScraper.mjs";
import { readStore, writeStore } from "./lib/store.mjs";
import { cosineSimilarity, embedItem, embedQuery, generateCategories } from "./lib/rag.mjs";
import { refreshSummaries } from "./lib/summarize.mjs";

const PORT = Number(process.env.SORTIG_SERVICE_PORT ?? 4318);
const HOST = process.env.SORTIG_SERVICE_HOST ?? "127.0.0.1";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY ?? "";
const EMBEDDING_MODEL = process.env.SORTIG_EMBEDDING_MODEL ?? "gemini-embedding-2-preview";
const GENERATOR_MODEL = process.env.SORTIG_GENERATOR_MODEL ?? "gemini-2.0-flash";
const MAX_CLUSTERS = Number(process.env.SORTIG_MAX_CLUSTERS ?? 8);

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    return {};
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function rebuildIndex(store) {
  const items = Object.values(store.items);
  for (const item of items) {
    item.embedding = await embedItem(item, {
      apiKey: GEMINI_API_KEY,
      embeddingModel: EMBEDDING_MODEL,
    });
    item.indexedAt = new Date().toISOString();
  }
  store.meta.embeddingModel = EMBEDDING_MODEL;
  store.meta.lastIndexedAt = new Date().toISOString();
  await writeStore(store);
  return items.length;
}

function averageEmbeddings(vectors) {
  if (vectors.length === 0) {
    return [];
  }
  const dimension = vectors[0].length;
  const accumulator = new Array(dimension).fill(0);
  for (const vector of vectors) {
    for (let index = 0; index < dimension; index += 1) {
      accumulator[index] += vector[index];
    }
  }
  return accumulator.map((value) => value / vectors.length);
}

function assignCategoriesToItems(store) {
  const items = Object.values(store.items).filter((item) => Array.isArray(item.embedding) && item.embedding.length > 0);
  const categoryCentroids = store.categories.map((category) => {
    const sampleVectors = category.sampleItemIds
      .map((itemId) => store.items[itemId]?.embedding)
      .filter((embedding) => Array.isArray(embedding) && embedding.length > 0);
    return {
      ...category,
      centroid: averageEmbeddings(sampleVectors),
    };
  });

  for (const item of items) {
    const scored = categoryCentroids
      .filter((category) => Array.isArray(category.centroid) && category.centroid.length > 0)
      .map((category) => ({
        id: category.id,
        score: cosineSimilarity(item.embedding, category.centroid),
      }))
      .sort((left, right) => right.score - left.score);

    store.items[item.id] = {
      ...item,
      categoryIds: scored.filter((entry) => entry.score >= 0.48).slice(0, 2).map((entry) => entry.id),
    };
  }
}

async function refreshCategories(store) {
  const items = Object.values(store.items).filter((item) => Array.isArray(item.embedding) && item.embedding.length > 0);
  const categories = await generateCategories(items, {
    apiKey: GEMINI_API_KEY,
    generatorModel: GENERATOR_MODEL,
    maxClusters: MAX_CLUSTERS,
  });
  store.categories = categories;
  assignCategoriesToItems(store);
  store.meta.generatorModel = GENERATOR_MODEL;
  store.meta.lastCategorizedAt = new Date().toISOString();
  await writeStore(store);
  return categories.length;
}

async function refreshAllSummaries(store, onlyMissing = false) {
  return refreshSummaries(
    store,
    {
      apiKey: GEMINI_API_KEY,
      model: GENERATOR_MODEL,
      writeStore,
    },
    onlyMissing,
  );
}

function snapshotResponse(store) {
  const items = Object.values(store.items);
  const indexedCount = items.filter((item) => Array.isArray(item.embedding) && item.embedding.length > 0).length;
  const summaryCount = items.filter((item) => typeof item.semanticSummary === "string" && item.semanticSummary.trim()).length;
  return {
    healthy: true,
    baseUrl: `http://${HOST}:${PORT}`,
    itemCount: items.length,
    indexedCount,
    summaryCount,
    embeddingModel: store.meta.embeddingModel,
    generatorModel: store.meta.generatorModel,
    categories: store.categories,
    lastIndexedAt: store.meta.lastIndexedAt,
    lastCategorizedAt: store.meta.lastCategorizedAt,
    statusMessage: GEMINI_API_KEY
      ? "Personal RAG service is running with Gemini embeddings enabled."
      : "Personal RAG service is running in local fallback mode. Set GEMINI_API_KEY to enable Gemini embeddings.",
  };
}

const server = http.createServer(async (request, response) => {
  if (!request.url) {
    sendJson(response, 404, { error: "Not found" });
    return;
  }

  if (request.method === "OPTIONS") {
    sendJson(response, 204, {});
    return;
  }

  try {
    const url = new URL(request.url, `http://${HOST}:${PORT}`);
    const store = await readStore();

    if (request.method === "GET" && url.pathname === "/health") {
      sendJson(response, 200, { ok: true, mode: GEMINI_API_KEY ? "gemini" : "fallback" });
      return;
    }

    if (request.method === "GET" && url.pathname === "/snapshot") {
      sendJson(response, 200, snapshotResponse(store));
      return;
    }

    if (request.method === "POST" && url.pathname === "/items/import") {
      const body = await readBody(request);
      const items = Array.isArray(body.items) ? body.items : [];
      for (const item of items) {
        const existing = store.items[item.id] ?? {};
        store.items[item.id] = {
          ...existing,
          ...item,
          updatedAt: item.updatedAt ?? new Date().toISOString(),
        };
      }
      await writeStore(store);
      sendJson(response, 200, { importedCount: items.length });
      return;
    }

    if (request.method === "POST" && url.pathname === "/scrape/saved") {
      const scrapedItems = await scrapeSavedReels();
      for (const item of scrapedItems) {
        const existing = store.items[item.id] ?? {};
        store.items[item.id] = {
          ...existing,
          ...item,
          updatedAt: item.importedAt ?? new Date().toISOString(),
        };
      }
      await writeStore(store);
      sendJson(response, 200, { importedCount: scrapedItems.length });
      return;
    }

    if (request.method === "GET" && url.pathname === "/items") {
      const items = Object.values(store.items).sort((left, right) => String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")));
      sendJson(response, 200, { items });
      return;
    }

    if (request.method === "POST" && url.pathname === "/summaries/refresh") {
      const body = await readBody(request);
      const updatedCount = await refreshAllSummaries(store, Boolean(body.onlyMissing));
      sendJson(response, 200, { updatedCount });
      return;
    }

    if (request.method === "POST" && url.pathname === "/pipeline/run") {
      const scrapedItems = await scrapeSavedReels();
      for (const item of scrapedItems) {
        const existing = store.items[item.id] ?? {};
        store.items[item.id] = {
          ...existing,
          ...item,
          updatedAt: item.importedAt ?? new Date().toISOString(),
        };
      }
      await writeStore(store);
      const summarizedCount = await refreshAllSummaries(store, false);
      const indexedCount = await rebuildIndex(store);
      const categoryCount = await refreshCategories(store);
      sendJson(response, 200, {
        importedCount: scrapedItems.length,
        summarizedCount,
        indexedCount,
        categoryCount,
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/index/rebuild") {
      const indexedCount = await rebuildIndex(store);
      sendJson(response, 200, { indexedCount });
      return;
    }

    if (request.method === "POST" && url.pathname === "/categories/refresh") {
      const categoryCount = await refreshCategories(store);
      sendJson(response, 200, { categoryCount });
      return;
    }

    if (request.method === "POST" && url.pathname === "/search") {
      const body = await readBody(request);
      const query = String(body.query ?? "").trim();
      const limit = Math.max(1, Math.min(20, Number(body.limit ?? 8)));
      if (!query) {
        sendJson(response, 200, { query, hits: [] });
        return;
      }
      const queryEmbedding = await embedQuery(query, {
        apiKey: GEMINI_API_KEY,
        embeddingModel: EMBEDDING_MODEL,
      });
      const hits = Object.values(store.items)
        .filter((item) => Array.isArray(item.embedding) && item.embedding.length > 0)
        .map((item) => ({
          itemId: item.id,
          score: cosineSimilarity(queryEmbedding, item.embedding),
          summaryText: item.semanticSummary ?? item.summaryText ?? item.captionText ?? "",
          creatorHandle: item.creatorHandle ?? "",
          canonicalUrl: item.canonicalUrl,
          categoryIds: item.categoryIds ?? [],
        }))
        .sort((left, right) => right.score - left.score)
        .slice(0, limit);
      sendJson(response, 200, { query, hits });
      return;
    }

    sendJson(response, 404, { error: "Not found" });
  } catch (error) {
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : "Unknown service error",
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`SortIG personal service listening on http://${HOST}:${PORT}`);
});
