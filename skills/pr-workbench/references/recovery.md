# Recover after interruption

Use `pr_history({"kind":"jobs"})` to find recent submissions in the same workspace. `pr_job` accepts the original plan UUID as `jobId`. A restart can retain submitted receipts but loses unsubmitted plans.

- **Running or unconfirmed** — Premiere may still be exporting or opening a copy. Check progress and outputs before retrying.
- **Failed or unknown** — Inspect the project, clips and files. Keep any staging project, subclips and SRT. A missing receipt cannot rule out a partial write.
- **Completed** — Compare with `pr_verify` by `jobId` and inspect the edited target. Resume only outstanding work.

To recover an earlier save, use `pr_history({})`, then verify the chosen `checkpointId` through `pr_history`. Run `restoreCheckpoint` alone to a new .prproj beside the original. Check the active sequence and media links.
