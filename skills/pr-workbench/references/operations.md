# Run or review

Use `pr_run` for immediate edits. It takes the same `operations` as `pr_plan` and fills missing `revision`, `effectRevision` and `savedRevision`. Explicit stale revisions still fail. For exact fields and single-operation rules, give `pr_help` the operation as `topic`.

To review first, pass `revision` and `operations` to `pr_plan`. Dedicated planners `pr_export`, `pr_speech_cut` and `pr_checkpoint` already return plans. Check the target and preview. Submit the selected `planId` and its `revision` to `pr_apply` once within ten minutes.

| Target | Identity and time |
| --- | --- |
| Media | `pr_inspect` supplies `items[].id` and `parentId`. Source seconds start at media zero. |
| Clip | `active.tracks[].clips[].id` selects one instance. `itemId` references media. Timeline positions use sequence seconds. |
| Selection | For volume, Lumetri, matching, LUT or adding an effect, `pr_run` can use one selected clip of the requested type. An explicit `clipId` wins. |
| Effect | `pr_effects` gives component and parameter indices. Keys use seconds from clip start. |
| Saved edits | `pr_caption_track`, `pr_curve` and `pr_timeline` read disk state. `timelineEdit` uses original frames. `assembly` uses frames before each step. |

Tracks and frames start at zero. Frame seconds equal `Number(active.ticksPerFrame) / 254016000000`. Refresh IDs after creation or a sequence switch.
