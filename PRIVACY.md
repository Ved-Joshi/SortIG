# SortIG Privacy

## Default data handling

SortIG is designed to be local-first.

- Imported Instagram saved-item metadata is stored in IndexedDB inside the local Chrome profile.
- Folder definitions, review actions, sync history, and settings are also stored locally.
- SortIG does not require a backend account or cloud sync in the current implementation.

## What data is stored

- Reel/post canonical URLs
- Creator handles when visible on the page
- Visible text, caption-like text, hashtags, and image alt text that the content script can read from Instagram web
- Thumbnail URLs exposed in the page DOM
- Folder assignments, review decisions, and sync results

## What SortIG does not do by default

- It does not collect Instagram passwords.
- It does not read or export cookies directly.
- It does not send saved-reel metadata to a remote server as part of classification.
- It does not perform audio/video analysis in the current implementation.

## Backup/export

If you use the export feature, the JSON backup file contains your local SortIG dataset. Treat that export as sensitive because it may include links, captions, handles, and organizational metadata.

## Instagram automation

The optional sync feature uses browser-side DOM automation against Instagram web to mirror approved primary folders into Instagram collections. This is best effort and depends on the user's active browser session.

## Operational note

Because Instagram's web UI changes over time, selector-based automation can fail. When it does, local SortIG data remains the source of truth and stays in local storage unless the user exports it.
