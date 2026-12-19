---
name: pr-verify
description: Verify Premiere Pro jobs, preview timeline frames and check rendered files for freezes, black frames, silence or loudness via Pr Atelier MCP.
---

# Verify an edit

Use `pr_verify` with the returned `jobId` to check current state against an edit. It can also check associated effect revisions, saved files, exports or checkpoints. Pass `revision` alone for a structural comparison. Investigate differences with `pr_job` and targeted readback.

`pr_preview({"at":2})` samples the current timeline at two seconds. Add `revision` to guard the target, or `file` to sample a workspace render. Check both sides of cuts and caption boundaries.

For delivery, check streams, dimensions, frame rate and duration with `pr_media`. Run `pr_quality` on the rendered file in windows up to 600 seconds. Narrow the range if `truncated`. Review flagged intervals against intentional pauses, fades or slides. Report measured loudness, true peak and any missing evidence.
