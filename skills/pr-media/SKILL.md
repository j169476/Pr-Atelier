---
name: pr-media
description: Find, probe, preview, import or subclip source media in a Premiere Pro workspace through Pr Atelier MCP.
---

# Source media

Use `pr_media` with `{}` or `directory` to browse the workspace. Supply `file` alone to inspect streams, dimensions, sample rate and duration. Check `total` before concluding a listing is complete. Use relative paths under the configured root. For a source frame use `pr_preview` with `file` and `at` in source seconds.

Read `pr_inspect` with `section` set to `items`. Check bin parents and offline state. Plan `import` with `files` and optional `binId`. After `pr_apply`, compare new item IDs with the earlier list, especially when names repeat.

For a bounded excerpt, plan `subclip` with an online media `itemId`, unique name, and source `start` and `end` in seconds. Reinspect for its new ID before sequencing. Verify source bounds and expected audio and video in the resulting timeline.

Read ordered file and media ID pairs from the import receipt. Resolve ambiguous entries before building a `sequence`. A slash may shorten the title. Inspect the newly activated ID, actual name, source count and duration before continuing.
