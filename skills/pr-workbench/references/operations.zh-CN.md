# 直接执行或先审阅

`pr_run` 立即执行，接收与 `pr_plan` 相同的 `operations`。省略的 `revision`、`effectRevision` 和 `savedRevision` 会自动补齐，显式传入的过期修订仍会被拒绝。将操作名作为 `topic` 传给 `pr_help`，核对参数和独立执行要求。

要先审阅时，向 `pr_plan` 传 `revision` 和 `operations`。`pr_export`、`pr_speech_cut` 和 `pr_checkpoint` 已经返回计划。核对目标和预览，在十分钟内将选定计划的 `planId` 和 `revision` 交给 `pr_apply` 提交一次。

| 目标 | 身份与时间 |
| --- | --- |
| 素材 | `pr_inspect` 提供 `items[].id` 和 `parentId`。源时间从素材起点计秒。 |
| 片段 | `active.tracks[].clips[].id` 指向具体实例，`itemId` 关联素材。时间线位置用序列秒数。 |
| 选区 | 音量、Lumetri、匹配、LUT 和添加效果时，`pr_run` 可使用对应类型唯一选中的片段。显式传入的 `clipId` 优先。 |
| 效果 | `pr_effects` 提供组件和参数索引。关键帧从片段起点计秒。 |
| 已保存的编辑 | `pr_caption_track`、`pr_curve`、`pr_timeline` 读取磁盘状态。`timelineEdit` 用原序列帧号，`assembly` 按每一步开始前的排列计帧。 |

轨道和帧号从 0 开始。单帧秒数为 `Number(active.ticksPerFrame) / 254016000000`。创建对象或切换序列后刷新 ID。
