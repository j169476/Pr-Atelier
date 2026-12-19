# 转场位置

用 `pr_inspect` 找到正确音频或视频轨道上的剪点。向 `pr_catalog` 传 `kind` 为 `videoTransition` 或 `audioTransition`，使用返回的准确本地化名称。

单独规划 `transition`，提供 `clipId`、`name`、`edge` 和整数帧数 `frames`。将秒换算为帧时，帧率为 `254016000000 / active.ticksPerFrame`。

- 单侧入场或退场使用 `start` 或 `end`。
- 在相邻片段的剪点居中转场，使用**左侧片段**的 ID 和 `cut`。检查前后片段在剪点两侧可延用的源媒体余量，避免与已有转场重叠。音频需要右侧片段有前置余量，视频余量不足可能重复边界帧。

`pr_apply` 后把返回的名称和区间与 `active.tracks[].transitions` 对照。检查剪点两侧的画面或试听音频。位置异常或结果不确定时，先核实已有转场再继续。
