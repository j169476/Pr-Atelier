---
name: pr-speech
description: Transcribe locally and review speech cuts in Premiere Pro with Pr Atelier MCP, preserving a multi-track edit or assembling a source-only rough cut.
---

# Speech and retakes

Check `pr_capabilities` for offline recognition. Give `pr_transcribe` a workspace media `file` or the active sequence `revision`. Sequence mixdown requires write and preview access plus the WAV preset. Analyze up to 600 seconds per call. Timestamps use the file or sequence origin. Request `words` for highlights. For detection only, set `cleanup` on a complete input and omit range bounds.

For a complete sequence up to ten minutes, choose one `pr_speech_cut` mode.

- Preserve native tracks, links and supported effects in Premiere 24.5. Route via `pr_route` with `{"task":"speech","technique":"speech-ripple"}`. Back up and save. Check locks with `pr_timeline`. Supply its `revision`, `savedRevision` and a new sibling project `file`. Omit `name`. This experimental `timelineEdit` plan ripples every track using saved state. Review `remove` in original zero-based frames, excluding `end`. Shortened captions retain full text.
- For one contiguous synchronized normal-speed A/V pair, supply `revision` and a unique sequence `name`. Omit `file` and `savedRevision`. Inspect `preview.parts`. The new sequence uses source subclips. Effects, mix and captions stay on the original.

Check `analysis.cuts` against the mix for missed speech and intentional repeats. Revise via `pr_plan` using `timelineEdit` with corrected frame ranges or `speechCut` with `keep` in sequence seconds. Submit the reviewed plan once via `pr_apply`. Check joins, sync and subtitle wording. Transcribe the final cut again before adding captions.
