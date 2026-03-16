import type { ContentRequest } from "@/lib/messages";
import type { ScanSavedPayload, ScannedSavedItem } from "@/lib/types";

function textFrom(node: Element | null | undefined): string {
  return node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function queryButtons(pattern: RegExp): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], div[tabindex="0"], svg[aria-label]'))
    .map((element) => (element.tagName.toLowerCase() === "svg" ? (element.closest("button,[role='button'],div[tabindex='0']") as HTMLElement | null) ?? element : element))
    .filter(Boolean)
    .filter((element, index, array) => array.indexOf(element) === index)
    .filter((element) =>
      pattern.test(element.innerText || "") ||
      pattern.test(element.getAttribute("aria-label") || "") ||
      pattern.test(element.getAttribute("title") || ""),
    );
}

function clickElement(element: HTMLElement | undefined | null): boolean {
  if (!element) {
    return false;
  }
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  return true;
}

function hashtagTokens(text: string): string[] {
  return Array.from(new Set(text.match(/#[a-z0-9_]+/gi) ?? [])).map((token) => token.toLowerCase());
}

function mediaTypeFromHref(href: string): ScannedSavedItem["mediaType"] {
  if (href.includes("/reel/")) {
    return "reel";
  }
  if (href.includes("/p/")) {
    return "post";
  }
  if (href.includes("/tv/")) {
    return "post";
  }
  return "unknown";
}

function resolveUrl(href: string): string {
  return new URL(href, window.location.origin).toString();
}

function mediaHrefFromElement(element: Element): string | null {
  const candidates = [
    element.getAttribute("href"),
    element.getAttribute("data-href"),
    element.getAttribute("data-link"),
    element.closest("a")?.getAttribute("href"),
    element.closest("[role='link']")?.getAttribute("href"),
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    if (/\/(reel|p|tv)\//.test(candidate)) {
      return candidate;
    }
  }

  return null;
}

function scrollCandidates(): HTMLElement[] {
  const docScroller = (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
  const candidates = [docScroller, document.documentElement, document.body, ...Array.from(document.querySelectorAll<HTMLElement>("main, section, div"))]
    .filter((element): element is HTMLElement => Boolean(element))
    .filter((element, index, array) => array.indexOf(element) === index);

  const ranked = candidates
    .map((element) => {
      const style = window.getComputedStyle(element);
      const canScrollY = /(auto|scroll|overlay)/.test(style.overflowY);
      const rect = element.getBoundingClientRect();
      const scrollDelta = Math.max(0, element.scrollHeight - element.clientHeight);
      const visibleHeight = Math.max(rect.height, element.clientHeight);
      return {
        element,
        score: (canScrollY ? 10_000 : 0) + scrollDelta + Math.min(visibleHeight, 1200) + (element.tagName === "MAIN" ? 750 : 0),
        scrollDelta,
      };
    })
    .filter((entry) => entry.scrollDelta > 120);

  if (ranked.length === 0) {
    return [docScroller];
  }

  ranked.sort((left, right) => right.score - left.score);
  return ranked.slice(0, 6).map((entry) => entry.element);
}

function scrollMetrics(scroller: HTMLElement): {
  top: number;
  height: number;
  viewport: number;
  atBottom: boolean;
} {
  const top = scroller.scrollTop ?? 0;
  const height = scroller.scrollHeight || document.documentElement.scrollHeight || 0;
  const viewport = scroller.clientHeight || window.innerHeight || 0;
  const atBottom = top + viewport >= height - 8;
  return { top, height, viewport, atBottom };
}

function normalizedTextParts(anchor: HTMLAnchorElement): { visibleText: string; altText: string } {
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
}

function extractHandle(text: string): string {
  const match = text.match(/@([a-z0-9._]+)/i);
  return match?.[1] ?? "";
}

function collectSavedItems(): ScannedSavedItem[] {
  const map = new Map<string, ScannedSavedItem>();
  const directAnchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).filter((anchor) =>
    /\/(reel|p|tv)\//.test(anchor.getAttribute("href") || ""),
  );
  const roleLinks = Array.from(document.querySelectorAll<HTMLElement>('[role="link"], [tabindex="0"], article, main img'))
    .map((element) => {
      const href = mediaHrefFromElement(element);
      if (!href) {
        return null;
      }
      const anchor = (element.closest("a") as HTMLAnchorElement | null) ?? document.createElement("a");
      anchor.href = href;
      return anchor;
    })
    .filter((anchor): anchor is HTMLAnchorElement => Boolean(anchor));
  const anchors = [...directAnchors, ...roleLinks].filter((anchor, index, array) => {
    const href = anchor.getAttribute("href") || anchor.href;
    return Boolean(href) && array.findIndex((entry) => (entry.getAttribute("href") || entry.href) === href) === index;
  });

  for (const anchor of anchors) {
    const href = anchor.getAttribute("href") || anchor.href;
    if (!href) {
      continue;
    }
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
      subtitleText: "",
      ocrText: "",
      audioTranscript: "",
      enrichedText: "",
      summaryText: "",
      enrichmentDiagnostics: [],
      languageHints: [],
      diagnostics: [window.location.pathname.includes("/saved") ? "saved-scan" : "non-saved-scan"],
    });
  }

  return [...map.values()];
}

async function reportProgress(message: ContentRequest & { type: "SCAN_SAVED" }, discoveredCount: number, scrollCount: number, lastMessage: string): Promise<void> {
  if (!message.jobId) {
    return;
  }
  try {
    await chrome.runtime.sendMessage({
      type: "REPORT_IMPORT_PROGRESS",
      jobId: message.jobId,
      discoveredCount,
      scrollCount,
      lastMessage,
    });
  } catch {
    // Ignore if the service worker is unavailable.
  }
}

function aggregateMetrics(scrollers: HTMLElement[]): {
  height: number;
  top: number;
  viewport: number;
  atBottom: boolean;
} {
  const metrics = scrollers.map((scroller) => scrollMetrics(scroller));
  const maxHeight = Math.max(...metrics.map((metric) => metric.height), document.documentElement.scrollHeight, document.body.scrollHeight);
  const maxTop = Math.max(...metrics.map((metric) => metric.top), window.scrollY, 0);
  const maxViewport = Math.max(...metrics.map((metric) => metric.viewport), window.innerHeight, 0);
  const allAtBottom = metrics.every((metric) => metric.atBottom) && window.innerHeight + window.scrollY >= maxHeight - 8;
  return {
    height: maxHeight,
    top: maxTop,
    viewport: maxViewport,
    atBottom: allAtBottom,
  };
}

function advanceScroll(scrollers: HTMLElement[], targetTop: number): boolean {
  let moved = false;

  for (const scroller of scrollers) {
    const beforeTop = scroller.scrollTop ?? 0;
    if (typeof scroller.scrollTo === "function") {
      scroller.scrollTo({
        top: targetTop,
        behavior: "auto",
      });
    } else {
      scroller.scrollTop = targetTop;
    }
    if ((scroller.scrollTop ?? 0) !== beforeTop) {
      moved = true;
    }
  }

  const beforeWindowY = window.scrollY;
  try {
    window.scrollTo(0, targetTop);
    if (window.scrollY !== beforeWindowY) {
      moved = true;
    }
  } catch {
    // JSDOM and some embedded contexts may not implement window scrolling.
  }

  return moved;
}

async function waitForLazyLoad(scrollers: HTMLElement[], pauseMs: number): Promise<{
  sawGrowth: boolean;
  finalHeight: number;
  finalAnchorCount: number;
}> {
  let previousHeight = aggregateMetrics(scrollers).height;
  let previousAnchorCount = collectSavedItems().length;
  let sawGrowth = false;

  // Instagram often appends the next batch a bit after the scroll event.
  for (let round = 0; round < 6; round += 1) {
    await wait(pauseMs);
    const nextHeight = aggregateMetrics(scrollers).height;
    const nextAnchorCount = collectSavedItems().length;
    if (nextHeight > previousHeight || nextAnchorCount > previousAnchorCount) {
      sawGrowth = true;
    }
    if (nextHeight === previousHeight && nextAnchorCount === previousAnchorCount) {
      return {
        sawGrowth,
        finalHeight: nextHeight,
        finalAnchorCount: nextAnchorCount,
      };
    }
    previousHeight = nextHeight;
    previousAnchorCount = nextAnchorCount;
  }

  return {
    sawGrowth,
    finalHeight: previousHeight,
    finalAnchorCount: previousAnchorCount,
  };
}

export async function scanSavedGrid(message: Extract<ContentRequest, { type: "SCAN_SAVED" }>): Promise<{ payload: ScanSavedPayload; warnings: string[] }> {
  const warnings: string[] = [];
  const results = new Map<string, ScannedSavedItem>();
  const maxScrolls = message.maxScrolls ?? 18;
  const pauseMs = message.pauseMs ?? 500;
  const idleRounds = message.idleRounds ?? 3;
  const scrollers = scrollCandidates();
  const minProbeScrolls = 6;

  if (!window.location.pathname.includes("/saved")) {
    warnings.push("Open your Instagram Saved page before running an import for the best results.");
  }

  let previousCount = 0;
  let staleRounds = 0;
  let bottomStableRounds = 0;
  let scrollCount = 0;

  for (let step = 0; step <= maxScrolls; step += 1) {
    for (const item of collectSavedItems()) {
      results.set(item.canonicalUrl, item);
    }

    const discoveredCount = results.size;
    const before = aggregateMetrics(scrollers);
    await reportProgress(
      message,
      discoveredCount,
      scrollCount,
      `Scanned ${discoveredCount} unique saved items${before.atBottom ? " at the current bottom" : ""}.`,
    );

    if (discoveredCount === previousCount) {
      staleRounds += 1;
    } else {
      staleRounds = 0;
      previousCount = discoveredCount;
    }

    if (before.atBottom && staleRounds >= idleRounds) {
      bottomStableRounds += 1;
    } else {
      bottomStableRounds = 0;
    }

    if ((results.size > 0 && bottomStableRounds >= idleRounds) || step === maxScrolls) {
      break;
    }

    const targetTop = Math.max(before.height, before.top + Math.max(before.viewport * 0.95, 1000));
    const moved = advanceScroll(scrollers, targetTop);
    scrollCount += 1;
    const settled = await waitForLazyLoad(scrollers, pauseMs);
    const after = aggregateMetrics(scrollers);

    if (
      results.size > 0 &&
      after.atBottom &&
      !settled.sawGrowth &&
      settled.finalAnchorCount === discoveredCount &&
      settled.finalHeight === before.height
    ) {
      bottomStableRounds += 1;
    } else if (settled.sawGrowth || settled.finalAnchorCount > discoveredCount || settled.finalHeight > before.height) {
      bottomStableRounds = 0;
      staleRounds = 0;
    } else if (!moved && after.top === before.top && !after.atBottom && step >= minProbeScrolls) {
      warnings.push("SortIG could not move any Instagram scroll container further during import.");
      break;
    } else if (results.size === 0 && step < minProbeScrolls) {
      // Keep probing even if the first few scans are empty; Instagram often hydrates late.
      staleRounds = 0;
      bottomStableRounds = 0;
    }
  }

  if (results.size === 0) {
    const imageCount = document.querySelectorAll("img").length;
    warnings.push(
      imageCount > 0
        ? "SortIG found page imagery but no importable Instagram media links in the current DOM."
        : "No Instagram reel/post anchors were detected in the current DOM.",
    );
  }

  return {
    payload: {
      items: [...results.values()],
      discoveredCount: results.size,
      scrollCount,
    },
    warnings,
  };
}

export async function extractItemMetadata(): Promise<ScannedSavedItem | null> {
  const canonicalAnchor = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  const metaDescription = document.querySelector<HTMLMetaElement>('meta[name="description"]')?.content ?? "";
  const article = document.querySelector("article");
  const caption = textFrom(article);
  const altText = article?.querySelector("img")?.getAttribute("alt") ?? "";
  const image = article?.querySelector<HTMLImageElement>("img")?.src ?? "";
  const combinedText = [caption, metaDescription, altText].join(" ").trim();

  if (!window.location.pathname.match(/^\/(reel|p)\//)) {
    return null;
  }

  return {
    canonicalUrl: canonicalAnchor?.href ?? window.location.href,
    mediaType: mediaTypeFromHref(window.location.pathname),
    creatorHandle: extractHandle(combinedText),
    captionText: caption,
    hashtags: hashtagTokens(combinedText),
    thumbnailUrl: image,
    visibleText: combinedText,
    altText,
    subtitleText: "",
    ocrText: "",
    audioTranscript: "",
    enrichedText: "",
    summaryText: "",
    enrichmentDiagnostics: [],
    languageHints: [],
    diagnostics: ["page-capture"],
  };
}

export async function closeDialog(): Promise<void> {
  const closeButton =
    queryButtons(/close|done|cancel|not now/i)[0] ??
    (document.querySelector('[aria-label*="Close" i]') as HTMLElement | null);
  clickElement(closeButton);
  await wait(250);
}

export async function ensureCollection(collectionName: string): Promise<{ ok: boolean; message?: string }> {
  const matcher = new RegExp(collectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const existing = queryButtons(matcher)[0];
  if (existing) {
    return { ok: true };
  }

  const createTrigger =
    queryButtons(/new collection|create collection|new folder/i)[0] ??
    (document.querySelector('[aria-label*="New collection" i], [aria-label*="Create collection" i]') as HTMLElement | null);

  if (!clickElement(createTrigger)) {
    return { ok: false, message: "Could not find the collection creation control in Instagram's dialog." };
  }

  await wait(450);

  const input =
    document.querySelector<HTMLInputElement>('input[aria-label*="collection" i]') ??
    document.querySelector<HTMLInputElement>('input[name*="collection" i]') ??
    document.querySelector<HTMLInputElement>("input");
  if (!input) {
    return { ok: false, message: "Could not find the collection name input." };
  }

  input.focus();
  input.value = collectionName;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));

  const confirm = queryButtons(/done|create|save/i)[0];
  if (!clickElement(confirm)) {
    return { ok: false, message: "Could not confirm creation of the collection." };
  }

  await wait(900);
  return { ok: true };
}

async function openCollectionDialog(): Promise<boolean> {
  const candidate =
    queryButtons(/save|saved|collection/i)[0] ??
    (document.querySelector('[aria-label*="Save" i], [title*="Save" i], [aria-label*="Collection" i]') as HTMLElement | null);
  return clickElement(candidate);
}

export async function assignToCollection(collectionName: string, _attempt = 1): Promise<{ ok: boolean; message?: string }> {
  if (!(await openCollectionDialog())) {
    return { ok: false, message: "Could not open the Instagram collection picker." };
  }

  await wait(750);

  const ensured = await ensureCollection(collectionName);
  if (!ensured.ok) {
    await closeDialog();
    return ensured;
  }

  const matcher = new RegExp(collectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const option = queryButtons(matcher)[0];
  if (!clickElement(option)) {
    await closeDialog();
    return { ok: false, message: `Could not locate the collection "${collectionName}" in the picker.` };
  }

  await wait(500);
  await closeDialog();
  return { ok: true };
}

let lastCapture = "";
let captureTimer = 0;

function shouldWatchSaveClick(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const clickable = target.closest('button,[role="button"],svg[aria-label],div[tabindex="0"]');
  if (!clickable) {
    return false;
  }
  const label = [clickable.getAttribute("aria-label"), clickable.getAttribute("title"), textFrom(clickable)].join(" ");
  return /\bsave\b|\bsaved\b/i.test(label);
}

export function installAutoCaptureWatcher(): void {
  document.addEventListener(
    "click",
    (event) => {
      if (!shouldWatchSaveClick(event.target)) {
        return;
      }

      window.clearTimeout(captureTimer);
      captureTimer = window.setTimeout(async () => {
        const metadata = await extractItemMetadata();
        if (!metadata || metadata.canonicalUrl === lastCapture) {
          return;
        }
        lastCapture = metadata.canonicalUrl;
        try {
          await chrome.runtime.sendMessage({ type: "CAPTURE_CURRENT_ITEM", item: metadata });
        } catch {
          // Ignore transient runtime issues.
        }
      }, 1000);
    },
    true,
  );
}
