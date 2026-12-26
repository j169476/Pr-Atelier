---
name: pr-verify
description: Verify Premiere Pro jobs, preview timeline frames and check rendered files for freezes, black frames, silence or loudness via Pr Atelier MCP.
---

# Verify an edit

Use `pr_verify` with the returned `jobId` to check current state against an edit. It can also check associated effect revisions, saved files, exports or checkpoints. Pass `revision` alone for a structural comparison. Investigate differences with `pr_job` and targeted readback.

`pr_preview({"frame":48})` selects a zero-based timeline frame. Add `revision` to guard the target. For seconds use `pr_preview({"at":2})`, optionally with a workspace `file`. Check both sides of cuts and caption boundaries. `pr_inspect({"section":"captions"})` summarizes the saved 24.5 subtitle tracks.

For delivery, check streams, dimensions, frame rate and duration with `pr_media`. Run `pr_quality` on the rendered file in windows up to 600 seconds. Narrow the range if `truncated`. Review flagged intervals against intentional pauses, fades or slides. Report measured loudness, true peak and any missing evidence.
