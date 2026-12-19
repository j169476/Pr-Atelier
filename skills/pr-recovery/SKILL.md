---
name: pr-recovery
description: Check interrupted Premiere Pro jobs and restore a saved checkpoint into a separate project using Pr Atelier MCP.
---

# Job history

Find recent jobs with `pr_history({"kind":"jobs"})`. Pass the returned `jobId` or the original `planId` as `jobId` to `pr_job`. Check phase, progress and reported changes. Use `pr_verify` with that ID to compare current state.

After an interruption, check actual files and `pr_inspect`. Wait for running work. Resume only missing edits once the outcome is clear. Never replay an archived job.

# Optional restore

List checkpoints with `pr_history({})`. Pass a `checkpointId` to `pr_history` to verify the saved bytes. To restore, run `restoreCheckpoint` alone with that ID and a new filename beside the source.

`pr_run({"operations":[{"op":"restoreCheckpoint","checkpointId":"<id>","file":"recovered.prproj"}]})`

Use a workspace-relative path including the source directory. Check the opened copy, active sequence and linked media. The source stays untouched.
