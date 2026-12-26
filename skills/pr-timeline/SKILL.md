---
name: pr-timeline
description: Control Premiere playback, step frames, select clips and edit linked timelines with Pr Atelier MCP.
---

# Timeline edits

Identify the project and sequence with `pr_inspect`. Match clips by track, ID and boundaries in `active.tracks`.

## Direct control

Send one operation per `pr_run`. Keep Premiere in front for `play` and `pause`. While paused, `step` takes signed `frames`. Use `select` with `clipIds` or `kind`, zero-based `track` and `index`. Set `add` to extend. Empty IDs clear. Read `selected` on clips.

## Preserve native effects and links

Experimental, Premiere Pro 24.5 only. Back up and save the working project. Read `pr_timeline` with {}. Check track locks and link groups. Plan `timelineEdit` alone via `pr_plan`. Bind `revision` and `savedRevision` from that snapshot. Give `file` a fresh sibling .prproj path. Applying opens a copy based only on saved state and leaves the original untouched.

Use zero-based original video frames. Exclude `end`.

- `cuts` split audio and video. Only standalone cuts accept selected `tracks`. Include every linked member.
- `remove` ripples all tracks including captions. For speech-based removal use `pr_speech_cut` with both revisions and `file`. Omit `name`.
- Use `transfer` alone across all tracks. `move` or `duplicate` inserts before original `to`. `overwrite` copies over an equal duration.

Review frame mapping and sync locks before `pr_apply`. Run `pr_verify`, then inspect joins, links, effects and captions. Shortened and duplicated cues retain full text.

## Other edits

- `sequence` orders media. `insert` shifts later clips. `trimEnd` shortens one clip. `removeClip` leaves a gap. Check paired media. `marker`, `seek` and `range` use sequence seconds.
- Bind `renameClip` and `enableClip` by `clipId`.
- `assembly` creates a source-only sequence from one continuous A/V pair. Recalculate frames after each step. Original effects, mix and captions stay behind.

Use `markers` alone for keyed frame markers. Preflight conflicts.
