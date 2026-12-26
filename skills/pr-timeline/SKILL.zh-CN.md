# 时间线剪辑

用 `pr_inspect` 确认工程和序列。在 `active.tracks` 中按轨道、ID 和起止位置定位片段。

## 直接控制

每次 `pr_run` 只发一个操作。将 Pr 保持在前台，再用 `play` 和 `pause` 播放、暂停。暂停后用 `step` 按有符号的 `frames` 前后步进。`select` 支持 `clipIds` 数组，也支持 `kind` 加从零开始的 `track` 和 `index`。用 `add` 追加选择，空数组清空选择。片段的 `selected` 表示是否选中。

## 保留原生效果和链接

实验功能，仅限 Premiere Pro 24.5。先备份并保存工作工程，再用空参数 {} 调用 `pr_timeline`。检查锁轨和链接组。用 `pr_plan` 单独规划 `timelineEdit`。同一次快照的 `revision` 放在计划顶层，`savedRevision` 放在操作中。为 `file` 指定原工程同目录下的新 .prproj 路径。提交后会基于磁盘上的已保存状态打开新副本，原工程不被覆盖。

全部帧号取自原序列，从 0 开始，区间不含 `end`。

- `cuts` 切分音视频。只有单独切分时能用 `tracks` 选轨，同一链接组的成员需一起切分。
- `remove` 在包括字幕的全部轨道上波纹删除。按语音剪辑时，向 `pr_speech_cut` 传入两项修订和 `file`，省略 `name`。
- `transfer` 单独使用，作用于全部轨道。`move` 或 `duplicate` 将整段移动或复制到原序列的 `to` 帧之前。`overwrite` 将选区副本覆盖到等长目标区间。

提交 `pr_apply` 前检查帧映射与同步锁。提交后用 `pr_verify` 核验并复查剪点、链接、效果和字幕。截短或复制的字幕保留完整原文，需人工校对。

## 其他剪辑

- `sequence` 按素材顺序创建序列。`insert` 推移后续片段。`trimEnd` 缩短单个实例，`removeClip` 留下空隙。另行核对配对音视频。`marker`、`seek`、`range` 使用序列秒数。
- `renameClip`、`enableClip` 按 `clipId` 指向单个片段。
- `assembly` 从一对连续音视频轨的源素材创建新序列，每步后重新计算帧号。效果、混音和字幕留在原序列。

单独用 `markers` 提交带去重键的帧标记，先预检冲突。
