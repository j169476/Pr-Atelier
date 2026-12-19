# 原生字幕

确认活动序列，按序列秒数复核时间。以下操作各自使用独立 `pr_plan`，检查预览和输出名称后再用 `pr_apply` 提交。

- **新增字幕轨。** 用 `captions` 传现有 UTF-8 SRT 的 `file`，或传新 SRT 路径和有序、互不重叠的 `cues`。只有需要整体平移时才使用 `offset`。保存工作副本后，通过 `pr_captions` 的 `savedTrack` 与 SRT 比较。
- **已有字幕项。** 用从 0 开始的轨道编号调用 `pr_caption_track`，根据索引、文字和时间核对字幕。向 `editSaved` 传 `savedRevision` 和同目录未占用的工程文件名。用 `captions[].style` 设置 PostScript 字体、字号、填色、描边、背景或阴影。明确开启所需外观选项。分段着色的 `runs` 拼接后应与整行完全一致。
- **逐字高亮。** 向 `karaoke` 传同目录的新工程名、去掉首尾空白的单行字幕，以及可选的定剪后 `pr_transcribe` 返回的 `words`。选择 `current` 单字或 `progressive` 累积，用 `maxChars` 控制分页。每个高亮字符至少分配一帧，总计最多 500 步。保留时间副本和 SRT。

保存版编辑和高亮依赖 Premiere 24.5 非公开格式，请使用已备份的工作副本。检查字幕轨可见性，回读样式并对字幕切换和空档取帧。
