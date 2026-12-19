---
name: pr-export
description: Export a Premiere Pro sequence to H.264 MP4 or Final Cut Pro XML through Pr Atelier MCP.
---

# Deliver a sequence

Use `pr_inspect` to verify the project, active sequence, duration, frame rate and intended In/Out points. Use a workspace copy. If a partial MP4 requires different boundaries, plan `range` in sequence seconds, submit and recheck the actual points.

Call `pr_export` with the fresh `revision`, a new workspace-relative `file` and matching `format`. Choose `mp4` for H.264 delivery and set `range` to `inOut` only for a reviewed selection. The default is `entire`. Choose `xml` for whole-sequence interchange.

Review the target and submit once via `pr_apply`. Encoding can keep Premiere busy. After an interruption check `pr_job` before writing another output.

Check file size. For MP4, probe with `pr_media` and compare duration and streams with the intended delivery. Use `pr_preview` on the exported file to check captions and transitions. For XML, verify document structure and clip references where available. Report the output path and evidence.
