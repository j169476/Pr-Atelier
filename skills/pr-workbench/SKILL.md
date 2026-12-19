---
name: pr-workbench
description: Control Premiere Pro directly with Pr Atelier MCP or choose a multi-step editing technique, style and preset.
---

# Premiere Pro workbench

- For an authorized edit, call `pr_run({"operations":[{"op":"seek","at":2}]})` with the intended operations. It executes immediately and fills missing revisions. For a preview frame, use `pr_preview({"at":2})`.
- Use `pr_inspect` to resolve targets and IDs. Check `pr_capabilities` for access and distinguish a live `panel` from `mock`. Native controls can edit an external project in memory without saving.
- For review before writing, use `pr_plan` then `pr_apply`. See [operations](references/operations.md) for timing and revision fields.

For multi-step work, `pr_route({})` lists the catalog. Supply a `task` with optional `technique`, or pair `style` with `version` before adding a `preset`. Set `preserveTimeline` for speech cuts that must retain effects and captions. Routing is read-only.

Use `selected`, `preflight` and `gaps` to choose compatible steps. User choices override defaults. Recheck after sequence changes. Consult [limits](references/limitations.md) for compatibility or [recovery](references/recovery.md) after an interruption. Report changes and verification.
