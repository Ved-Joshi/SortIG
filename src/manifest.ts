import { defineManifest } from "@crxjs/vite-plugin";

export default defineManifest({
  manifest_version: 3,
  name: "SortIG",
  version: "0.1.0",
  description: "Organize saved Instagram reels into local folders and optionally sync them to collections.",
  permissions: ["storage", "sidePanel", "tabs", "scripting", "alarms"],
  host_permissions: ["https://www.instagram.com/*", "http://127.0.0.1:4318/*", "http://localhost:4318/*"],
  action: {
    default_title: "SortIG",
  },
  background: {
    service_worker: "src/sw/index.ts",
    type: "module",
  },
  side_panel: {
    default_path: "src/sidepanel/index.html",
  },
  options_page: "src/options/index.html",
  content_scripts: [
    {
      matches: ["https://www.instagram.com/*"],
      js: ["src/content/index.ts"],
      run_at: "document_idle",
    },
  ],
  web_accessible_resources: [
    {
      resources: ["src/assets/*.css"],
      matches: ["<all_urls>"],
    },
  ],
});
