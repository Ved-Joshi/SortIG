import fs from "node:fs/promises";
import path from "node:path";

const dataDir = path.resolve(process.cwd(), "personal-service", "data");
const storePath = path.join(dataDir, "store.json");

function defaultStore() {
  return {
    items: {},
    categories: [],
    meta: {
      embeddingModel: "gemini-embedding-2-preview",
      generatorModel: "gemini-2.0-flash",
      lastIndexedAt: null,
      lastCategorizedAt: null,
    },
  };
}

export async function readStore() {
  await fs.mkdir(dataDir, { recursive: true });
  try {
    const raw = await fs.readFile(storePath, "utf8");
    const parsed = JSON.parse(raw);
    return {
      ...defaultStore(),
      ...parsed,
      items: parsed.items ?? {},
      categories: parsed.categories ?? [],
      meta: {
        ...defaultStore().meta,
        ...(parsed.meta ?? {}),
      },
    };
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return defaultStore();
    }
    throw error;
  }
}

export async function writeStore(store) {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(storePath, JSON.stringify(store, null, 2));
}

export async function resetStore() {
  await writeStore(defaultStore());
}
