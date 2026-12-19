---
name: pr-transitions
description: Apply and check native Premiere Pro video transitions, audio fades and crossfades with Pr Atelier MCP.
---

# Transition placement

Read `pr_inspect` and locate the cut on the correct video or audio track. Search `pr_catalog` with `kind` set to `videoTransition` or `audioTransition`. Use the exact localized name.

Plan `transition` alone. Supply `clipId`, `name`, `edge` and integer `frames`. Convert seconds using `254016000000 / active.ticksPerFrame` as the frame rate.

- Use `start` or `end` for a single-sided transition.
- Use `cut` on the **left** clip for a centered transition to its touching neighbor. Check both clips for sufficient media beyond the cut and avoid overlaps with existing transitions. Audio requires pre-roll on the right clip. Video can repeat boundary frames if handles run short.

After `pr_apply`, compare the returned name and bounds with `active.tracks[].transitions`. Inspect frames on both sides or audition the audio. If placement differs or the result is uncertain, inspect the existing transition before planning anything else there.
