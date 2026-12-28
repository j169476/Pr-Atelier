# 片段音量

在 Pr 24.5 和面板 0.4.0 中选中一个音频片段，或传入 `clipId`。每次单独执行一项操作。`pr_run` 自动定位原生立体声音量组件并读取修订。起始电平须为非零静态值。保留已有动画。

- `normalizeAudio` 调整静态增益，默认目标 −16 LUFS，受 −1 dBTP 真峰值和 +15 dB 原生增益上限约束。调用 `pr_run({"operations":[{"op":"normalizeAudio"}]})`。
- `autoDuck` 的目标是音乐片段。对白放在另一条未静音的轨道上。`pr_run({"operations":[{"op":"autoDuck","dialogueTrack":0}]})` 在 A1 有声时将音乐压低 12 dB。
- `audioLevel` 可传相对增益 `deltaDb`、从片段零秒开始的 `envelope`，或传 `duck` 和按序列秒数核准的区间。

自动分析读取常速正放片段所用源文件的第一路音频。噪声也可能触发压低。用 `pr_effects` 回读，试听衔接，并用 `pr_quality` 测成片响度。

若混音应保持一致，用 `pr_quality({"file":"export.mp4","audioReference":{"file":"mix.wav","cuts":[2.5,5]}})` 与独立母带比对。复核固定延迟与两个声道。主动调节增益、压低背景音和变速都会引起差异。

整轨静音用 `mute`，指定 `kind`、从 0 开始的 `track` 和 `muted`。淡入淡出用 `pr_catalog` 查找 `audioTransition`，再单独执行 `transition`。
