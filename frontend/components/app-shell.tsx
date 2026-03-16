"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Library, Search, Tags } from "lucide-react";

import { cn } from "@/lib/utils";

const navItems = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/library", label: "Library", icon: Library },
  { href: "/categories", label: "Categories", icon: Tags },
  { href: "/search", label: "Search", icon: Search },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen bg-background text-foreground">
      <aside className="border-b border-border bg-card/90 px-4 py-5 backdrop-blur lg:fixed lg:inset-y-0 lg:left-0 lg:z-20 lg:w-[272px] lg:border-b-0 lg:border-r lg:px-5 lg:py-7">
        <div className="mb-8 px-3">
          <div className="text-xs uppercase tracking-[0.24em] text-muted-foreground">SortIG</div>
          <div className="mt-2 text-xl font-semibold tracking-tight">Personal Multimodal RAG</div>
        </div>
        <nav className="grid gap-1 lg:space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                className={cn(
                  "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors",
                  pathname === item.href ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                )}
                href={item.href}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      </aside>
      <main className="min-w-0 px-4 py-6 md:px-8 lg:pl-[304px] lg:pr-10">
        <div className="min-w-0 max-w-[1480px]">{children}</div>
      </main>
    </div>
  );
}
