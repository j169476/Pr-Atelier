---
name: pr-captions
description: Create, edit, style or highlight native Premiere Pro subtitles from SRT or timed text using Pr Atelier MCP.
---

# Native captions

Confirm the active sequence and review timing in sequence seconds. Each operation below needs its own `pr_plan`. Inspect the preview and output names before `pr_apply`.

- **New track.** Use `captions` with an existing UTF-8 SRT `file`, or a new SRT path and ordered non-overlapping `cues`. Use `offset` only for a deliberate shift. After saving the working copy, compare the SRT via `pr_captions` with `savedTrack`.
- **Existing items.** Read `pr_caption_track` by zero-based track. Identify each item by index, text and time. Use `editSaved` with `savedRevision` and a fresh sibling project. Set `captions[].style` for PostScript font, size, fill, stroke, background or shadow. Enable decorations explicitly. Colored `runs` must concatenate to the exact line.
- **Timed highlights.** Use `karaoke` with a new sibling project, trimmed single-line cues and optional `words` from `pr_transcribe` on the final cut. Choose `current` or `progressive`, set `maxChars` for paging. Allow one frame per highlighted character and at most 500 steps. Retain the timing project and SRT.

Saved edits and highlights depend on the private Premiere 24.5 format. Use a backed-up workspace copy. Check which track is visible, read back styles and preview text changes and gaps.
