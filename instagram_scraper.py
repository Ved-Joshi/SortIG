from __future__ import annotations

import mimetypes
import re
import time
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import requests
from playwright.sync_api import Page
from tenacity import retry, stop_after_attempt, wait_fixed

from chrome_session import close_connection, connect_to_chrome, ensure_instagram_login
from config import IMAGES_DIR, INSTAGRAM_SAVED_URL, REELS_DIR, THUMBS_DIR, TMP_DIR
from ingest import fetch_items


@dataclass
class ScrapedItem:
  instagram_shortcode: str
  canonical_url: str
  media_type: str
  creator_handle: str
  caption_text: str
  visible_text: str
  hashtags: List[str]
  thumbnail_url: str
  local_media_path: str | None = None
  local_thumb_path: str | None = None
  media_download_status: str = "pending"
  metadata: Dict | None = None


@dataclass
class ObservedMedia:
  url: str
  content_type: str
  resource_type: str
  content_length: int
  observed_at: float


def clean_text(value: str | None) -> str:
  return re.sub(r"\s+", " ", value or "").strip()


def hashtags_from_text(text: str) -> List[str]:
  return sorted(set(match.lower() for match in re.findall(r"#[a-z0-9_]+", text, flags=re.IGNORECASE)))


def shortcode_from_url(url: str) -> str:
  match = re.search(r"/(reel|p|tv)/([^/?#]+)/?", url)
  return match.group(2) if match else f"item-{int(time.time() * 1000)}"


def media_type_from_url(url: str) -> str:
  if "/reel/" in url:
    return "reel"
  if "/tv/" in url:
    return "video"
  if "/p/" in url:
    return "post"
  return "image"


def is_video_signal(url: str | None = None, content_type: str | None = None) -> bool:
  return bool(
    (content_type and "video" in content_type.lower())
    or (url and re.search(r"\.mp4(?:$|\?)", url, flags=re.IGNORECASE))
  )


def is_image_signal(url: str | None = None, content_type: str | None = None) -> bool:
  return bool(
    (content_type and "image" in content_type.lower())
    or (url and re.search(r"\.(png|jpe?g|webp)(?:$|\?)", url, flags=re.IGNORECASE))
  )


def is_downloadable_url(url: str | None) -> bool:
  return bool(url and re.match(r"^https?://", url, flags=re.IGNORECASE))


def infer_media_type(
  canonical_url: str,
  current_media_type: str,
  media_url: str | None,
  content_type: str | None,
  details: Dict[str, str],
  observed: List[ObservedMedia],
) -> str:
  if "/reel/" in canonical_url or current_media_type == "reel":
    return "reel"

  has_video = bool(details.get("video_url")) or any(is_video_signal(entry.url, entry.content_type) for entry in observed)
  has_image = bool(details.get("image_url")) or any(is_image_signal(entry.url, entry.content_type) for entry in observed)

  if is_video_signal(media_url, content_type) or has_video:
    return "video"
  if is_image_signal(media_url, content_type) or has_image:
    return "image"
  return current_media_type


def extension_for_url(url: str, content_type: str) -> str:
  guessed = mimetypes.guess_extension(content_type.split(";")[0].strip()) if content_type else None
  if guessed:
    return guessed
  match = re.search(r"\.(mp4|jpg|jpeg|png|webp)(?:$|\?)", url, flags=re.IGNORECASE)
  return f".{match.group(1).lower()}" if match else ".bin"


def sanitize_media_url(url: str) -> str:
  parts = urlsplit(url)
  filtered_query = [
    (key, value)
    for key, value in parse_qsl(parts.query, keep_blank_values=True)
    if key.lower() not in {"bytestart", "byteend"}
  ]
  return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(filtered_query), parts.fragment))


def ensure_saved_page(page: Page) -> None:
  page.goto(INSTAGRAM_SAVED_URL, wait_until="domcontentloaded")
  time.sleep(2)
  normalized_target = INSTAGRAM_SAVED_URL.rstrip("/")
  normalized_current = page.url.rstrip("/")
  if normalized_current == normalized_target:
    return
  if "/saved/" in normalized_current:
    return
  raise RuntimeError(
    f"Could not navigate to the configured Instagram Saved URL: {INSTAGRAM_SAVED_URL}. "
    f"Current page after navigation was: {page.url}"
  )


def scan_saved_grid(
  page: Page,
  max_scrolls: int = 80,
  pause_ms: int = 900,
  existing_shortcodes: Optional[List[str]] = None,
  stop_after_existing_streak: int = 5,
) -> List[Dict]:
  script = """
  async ({ maxScrolls, pauseMs, existingShortcodes, stopAfterExistingStreak }) => {
    const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
    const textFrom = (node) => node?.textContent?.replace(/\\s+/g, " ").trim() ?? "";
    const hashtagTokens = (text) => Array.from(new Set(text.match(/#[a-z0-9_]+/gi) ?? [])).map((token) => token.toLowerCase());
    const shortcodeFromHref = (href) => {
      const match = href.match(/\\/(reel|p|tv)\\/([^/?#]+)\\/?/);
      return match ? match[2] : "";
    };
    const mediaHrefFromElement = (element) => {
      const candidates = [
        element.getAttribute("href"),
        element.getAttribute("data-href"),
        element.closest("a")?.getAttribute("href"),
      ].filter(Boolean);
      return candidates.find((candidate) => /\\/(reel|p|tv)\\//.test(candidate)) ?? null;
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
        visibleText: captions.join(" ").replace(/\\s+/g, " ").trim(),
        altText,
      };
    };
    const resolveUrl = (href) => new URL(href, window.location.origin).toString();
    const mediaTypeFromHref = (href) => {
      if (href.includes("/reel/")) return "reel";
      if (href.includes("/p/") || href.includes("/tv/")) return "post";
      return "image";
    };
    const collectSaved = () => {
      const map = new Map();
      const directAnchors = Array.from(document.querySelectorAll("a[href]")).filter((anchor) =>
        /\\/(reel|p|tv)\\//.test(anchor.getAttribute("href") || ""),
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
        const canonicalUrl = resolveUrl(href);
        const { visibleText, altText } = normalizedTextParts(anchor);
        map.set(canonicalUrl, {
          canonical_url: canonicalUrl,
          media_type: mediaTypeFromHref(href),
          creator_handle: extractHandle(visibleText),
          caption_text: visibleText,
          visible_text: visibleText,
          hashtags: hashtagTokens(visibleText),
          thumbnail_url: anchor.querySelector("img")?.src ?? "",
          alt_text: altText,
        });
      }
      return [...map.values()];
    };
    const results = new Map();
    const existingSet = new Set(existingShortcodes || []);
    let previousCount = 0;
    let stableRounds = 0;
    let existingStreak = 0;
    for (let step = 0; step < maxScrolls; step += 1) {
      let shouldStop = false;
      for (const item of collectSaved()) {
        const shortcode = shortcodeFromHref(item.canonical_url);
        const alreadyKnown = Boolean(shortcode) && existingSet.has(shortcode);
        results.set(item.canonical_url, item);
        if (alreadyKnown) {
          existingStreak += 1;
          if (existingStreak >= stopAfterExistingStreak) {
            shouldStop = true;
            break;
          }
        } else {
          existingStreak = 0;
        }
      }
      const count = results.size;
      if (count === previousCount) {
        stableRounds += 1;
      } else {
        stableRounds = 0;
        previousCount = count;
      }
      window.scrollTo(0, document.body.scrollHeight);
      await wait(pauseMs);
      if (stableRounds >= 4 || shouldStop) break;
    }
    return [...results.values()];
  }
  """
  return page.evaluate(
    script,
    {
      "maxScrolls": max_scrolls,
      "pauseMs": pause_ms,
      "existingShortcodes": existing_shortcodes or [],
      "stopAfterExistingStreak": stop_after_existing_streak,
    },
  )


def build_authenticated_session(page: Page) -> requests.Session:
  session = requests.Session()
  for cookie in page.context.cookies():
    session.cookies.set(cookie["name"], cookie["value"], domain=cookie["domain"], path=cookie["path"])
  user_agent = page.evaluate("() => navigator.userAgent")
  session.headers.update({"User-Agent": user_agent})
  return session


def rank_observed_media(observed: List[ObservedMedia], want_video: bool) -> List[ObservedMedia]:
  filtered = [
    entry
    for entry in observed
    if is_downloadable_url(entry.url)
    and (is_video_signal(entry.url, entry.content_type) if want_video else is_image_signal(entry.url, entry.content_type))
  ]

  def score(entry: ObservedMedia) -> Tuple[int, int, float]:
    resource_priority = 2 if entry.resource_type == "media" else 1 if entry.resource_type in {"fetch", "xhr"} else 0
    return (resource_priority, entry.content_length, entry.observed_at)

  return sorted(filtered, key=score, reverse=True)


def candidate_media_url(media_type: str, dom_media: Dict[str, str], observed: List[ObservedMedia]) -> Tuple[Optional[str], Optional[str]]:
  if dom_media.get("video") and is_downloadable_url(dom_media.get("video")):
    return dom_media["video"], "video/mp4"
  ranked_videos = rank_observed_media(observed, want_video=True)
  if ranked_videos:
    best = ranked_videos[0]
    return best.url, best.content_type or "video/mp4"
  if dom_media.get("image") and is_downloadable_url(dom_media.get("image")):
    return dom_media["image"], "image/jpeg"
  ranked_images = rank_observed_media(observed, want_video=False)
  if ranked_images:
    best = ranked_images[0]
    return best.url, best.content_type or "image/jpeg"
  return None, None


def should_require_video(item: ScrapedItem) -> bool:
  return item.media_type in {"reel", "video"}


def prime_video_capture(page: Page) -> None:
  script = """
  async () => {
    const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    const clickable = buttons.find((node) => {
      const label = (node.getAttribute('aria-label') || node.textContent || '').toLowerCase();
      return /play|unmute|watch/.test(label);
    });
    if (clickable) {
      clickable.click();
      await wait(600);
    }
    const video = document.querySelector('video');
    if (video) {
      try {
        video.muted = true;
        const playPromise = video.play?.();
        if (playPromise && typeof playPromise.then === 'function') {
          await playPromise.catch(() => {});
        }
      } catch (error) {}
      await wait(1200);
      return true;
    }
    return false;
  }
  """
  try:
    page.evaluate(script)
  except Exception:
    return


def detail_metadata(page: Page) -> Dict[str, str]:
  script = """
  () => {
    const textFrom = (node) => node?.textContent?.replace(/\\s+/g, " ").trim() ?? "";
    const firstMatch = (text, patterns) => {
      for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) return match;
      }
      return null;
    };
    const article = document.querySelector("article");
    const caption = textFrom(article);
    const metaDescription = document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "";
    const ogDescription = document.querySelector('meta[property="og:description"]')?.getAttribute("content") ?? "";
    const canonicalUrl = document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? window.location.href;
    const title = document.querySelector("title")?.textContent ?? "";
    const image = article?.querySelector("img")?.getAttribute("src") ?? "";
    const altText = article?.querySelector("img")?.getAttribute("alt") ?? "";
    const videoNode = article?.querySelector("video") ?? document.querySelector("video");
    const video = videoNode?.getAttribute("src") ?? videoNode?.currentSrc ?? "";
    const ogVideo = document.querySelector('meta[property="og:video"]')?.getAttribute("content") ?? "";
    const ogVideoSecure = document.querySelector('meta[property="og:video:secure_url"]')?.getAttribute("content") ?? "";
    const imageMeta = document.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? image;
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"], script[type="application/json"], script'));
    let scriptVideo = "";
    let scriptImage = "";
    const videoPatterns = [
      new RegExp('https?://[^"\\\\s]+\\\\.mp4[^"\\\\s]*', 'i'),
      new RegExp('"video_url":"([^"]+)"', 'i'),
      new RegExp('"contentUrl":"([^"]+\\\\.mp4[^"]*)"', 'i'),
    ];
    const imagePatterns = [
      new RegExp('https?://[^"\\\\s]+\\\\.(?:jpg|jpeg|png|webp)[^"\\\\s]*', 'i'),
      new RegExp('"display_url":"([^"]+)"', 'i'),
      new RegExp('"thumbnailUrl":"([^"]+)"', 'i'),
    ];
    for (const script of scripts) {
      const text = script.textContent || "";
      if (!scriptVideo) {
        const videoMatch = firstMatch(text, videoPatterns);
        if (videoMatch) {
          scriptVideo = (videoMatch[1] || videoMatch[0] || "").replace(/\\\\u0026/g, "&").replace(/\\\\\\//g, "/");
        }
      }
      if (!scriptImage) {
        const imageMatch = firstMatch(text, imagePatterns);
        if (imageMatch) {
          scriptImage = (imageMatch[1] || imageMatch[0] || "").replace(/\\\\u0026/g, "&").replace(/\\\\\\//g, "/");
        }
      }
      if (scriptVideo && scriptImage) break;
    }
    const visibleText = [caption, metaDescription, ogDescription, title, altText].join(" ").replace(/\\s+/g, " ").trim();
    const handle = visibleText.match(/@([a-z0-9._]+)/i)?.[1] ?? "";
    return {
      canonical_url: canonicalUrl,
      caption_text: caption,
      visible_text: visibleText,
      creator_handle: handle,
      thumbnail_url: imageMeta,
      image_url: imageMeta || scriptImage || image,
      video_url: video || ogVideoSecure || ogVideo || scriptVideo,
    };
  }
  """
  return page.evaluate(script)


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def download_media(page: Page, item: ScrapedItem, media_url: str, content_type: str) -> Tuple[str, str]:
  session = build_authenticated_session(page)
  sanitized_url = sanitize_media_url(media_url)
  response = session.get(sanitized_url, timeout=30, stream=True)
  response.raise_for_status()

  extension = extension_for_url(sanitized_url, response.headers.get("content-type", content_type))
  if item.media_type in {"reel", "video"}:
    target_dir = REELS_DIR
  else:
    target_dir = IMAGES_DIR
  target_dir.mkdir(parents=True, exist_ok=True)
  file_path = target_dir / f"{item.instagram_shortcode}{extension}"
  total_bytes = 0
  with open(file_path, "wb") as output:
    for chunk in response.iter_content(chunk_size=1024 * 128):
      if not chunk:
        continue
      output.write(chunk)
      total_bytes += len(chunk)

  actual_content_type = response.headers.get("content-type", content_type)
  if item.media_type in {"reel", "video"} and total_bytes < 1024 * 32:
    file_path.unlink(missing_ok=True)
    raise RuntimeError(
      f"Downloaded video is too small to be valid ({total_bytes} bytes). "
      f"Original URL may have been a preview range URL: {media_url}"
    )

  return str(file_path), actual_content_type


def download_thumbnail(page: Page, item: ScrapedItem) -> Optional[str]:
  if not item.thumbnail_url:
    return None
  session = build_authenticated_session(page)
  response = session.get(item.thumbnail_url, timeout=30)
  if not response.ok:
    return None
  THUMBS_DIR.mkdir(parents=True, exist_ok=True)
  extension = extension_for_url(item.thumbnail_url, response.headers.get("content-type", "image/jpeg"))
  thumb_path = THUMBS_DIR / f"{item.instagram_shortcode}{extension}"
  thumb_path.write_bytes(response.content)
  return str(thumb_path)


def hydrate_item(page: Page, raw_item: Dict) -> ScrapedItem:
  observed: List[ObservedMedia] = []

  def on_response(response) -> None:
    try:
      headers = response.headers
      content_type = headers.get("content-type", "")
      resource_type = response.request.resource_type
      if "video" in content_type or "image" in content_type or re.search(r"\.(mp4|jpe?g|png|webp)(?:$|\?)", response.url):
        try:
          content_length = int(headers.get("content-length", "0") or 0)
        except ValueError:
          content_length = 0
        observed.append(
          ObservedMedia(
            url=response.url,
            content_type=content_type,
            resource_type=resource_type,
            content_length=content_length,
            observed_at=time.time(),
          )
        )
    except Exception:
      return

  page.on("response", on_response)
  page.goto(raw_item["canonical_url"], wait_until="domcontentloaded")
  time.sleep(2)
  # Avoid associating opportunistic preloaded media from initial navigation.
  observed.clear()
  prime_video_capture(page)
  time.sleep(1.5)
  details = detail_metadata(page)
  try:
    page.remove_listener("response", on_response)
  except Exception:
    pass

  visible_text = clean_text(" ".join([raw_item.get("visible_text", ""), details.get("visible_text", "")]))
  caption_text = clean_text(" ".join([raw_item.get("caption_text", ""), details.get("caption_text", "")]))
  creator_handle = details.get("creator_handle") or raw_item.get("creator_handle", "")
  canonical_url = details.get("canonical_url") or raw_item["canonical_url"]
  media_type = raw_item.get("media_type") or media_type_from_url(canonical_url)
  hashtags = sorted(set(raw_item.get("hashtags", []) + hashtags_from_text(visible_text)))

  item = ScrapedItem(
    instagram_shortcode=shortcode_from_url(canonical_url),
    canonical_url=canonical_url,
    media_type=media_type,
    creator_handle=creator_handle,
    caption_text=caption_text,
    visible_text=visible_text,
    hashtags=hashtags,
    thumbnail_url=details.get("thumbnail_url") or raw_item.get("thumbnail_url", ""),
    metadata={
      "alt_text": raw_item.get("alt_text", ""),
      "scraped_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    },
  )

  media_url, content_type = candidate_media_url(
    media_type,
    {"video": details.get("video_url", ""), "image": details.get("image_url", "")},
    observed,
  )
  item.media_type = infer_media_type(canonical_url, item.media_type, media_url, content_type, details, observed)

  if media_url:
    if should_require_video(item) and not is_video_signal(media_url, content_type):
      item.media_download_status = "failed"
      item.metadata = {
        **(item.metadata or {}),
        "media_url": media_url,
        "download_error": "Expected a video URL for this item, but only an image candidate was found.",
        "selected_media_kind": "image",
        "observed_video_candidates": sum(1 for entry in observed if is_video_signal(entry.url, entry.content_type)),
        "observed_image_candidates": sum(1 for entry in observed if is_image_signal(entry.url, entry.content_type)),
      }
    else:
      try:
        file_path, actual_content_type = download_media(page, item, media_url, content_type or "")
        if should_require_video(item) and not is_video_signal(file_path, actual_content_type):
          item.media_download_status = "failed"
          item.metadata = {
            **(item.metadata or {}),
            "media_url": media_url,
            "download_error": "Downloaded media was not a video even though this item requires video capture.",
            "selected_media_kind": actual_content_type or "unknown",
          }
        else:
          item.local_media_path = file_path
          item.media_download_status = "downloaded"
          item.metadata = {
            **(item.metadata or {}),
            "media_url": media_url,
            "selected_media_kind": "video" if is_video_signal(file_path, actual_content_type) else "image",
            "observed_video_candidates": sum(1 for entry in observed if is_video_signal(entry.url, entry.content_type)),
            "observed_image_candidates": sum(1 for entry in observed if is_image_signal(entry.url, entry.content_type)),
            "observed_candidate_sample": [
              {
                "url": entry.url,
                "content_type": entry.content_type,
                "resource_type": entry.resource_type,
                "content_length": entry.content_length,
              }
              for entry in rank_observed_media(observed, want_video=True)[:3]
            ],
          }
      except Exception as error:
        item.media_download_status = "failed"
        item.metadata = {
          **(item.metadata or {}),
          "media_url": media_url,
          "download_error": str(error),
          "observed_video_candidates": sum(1 for entry in observed if is_video_signal(entry.url, entry.content_type)),
          "observed_image_candidates": sum(1 for entry in observed if is_image_signal(entry.url, entry.content_type)),
        }
  else:
    item.media_download_status = "failed"
    item.metadata = {
      **(item.metadata or {}),
      "download_error": "No usable media URL detected",
      "observed_video_candidates": sum(1 for entry in observed if is_video_signal(entry.url, entry.content_type)),
      "observed_image_candidates": sum(1 for entry in observed if is_image_signal(entry.url, entry.content_type)),
    }

  thumb_path = download_thumbnail(page, item)
  if thumb_path:
    item.local_thumb_path = thumb_path

  return item


def existing_shortcodes() -> set[str]:
  return {item.get("instagram_shortcode") for item in fetch_items() if item.get("instagram_shortcode")}


def filter_new_raw_items(raw_items: List[Dict], known_shortcodes: set[str], stop_after_existing_streak: int = 5) -> List[Dict]:
  filtered: List[Dict] = []
  existing_streak = 0
  for raw_item in raw_items:
    shortcode = shortcode_from_url(raw_item["canonical_url"])
    if shortcode in known_shortcodes:
      existing_streak += 1
      if existing_streak >= stop_after_existing_streak:
        break
      continue
    existing_streak = 0
    filtered.append(raw_item)
  return filtered


def scrape_saved_items(max_items: Optional[int] = None, video_only: bool = False) -> List[Dict]:
  connection = connect_to_chrome()
  page = connection.page
  try:
    ensure_instagram_login(page)
    ensure_saved_page(page)
    known_shortcodes = existing_shortcodes()
    raw_items = scan_saved_grid(page, existing_shortcodes=sorted(known_shortcodes))
    raw_items = filter_new_raw_items(raw_items, known_shortcodes)
    hydrated: List[Dict] = []
    for raw_item in raw_items:
      hydrated_item = asdict(hydrate_item(page, raw_item))
      if video_only and hydrated_item.get("media_type") not in {"reel", "video"}:
        continue
      hydrated.append(hydrated_item)
      if max_items and len(hydrated) >= max_items:
        break
    return hydrated
  finally:
    close_connection(connection)


if __name__ == "__main__":
  items = scrape_saved_items()
  print(f"Scraped {len(items)} items.")
