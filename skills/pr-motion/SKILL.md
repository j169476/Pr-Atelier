---
name: pr-motion
description: Shape Premiere Pro temporal easing and two-dimensional Motion Position paths using native Bezier handles in Pr Atelier MCP.
---

# Bezier motion

Inspect `pr_effects` on the intended forward, normal-speed video clip. Create missing endpoints with `keyframes` if needed. For handle edits, use a backed-up Premiere 24.5 workspace copy containing the saved keys. `editSaved` uses the private project format and opens a new sibling project. Unsaved changes remain in the source.

Read `pr_curve` with `clipId`, `component` and `param`. Carry `savedRevision` into the standalone `editSaved` plan and `effectRevision` into each segment. Set `from` and `to` to adjacent key times in clip seconds.

- For scalar easing use `curves` with normalized `controls` like `[0.42,0,0.58,1]` between distinct values.
- For Motion Position use `paths` with two absolute normalized points, such as `[[0.4,0.38],[0.6,0.38]]`. Readback tangents are relative to their respective endpoints. Add the endpoint coordinates to reconstruct each control point.

After applying, check the active copy and key count. Sample interior positions and neighboring segments with `pr_effects`. Preview for clipping and unwanted edge exposure.
