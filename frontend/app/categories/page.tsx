"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { CategoryDetailPanel } from "@/components/category-detail-panel";
import { CategoryTable } from "@/components/category-table";
import { Button } from "@/components/ui/button";
import { getCategories, getCategoryItems, runAction } from "@/lib/api";
import { useUIStore } from "@/store/use-ui-store";

export default function CategoriesPage() {
  const queryClient = useQueryClient();
  const selectedCategoryId = useUIStore((state) => state.selectedCategoryId);

  const categoriesQuery = useQuery({
    queryKey: ["categories"],
    queryFn: getCategories,
    refetchInterval: 15000,
  });

  const categoryItemsQuery = useQuery({
    queryKey: ["categories", selectedCategoryId, "items"],
    queryFn: () => getCategoryItems(selectedCategoryId!),
    enabled: Boolean(selectedCategoryId),
  });

  const actionMutation = useMutation({
    mutationFn: async (path: string) => runAction(path),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["categories"] });
      queryClient.invalidateQueries({ queryKey: ["items"] });
      queryClient.invalidateQueries({ queryKey: ["overview"] });
    },
  });

  const categories = categoriesQuery.data ?? [];
  const selectedCategory = categories.find((category) => category.id === selectedCategoryId) ?? null;

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <div className="text-xs uppercase tracking-[0.24em] text-muted-foreground">Categories</div>
        <h1 className="text-3xl font-semibold tracking-tight">Curate the proposed folders and approve them in bulk</h1>
      </header>

      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" onClick={() => actionMutation.mutate("/api/actions/categories/rebuild")} disabled={actionMutation.isPending}>
          Rebuild Categories
        </Button>
        <Button variant="outline" onClick={() => actionMutation.mutate("/api/categories/approve-all")} disabled={actionMutation.isPending}>
          Approve All
        </Button>
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
        <CategoryTable categories={categories} />
        <CategoryDetailPanel category={selectedCategory} categoryItems={categoryItemsQuery.data ?? []} categories={categories} />
      </div>
    </div>
  );
}
