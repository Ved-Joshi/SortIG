import { buildSummaryText, canonicalizeInstagramUrl, dedupeScannedItems, extractShortcode, sanitizeExtractedText } from "@/lib/normalize";

describe("normalize helpers", () => {
  it("canonicalizes Instagram media URLs", () => {
    expect(canonicalizeInstagramUrl("https://www.instagram.com/reel/ABC123/?igsh=foo#bar")).toBe(
      "https://www.instagram.com/reel/ABC123/",
    );
  });

  it("extracts the shortcode from reel and post URLs", () => {
    expect(extractShortcode("https://www.instagram.com/reel/ABC123/")).toBe("ABC123");
    expect(extractShortcode("https://www.instagram.com/p/XYZ789/")).toBe("XYZ789");
  });

  it("dedupes scanned items by canonical shortcode", () => {
    const items = dedupeScannedItems([
      {
        canonicalUrl: "https://www.instagram.com/reel/ABC123/?utm_source=foo",
        mediaType: "reel",
        creatorHandle: "chef",
        captionText: "Dinner ideas #mealprep",
        hashtags: ["#mealprep"],
        thumbnailUrl: "https://example.com/1.jpg",
        visibleText: "Dinner ideas #mealprep",
        altText: "",
        subtitleText: "",
        ocrText: "",
        audioTranscript: "",
        enrichedText: "",
        summaryText: "",
        enrichmentDiagnostics: [],
        languageHints: [],
        diagnostics: [],
      },
      {
        canonicalUrl: "https://www.instagram.com/reel/ABC123/",
        mediaType: "reel",
        creatorHandle: "chef",
        captionText: "",
        hashtags: [],
        thumbnailUrl: "",
        visibleText: "",
        altText: "",
        subtitleText: "",
        ocrText: "",
        audioTranscript: "",
        enrichedText: "",
        summaryText: "",
        enrichmentDiagnostics: [],
        languageHints: [],
        diagnostics: [],
      },
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].hashtags).toEqual(["#mealprep"]);
  });

  it("prefers clean caption text over noisy OCR when building summaries", () => {
    const summary = buildSummaryText({
      captionText: "Easy high protein lunch bowls for busy weekdays.",
      ocrText: "### 1111 xx SAVE FOLLOW xxxx xxxx",
      audioTranscript: "",
      subtitleText: "",
      enrichedText: "### 1111 xx SAVE FOLLOW xxxx xxxx",
    });

    expect(summary).toContain("Easy high protein lunch bowls");
    expect(summary).not.toContain("SAVE FOLLOW");
  });

  it("sanitizes repeated noisy extracted text", () => {
    expect(sanitizeExtractedText("travel travel travel !!! save follow 12345")).toBe("");
    expect(sanitizeExtractedText("Budget travel itinerary for Japan with cheap hotel tips.")).toContain("Budget travel itinerary");
  });
});
