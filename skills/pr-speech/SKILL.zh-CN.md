# 语音转写与重录片段

用 `pr_capabilities` 核对本地离线识别。调用 `pr_transcribe` 时，素材传工作区内的媒体 `file`，序列混音传活动 `revision`。序列需要写入与预览权限及 WAV 预设。每次最多识别 600 秒，时间始终相对源文件或序列起点。逐字高亮需要词时间时开启 `words`。只检测候选时，对完整输入启用 `cleanup` 并省略时间范围。

处理不超过十分钟的完整序列时，在 `pr_speech_cut` 的两种模式中选一种。

- **保留原生轨道、链接及支持的效果**。用 `pr_route` 查询 `{"task":"speech","technique":"speech-ripple"}`。此实验功能仅支持 Premiere 24.5。备份并保存工作工程，用 `pr_timeline` 核对锁轨和同步锁。传入快照的 `revision`、`savedRevision` 及同目录的新工程 `file`，省略 `name`。返回的 `timelineEdit` 计划基于磁盘状态，在新副本中对全部轨道做波纹删除。检查 `remove` 指定的原序列帧区间，帧号从 0 起算，排除 `end`。截短的字幕保留完整原文。
- **源素材粗剪**。要求一对连续、同步、常速正放的音视频轨。传 `revision` 和新序列的唯一 `name`，省略 `file` 和 `savedRevision`。检查 `preview.parts`。新序列使用源子剪辑，效果、混音与字幕留在原序列。

对照混音核查 `analysis.cuts`，留意漏识别的人声与有意重复的词句。需要调整时，用 `pr_plan` 单独规划 `timelineEdit` 的删除帧区间或 `speechCut` 的 `keep` 保留区间，后者使用序列秒数。只向 `pr_apply` 提交一次核准的计划。核对剪点、同步与字幕原文。定剪后重新转写再添加字幕。
