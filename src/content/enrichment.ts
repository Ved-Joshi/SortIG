import type { ScannedSavedItem } from "@/lib/types";
import { sanitizeExtractedText } from "@/lib/normalize";

function textFrom(node: Element | null | undefined): string {
  return node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function normalizeLines(lines: string[]): string {
  return sanitizeExtractedText(lines.join(". "));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function collectSubtitleCandidates(root: ParentNode): string {
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>(
      'span, div, p, h1, h2, h3, [dir="auto"], [aria-label], [class*="caption"], [class*="subtitle"], [class*="lyrics"]',
    ),
  )
    .map((element) => textFrom(element))
    .filter((text) => text.length >= 6)
    .filter((text) => text.length <= 180)
    .filter((text) => !/^@\w+/.test(text))
    .filter((text) => !/^(like|comment|share|follow|save)$/i.test(text));

  return normalizeLines(candidates);
}

async function runOcrOnCanvas(canvas: HTMLCanvasElement): Promise<string> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng");
  try {
    const { data } = await worker.recognize(canvas);
    return data.text.replace(/\s+/g, " ").trim();
  } finally {
    await worker.terminate();
  }
}

async function captureVideoCanvas(video: HTMLVideoElement): Promise<HTMLCanvasElement | null> {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    await new Promise<void>((resolve) => {
      const onLoaded = () => {
        video.removeEventListener("loadeddata", onLoaded);
        resolve();
      };
      video.addEventListener("loadeddata", onLoaded, { once: true });
      window.setTimeout(resolve, 1200);
    });
  }

  if (!video.videoWidth || !video.videoHeight) {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.min(video.videoWidth, 1280);
  canvas.height = Math.min(video.videoHeight, 720);
  const context = canvas.getContext("2d");
  if (!context) {
    return null;
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function extractOcrText(): Promise<{ text: string; diagnostics: string[] }> {
  const diagnostics: string[] = [];
  const video = document.querySelector<HTMLVideoElement>("video");
  const image = document.querySelector<HTMLImageElement>("article img, main img");

  try {
    if (video) {
      const canvas = await captureVideoCanvas(video);
      if (canvas) {
        const text = await runOcrOnCanvas(canvas);
        const cleaned = sanitizeExtractedText(text);
        return { text: cleaned, diagnostics: cleaned ? ["ocr-video-frame"] : ["ocr-empty-video-frame"] };
      }
      diagnostics.push("ocr-no-video-frame");
    }

    if (image && image.complete && image.naturalWidth > 0) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.min(image.naturalWidth, 1280);
      canvas.height = Math.min(image.naturalHeight, 720);
      const context = canvas.getContext("2d");
      if (!context) {
        return { text: "", diagnostics: [...diagnostics, "ocr-no-canvas-context"] };
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const text = await runOcrOnCanvas(canvas);
      const cleaned = sanitizeExtractedText(text);
      return { text: cleaned, diagnostics: cleaned ? ["ocr-image"] : ["ocr-empty-image"] };
    }

    return { text: "", diagnostics: [...diagnostics, "ocr-no-supported-media"] };
  } catch (error) {
    return {
      text: "",
      diagnostics: [
        ...diagnostics,
        error instanceof Error && /tainted|cross-origin|security/i.test(error.message) ? "ocr-blocked-cross-origin" : "ocr-failed",
      ],
    };
  }
}

type SpeechRecognitionCtor = new () => {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: (audioTrack?: MediaStreamTrack) => void;
  stop: () => void;
};

function speechRecognitionCtor(): SpeechRecognitionCtor | null {
  return ((window as Window & { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor })
    .SpeechRecognition ??
    (window as Window & { webkitSpeechRecognition?: SpeechRecognitionCtor }).webkitSpeechRecognition ??
    null);
}

export async function extractAudioTranscript(): Promise<{ text: string; diagnostics: string[] }> {
  const Recognition = speechRecognitionCtor();
  const video = document.querySelector<HTMLVideoElement>("video") as (HTMLVideoElement & { captureStream?: () => MediaStream }) | null;
  if (!Recognition) {
    return { text: "", diagnostics: ["speech-recognition-unsupported"] };
  }
  if (!video || typeof video.captureStream !== "function") {
    return { text: "", diagnostics: ["speech-no-video-stream"] };
  }

  try {
    const stream = video.captureStream();
    const track = stream.getAudioTracks()[0];
    if (!track) {
      return { text: "", diagnostics: ["speech-no-audio-track"] };
    }

    const recognition = new Recognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = document.documentElement.lang || "en-US";

    const transcript = await new Promise<string>((resolve) => {
      const parts: string[] = [];
      const timeout = window.setTimeout(() => {
        try {
          recognition.stop();
        } catch {
          // Ignore stop errors.
        }
        resolve(parts.join(" ").trim());
      }, 8000);

      recognition.onresult = (event) => {
        for (let index = 0; index < event.results.length; index += 1) {
          parts.push(event.results[index]?.[0]?.transcript ?? "");
        }
      };
      recognition.onerror = () => {
        window.clearTimeout(timeout);
        resolve(parts.join(" ").trim());
      };
      recognition.onend = () => {
        window.clearTimeout(timeout);
        resolve(parts.join(" ").trim());
      };

      try {
        video.muted = false;
        void video.play().catch(() => undefined);
        recognition.start(track);
      } catch {
        window.clearTimeout(timeout);
        resolve("");
      }
    });

    return {
      text: sanitizeExtractedText(transcript),
      diagnostics: transcript ? ["speech-track-transcript"] : ["speech-empty-transcript"],
    };
  } catch {
    return { text: "", diagnostics: ["speech-track-failed"] };
  }
}

export async function extractItemEnrichment(): Promise<{ item: Partial<ScannedSavedItem>; diagnostics: string[] }> {
  const article = document.querySelector("article") ?? document.body;
  const subtitleText = collectSubtitleCandidates(article);
  await wait(250);
  const ocr = await extractOcrText();
  const transcript = await extractAudioTranscript();
  const enrichedText = normalizeLines([subtitleText, ocr.text, transcript.text]);
  const diagnostics = [...ocr.diagnostics, ...transcript.diagnostics];

  return {
    item: {
      subtitleText,
      ocrText: ocr.text,
      audioTranscript: transcript.text,
      enrichedText,
      enrichmentDiagnostics: diagnostics,
    },
    diagnostics,
  };
}
