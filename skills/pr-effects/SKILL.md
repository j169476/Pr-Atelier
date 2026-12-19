---
name: pr-effects
description: Adjust Premiere Pro Lumetri color, match shots, apply a 3D LUT, add effects or edit parameters and keyframes through Pr Atelier MCP.
---

# Color and effects

On Premiere 24.5, use `select` for one target video clip or supply its `clipId` from `pr_inspect`. Run each color operation alone. For `lumetri`, `pr_run({"operations":[{"op":"lumetri","settings":{"exposure":0.3}}]})` sets absolute exposure immediately. Pr Atelier binds the selection, unique component and missing revisions, adding Lumetri when absent. If several instances exist, inspect `pr_effects` and specify `component`. Preserve animated controls.

- `matchColor` needs a different `referenceClipId`. It samples both source ranges and writes static exposure, temperature, tint and saturation. `strength` runs from 0 (neutral settings) to 1. Existing timeline grades do not enter the samples.
- `applyLut` takes a workspace 3D .cube in `lut` and a new MP4 in `file`. It renders source frames to a silent overlay on a free upper video track. The underlying clip and audio remain. Check whether the overlay hides motion or effects. Use normal-speed forward SDR sources for both operations.

For other effects, use `pr_catalog` with `videoEffect`, then `addEffect` alone with the exact localized name. Reinspect `matchName`, `component` and `param`. Use `setParam` for static values. Only use `clearAnimation` when requested. For `keyframes`, use increasing clip-relative seconds. Supply values for `upsert` and existing times only for `remove`. Edit each parameter once per clip batch.

Verify by `jobId` with `pr_verify`. Compare rendered frames at the same sequence times. Check continuity across cuts with `play`, `pause` and `step`.
