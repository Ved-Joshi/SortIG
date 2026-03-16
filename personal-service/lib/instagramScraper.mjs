import path from "node:path";
import { chromium } from "playwright";

const profileDir = path.resolve(process.cwd(), "personal-service", "data", "chrome-profile");
let contextPromise = null;

function cleanText(input) {
  return String(input ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

async function getContext() {
  if (!contextPromise) {
    contextPromise = chromium.launchPersistentContext(profileDir, {
      headless: false,
      viewport: { width: 1440, height: 960 },
    });
  }
  return contextPromise;
}

async function getPage() {
  const context = await getContext();
  const existing = context.pages()[0];
  if (existing) {
    return existing;
  }
  return context.newPage();
}

async function ensureLoggedIn(page) {
  await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded" });
  const currentUrl = page.url();
  if (/accounts\/login/i.test(currentUrl)) {
    console.log("SortIG scraper: waiting for manual Instagram login in the opened browser window.");
    await page.waitForURL((url) => !/accounts\/login/i.test(String(url)), {
      timeout: 300000,
    });
  }
}

async function openSavedPage(page) {
  const candidates = [
    "https://www.instagram.com/saved/",
    "https://www.instagram.com/explore/saved/",
    "https://www.instagram.com/your_activity/interactions/saved/",
  ];

  for (const candidate of candidates) {
    await page.goto(candidate, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1200);
    if (/saved/i.test(page.url()) || /saved/i.test(await page.title())) {
      return;
    }
  }

  throw new Error("Could not navigate to an Instagram Saved page. Open the browser window and verify your account/session.");
}

function extractShortcodeFromUrl(url) {
  const match = String(url).match(/\/(reel|p|tv)\/([^/?#]+)/i);
  return match?.[2] ?? `item-${Date.now()}`;
}

async function collectSavedItems(page) {
  return page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
    const textFrom = (node) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const hashtagTokens = (text) => Array.from(new Set(text.match(/#[a-z0-9_]+/gi) ?? [])).map((token) => token.toLowerCase());
    const mediaTypeFromHref = (href) => {
      if (href.includes("/reel/")) return "reel";
      if (href.includes("/p/") || href.includes("/tv/")) return "post";
      return "unknown";
    };
    const resolveUrl = (href) => new URL(href, window.location.origin).toString();
    const mediaHrefFromElement = (element) => {
      const candidates = [
        element.getAttribute("href"),
        element.getAttribute("data-href"),
        element.closest("a")?.getAttribute("href"),
      ].filter(Boolean);
      return candidates.find((candidate) => /\/(reel|p|tv)\//.test(candidate)) ?? null;
    };
    const extractHandle = (text) => text.match(/@([a-z0-9._]+)/i)?.[1] ?? "";
    const normalizedTextParts = (anchor) => {
      const article = anchor.closest("article, section, div[role='presentation'], li, div");
      const altText = article?.querySelector("img")?.getAttribute("alt") ?? "";
      const captions = [
        article?.getAttribute("aria-label") ?? "",
        altText,
        textFrom(article),
        textFrom(article?.previousElementSibling ?? null),
        textFrom(article?.nextElementSibling ?? null),
      ];
      return {
        visibleText: captions.join(" ").replace(/\s+/g, " ").trim(),
        altText,
      };
    };
    const collectSaved = () => {
      const map = new Map();
      const directAnchors = Array.from(document.querySelectorAll("a[href]")).filter((anchor) =>
        /\/(reel|p|tv)\//.test(anchor.getAttribute("href") || ""),
      );
      const roleLinks = Array.from(document.querySelectorAll("[role='link'], [tabindex='0'], article, main img"))
        .map((element) => {
          const href = mediaHrefFromElement(element);
          if (!href) return null;
          const anchor = element.closest("a") ?? document.createElement("a");
          anchor.href = href;
          return anchor;
        })
        .filter(Boolean);
      const anchors = [...directAnchors, ...roleLinks].filter((anchor, index, array) => {
        const href = anchor.getAttribute("href") || anchor.href;
        return Boolean(href) && array.findIndex((entry) => (entry.getAttribute("href") || entry.href) === href) === index;
      });

      for (const anchor of anchors) {
        const href = anchor.getAttribute("href") || anchor.href;
        if (!href) continue;
        const { visibleText, altText } = normalizedTextParts(anchor);
        const canonicalUrl = resolveUrl(href);
        map.set(canonicalUrl, {
          canonicalUrl,
          mediaType: mediaTypeFromHref(href),
          creatorHandle: extractHandle(visibleText),
          captionText: visibleText,
          hashtags: hashtagTokens(visibleText),
          thumbnailUrl: anchor.querySelector("img")?.src ?? "",
          visibleText,
          altText,
        });
      }

      return [...map.values()];
    };

    const results = new Map();
    let stableRounds = 0;
    let previousCount = 0;

    for (let step = 0; step < 80; step += 1) {
      for (const item of collectSaved()) {
        results.set(item.canonicalUrl, item);
      }
      const nextCount = results.size;
      if (nextCount === previousCount) {
        stableRounds += 1;
      } else {
        stableRounds = 0;
        previousCount = nextCount;
      }
      window.scrollTo(0, document.body.scrollHeight);
      await wait(900);
      if (stableRounds >= 4) {
        break;
      }
    }

    return [...results.values()];
  });
}

async function hydrateItemDetails(page, item) {
  await page.goto(item.canonicalUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(900);
  const details = await page.evaluate(() => {
    const cleanText = (input) =>
      String(input ?? "")
        .replace(/\s+/g, " ")
        .trim();
    const textFrom = (node) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const article = document.querySelector("article");
    const metaDescription = document.querySelector("meta[name='description']")?.getAttribute("content") ?? "";
    const ogDescription = document.querySelector("meta[property='og:description']")?.getAttribute("content") ?? "";
    const canonical = document.querySelector("link[rel='canonical']")?.getAttribute("href") ?? window.location.href;
    const title = document.querySelector("title")?.textContent ?? "";
    const altText = article?.querySelector("img")?.getAttribute("alt") ?? "";
    const visibleText = cleanText([textFrom(article), metaDescription, ogDescription, title].join(" "));
    return {
      canonicalUrl: canonical,
      captionText: textFrom(article),
      visibleText,
      altText,
      thumbnailUrl: article?.querySelector("img")?.getAttribute("src") ?? "",
    };
  });

  const mergedVisibleText = cleanText([item.visibleText, details.visibleText].join(" "));
  const mergedCaption = cleanText([item.captionText, details.captionText].join(" "));
  return {
    ...item,
    canonicalUrl: details.canonicalUrl || item.canonicalUrl,
    captionText: mergedCaption,
    visibleText: mergedVisibleText,
    altText: details.altText || item.altText,
    thumbnailUrl: details.thumbnailUrl || item.thumbnailUrl,
  };
}

export async function scrapeSavedReels() {
  const page = await getPage();
  await ensureLoggedIn(page);
  await openSavedPage(page);
  const basicItems = await collectSavedItems(page);
  const enriched = [];

  for (const basicItem of basicItems) {
    const detailed = await hydrateItemDetails(page, basicItem);
    enriched.push({
      id: extractShortcodeFromUrl(detailed.canonicalUrl),
      shortcode: extractShortcodeFromUrl(detailed.canonicalUrl),
      mediaType: detailed.mediaType,
      canonicalUrl: detailed.canonicalUrl,
      creatorHandle: detailed.creatorHandle,
      captionText: detailed.captionText,
      visibleText: detailed.visibleText,
      altText: detailed.altText,
      thumbnailUrl: detailed.thumbnailUrl,
      hashtags: detailed.hashtags,
      importedAt: new Date().toISOString(),
    });
  }

  return enriched;
}
