# SortIG Manual Smoke Checklist

## Setup

1. Build the extension with `npm run build`.
2. Load `dist/` in `chrome://extensions`.
3. Log into Instagram web in the same Chrome profile.

## Import

1. Open Instagram Saved.
2. Run `Import Saved`.
3. Confirm the import job shows progress and completes.
4. Confirm imported count, updated count, and warnings look reasonable.

## Review

1. Open the `Review` tab.
2. Approve one suggestion directly.
3. Reject one suggestion.
4. Use manual override on one item and save it.
5. Use bulk approve or bulk reject on multiple selected items.
6. Use `Undo` once and confirm the previous review state is restored.

## Library

1. Search for a recently imported creator or keyword.
2. Filter by one review state.
3. Confirm the item appears under the correct folder in the library view.

## Auto-capture

1. Open a reel/post page directly on Instagram web.
2. Click Instagram's save button.
3. Return to SortIG and confirm the item appears after refresh.

## Sync

1. Approve at least one item with a mapped folder.
2. Run `Sync to Instagram`.
3. Confirm the sync job records attempts and result rows.
4. If a sync fails, run `Retry Failed` and confirm the retry path works.

## Backup

1. Export local data from the options page.
2. Inspect the JSON shape briefly.
3. Re-import into a fresh profile or after clearing extension storage when testing restore.
