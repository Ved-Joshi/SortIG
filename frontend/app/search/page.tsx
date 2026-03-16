"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { SearchResultsPane } from "@/components/search-results-pane";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { searchRag } from "@/lib/api";

export default function SearchPage() {
  const [question, setQuestion] = useState("");
  const [sourceType, setSourceType] = useState("");

  const searchMutation = useMutation({
    mutationFn: async () => searchRag(question, 5, sourceType || null),
  });

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <div className="text-xs uppercase tracking-[0.24em] text-muted-foreground">Search</div>
        <h1 className="text-3xl font-semibold tracking-tight">Ask across your summaries, categories, and supporting media</h1>
      </header>

      <div className="grid gap-3 md:grid-cols-[1fr_220px_auto]">
        <Input placeholder="What planning, career, or product reels have I saved?" value={question} onChange={(event) => setQuestion(event.target.value)} />
        <Select value={sourceType} onChange={(event) => setSourceType(event.target.value)}>
          <option value="">All media</option>
          <option value="text">Text</option>
          <option value="image">Image</option>
          <option value="video">Video</option>
        </Select>
        <Button onClick={() => searchMutation.mutate()} disabled={!question.trim() || searchMutation.isPending}>
          {searchMutation.isPending ? "Searching..." : "Search"}
        </Button>
      </div>

      {searchMutation.isError ? (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="p-4 text-sm text-destructive">
            {searchMutation.error instanceof Error ? searchMutation.error.message : "Search failed."}
          </CardContent>
        </Card>
      ) : null}

      <SearchResultsPane result={searchMutation.data} />
    </div>
  );
}
