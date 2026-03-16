import { classifyItem, deriveFolderSuggestions } from "@/lib/classifier";
import { folderSchema, savedItemSchema, settingsSchema } from "@/lib/types";

describe("classifier", () => {
  const settings = settingsSchema.parse({ id: "main", minConfidence: 0.45, maxProposedFolders: 2, syncDelayMs: 1200 });

  it("assigns a confident folder when keywords overlap", () => {
    const item = savedItemSchema.parse({
      id: "1",
      canonicalUrl: "https://www.instagram.com/reel/abc123/",
      shortcode: "abc123",
      mediaType: "reel",
      creatorHandle: "mealprep_daily",
      captionText: "Easy weeknight dinner meal prep ideas #dinner #mealprep",
      hashtags: ["#dinner", "#mealprep"],
      thumbnailUrl: "",
      importSource: "scan",
      ingestVersion: 1,
      status: "new",
      visibleText: "Easy weeknight dinner meal prep ideas",
      lastSeenAt: new Date().toISOString(),
      lastImportedAt: new Date().toISOString(),
    });
    const folder = folderSchema.parse({
      id: "food",
      name: "Food",
      description: "recipes, meal prep, dinner inspiration",
      keywords: ["recipe", "dinner", "mealprep"],
      examples: ["easy dinners"],
      createdAt: new Date().toISOString(),
    });

    const suggestion = classifyItem(item, [folder], settings);

    expect(suggestion.primaryFolderId).toBe("food");
    expect(suggestion.confidence).toBeGreaterThanOrEqual(0.45);
    expect(suggestion.reasons.length).toBeGreaterThan(0);
    expect(suggestion.competingFolderIds[0]).toBe("food");
  });

  it("proposes a new folder when no strong match exists", () => {
    const item = savedItemSchema.parse({
      id: "2",
      canonicalUrl: "https://www.instagram.com/reel/xyz999/",
      shortcode: "xyz999",
      mediaType: "reel",
      creatorHandle: "travelclips",
      captionText: "Stunning spots in Japan #tokyofood #japantrip",
      hashtags: ["#tokyofood", "#japantrip"],
      thumbnailUrl: "",
      importSource: "scan",
      ingestVersion: 1,
      status: "new",
      visibleText: "Stunning spots in Japan",
      lastSeenAt: new Date().toISOString(),
      lastImportedAt: new Date().toISOString(),
    });
    const folder = folderSchema.parse({
      id: "fitness",
      name: "Fitness",
      description: "workouts and mobility",
      keywords: ["workout", "mobility"],
      examples: [],
      createdAt: new Date().toISOString(),
    });

    const suggestion = classifyItem(item, [folder], settings);

    expect(suggestion.primaryFolderId).toBeNull();
    expect(suggestion.proposedNewFolders.length).toBeGreaterThan(0);
  });

  it("derives folder suggestions from repeated themes in imported items", () => {
    const items = [
      savedItemSchema.parse({
        id: "a",
        canonicalUrl: "https://www.instagram.com/reel/AAA111/",
        shortcode: "AAA111",
        mediaType: "reel",
        creatorHandle: "fitchef",
        captionText: "Healthy meal prep for busy weekdays #mealprep #highprotein",
        hashtags: ["#mealprep", "#highprotein"],
        thumbnailUrl: "",
        importSource: "scan",
        ingestVersion: 2,
        status: "new",
        visibleText: "Healthy meal prep for busy weekdays",
        lastSeenAt: new Date().toISOString(),
        lastImportedAt: new Date().toISOString(),
      }),
      savedItemSchema.parse({
        id: "b",
        canonicalUrl: "https://www.instagram.com/reel/BBB222/",
        shortcode: "BBB222",
        mediaType: "reel",
        creatorHandle: "fitchef",
        captionText: "Easy meal prep bowls #mealprep",
        hashtags: ["#mealprep"],
        thumbnailUrl: "",
        importSource: "scan",
        ingestVersion: 2,
        status: "new",
        visibleText: "Easy meal prep bowls",
        lastSeenAt: new Date().toISOString(),
        lastImportedAt: new Date().toISOString(),
      }),
      savedItemSchema.parse({
        id: "c",
        canonicalUrl: "https://www.instagram.com/reel/CCC333/",
        shortcode: "CCC333",
        mediaType: "reel",
        creatorHandle: "homedecor",
        captionText: "Cozy living room decor #homedecor",
        hashtags: ["#homedecor"],
        thumbnailUrl: "",
        importSource: "scan",
        ingestVersion: 2,
        status: "new",
        visibleText: "Cozy living room decor",
        lastSeenAt: new Date().toISOString(),
        lastImportedAt: new Date().toISOString(),
      }),
    ];

    const suggestions = deriveFolderSuggestions(items, [], settings);

    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions[0]?.supportingItemCount).toBeGreaterThanOrEqual(2);
  });

  it("uses transcript and OCR text to improve classification", () => {
    const item = savedItemSchema.parse({
      id: "3",
      canonicalUrl: "https://www.instagram.com/reel/ocr111/",
      shortcode: "ocr111",
      mediaType: "reel",
      creatorHandle: "unknowncreator",
      captionText: "",
      hashtags: [],
      thumbnailUrl: "",
      importSource: "scan",
      ingestVersion: 2,
      status: "new",
      visibleText: "",
      ocrText: "budget travel itinerary europe",
      audioTranscript: "cheap flights and hostel tips for europe travel",
      enrichedText: "budget travel itinerary europe cheap flights and hostel tips for europe travel",
      lastSeenAt: new Date().toISOString(),
      lastImportedAt: new Date().toISOString(),
    });
    const folder = folderSchema.parse({
      id: "travel",
      name: "Travel",
      description: "trip planning, flights, itineraries, hostels",
      keywords: ["travel", "trip", "flights", "itinerary"],
      examples: ["europe travel itinerary"],
      createdAt: new Date().toISOString(),
    });

    const suggestion = classifyItem(item, [folder], settings);

    expect(suggestion.primaryFolderId).toBe("travel");
  });
});
