import { buildAgentFolderSuggestionCandidates } from "@/lib/agent";
import { folderSchema, savedItemSchema, settingsSchema } from "@/lib/types";

describe("agent folder suggestion candidates", () => {
  it("builds cluster candidates from local semantic suggestions", () => {
    const settings = settingsSchema.parse({
      id: "main",
      aiSuggestionMaxClusters: 4,
    });
    const items = [
      savedItemSchema.parse({
        id: "1",
        canonicalUrl: "https://www.instagram.com/reel/AAA111/",
        shortcode: "AAA111",
        mediaType: "reel",
        creatorHandle: "fitchef",
        captionText: "High protein meal prep bowls for weekdays",
        hashtags: ["#mealprep", "#highprotein"],
        thumbnailUrl: "",
        importSource: "scan",
        ingestVersion: 2,
        status: "new",
        summaryText: "High protein meal prep bowls for weekdays.",
        visibleText: "High protein meal prep bowls for weekdays",
        lastSeenAt: new Date().toISOString(),
        lastImportedAt: new Date().toISOString(),
      }),
      savedItemSchema.parse({
        id: "2",
        canonicalUrl: "https://www.instagram.com/reel/BBB222/",
        shortcode: "BBB222",
        mediaType: "reel",
        creatorHandle: "fitchef",
        captionText: "High protein meal prep lunch ideas for busy weekdays",
        hashtags: ["#mealprep", "#highprotein"],
        thumbnailUrl: "",
        importSource: "scan",
        ingestVersion: 2,
        status: "new",
        summaryText: "High protein meal prep lunch ideas for busy weekdays.",
        visibleText: "High protein meal prep lunch ideas for busy weekdays",
        lastSeenAt: new Date().toISOString(),
        lastImportedAt: new Date().toISOString(),
      }),
      savedItemSchema.parse({
        id: "3",
        canonicalUrl: "https://www.instagram.com/reel/CCC333/",
        shortcode: "CCC333",
        mediaType: "reel",
        creatorHandle: "fitchef",
        captionText: "Meal prep bowls with high protein chicken recipes",
        hashtags: ["#mealprep", "#highprotein"],
        thumbnailUrl: "",
        importSource: "scan",
        ingestVersion: 2,
        status: "new",
        summaryText: "Meal prep bowls with high protein chicken recipes.",
        visibleText: "Meal prep bowls with high protein chicken recipes",
        lastSeenAt: new Date().toISOString(),
        lastImportedAt: new Date().toISOString(),
      }),
    ];

    const candidates = buildAgentFolderSuggestionCandidates(items, [folderSchema.parse({
      id: "travel",
      name: "Travel",
      description: "Trips",
      keywords: ["travel"],
      examples: [],
      createdAt: new Date().toISOString(),
    })], settings);

    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0]?.sampleItems[0]?.summaryText).toContain("meal prep");
    expect(candidates[0]?.supportingItemCount).toBeGreaterThanOrEqual(2);
  });
});
