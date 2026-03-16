# SortIG Release Notes

## Packaging

Build and package the extension:

```bash
npm install
npm run package:extension
```

This produces:

- `dist/` for unpacked Chrome loading
- `sortig-extension.zip` for manual distribution/testing

## Pre-release checklist

1. Run `npm test`.
2. Run `npm run build`.
3. Load `dist/` in Chrome as an unpacked extension.
4. Run the manual smoke checklist in `docs/manual-smoke.md`.
5. Confirm import, review, and retry sync still behave on current Instagram web.

## Release risk areas

- Instagram Saved DOM structure
- Collection sync selectors and dialog flow
- Very large import backlogs
- Duplicate reconciliation for changed/deleted items
