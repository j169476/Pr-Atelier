---
name: pr-project
description: Select Premiere Pro projects and sequences, organize bins, save a copy or snapshot the saved project with Pr Atelier MCP.
---

# Projects and copies

Use `pr_open_project({"file":"edit/intro.prproj"})` to verify an existing workspace path. Add `"launch":true` only to request startup. A detected different project blocks launch. After a timeout, inspect the host before retrying. Project copies can share IDs.

Match the project and sequence with `pr_inspect`. A visible timeline may belong to another project. Use `openSequence` alone with `sequenceId` from `sequences[].id`. Refresh IDs after switching or creating a `bin`. Use `binId` for its parent. `newProject` needs no open project.

With write access, native edits can stay in memory outside the workspace. For `import` or `save`, work inside it. Run `copy` alone to Save As and activate a new workspace .prproj. Keep `save` last. It includes pending manual changes.

For an optional backup, `pr_run({"operations":[{"op":"snapshot"}]})` copies the last saved workspace project without switching. Activate its sequence first. Media stays linked.

For review, `pr_checkpoint` takes `revision`. Omit `file` to plan `snapshot`, or supply a fresh workspace path to plan `copy`. Commit with `pr_apply`.
