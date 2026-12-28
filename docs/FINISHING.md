# 片段音量、Lumetri 和成片检查

## 先读取目标

选中一个目标片段，向 `pr_run` 传入下方任一操作示例。也可以用 `pr_inspect` 查看片段 ID，在操作中指定 `clipId`。同一片段存在多个同类效果时，先用 `pr_effects` 确认 `component`。

`audioLevel` 和 `lumetri` 限 Pr 24.5。服务按实际组件签名、参数位置、名称、类型及动画状态生成普通 `setParam` 或 `keyframes` 操作，结果在 `preview.native`。提交前检查这些值。若参数已有动画、布局无法识别或修订失效，重新读取并检查已有键。不要尝试自动清空动画。

## 立体声片段音量

在 Pr 24.5 和 0.4.0 面板中，选中**一个音频片段**，把下列任一示例直接传给 `pr_run`。服务自动定位启用的立体声音量组件，并读取当前工程和效果修订。也可在操作中指定 `clipId`。每个示例单独执行，修改留在打开的工程里，不会自动保存或改写源文件。

### 归一化片段响度

选中要调整的口播片段。以下数值都是默认值，可省略。

```json
{"operations":[{"op":"normalizeAudio","targetLufs":-16,"peakDb":-1}]}
```

FFmpeg 按源入出点测量综合响度和真峰值。服务根据当前片段电平计算相对调整量，一次写入静态增益。`targetLufs` 可设 −40 至 −5 LUFS，`peakDb` 可设 −12 至 0 dBTP。若目标会超过真峰值上限或 Pr 的 +15 dB 增益上限，实际响度会低于目标。查看返回的 `analysis` 中的 `deltaDb`、`estimatedLUFS`、`estimatedTruePeakDbTP` 和 `limitedBy`。全静音或过短、无法测出响度的片段会被拒绝。

### 让背景音乐自动避开对白

将对白放在未静音的 A1，选中另一轨上的**音乐片段**。下面的操作根据 A1 的发声区间，给音乐添加音量关键帧。

```json
{"operations":[{"op":"autoDuck","dialogueTrack":0,"deltaDb":-12,"rampSeconds":0.2}]}
```

`dialogueTrack` 从 0 开始，默认 0。默认衰减 12 dB，进入和退出各 0.2 秒。`thresholdDb` 是静音门限，默认 −38 dB，可设 −80 至 −10。`minSilence` 默认 0.35 秒，可设 0.1 至 10 秒。程序只扫描与音乐重叠的已启用对白片段，略微提前压低、延后恢复，并合并过近的区间。用序列秒数查看 `analysis.spans`。

两种自动分析都要求可读取的本地源文件和常速正放片段。测量取源文件第一路音频，不含 Pr 插件或轨道混音。压低依据音量门限，噪声也可能触发，无法分离同轨的对白与伴奏。要按文字内容精确指定压低位置，可使用下面的手工区间。

### 手动电平与包络

下面的 `audioLevel` 将当前电平降低 6 dB。三个模式一次只选一种。

```json
{"operations":[{"op":"audioLevel","deltaDb":-6}]}
```

| 模式 | 时间基准和限制 |
| --- | --- |
| `deltaDb` | 整段相对当前值调整 −60 至 +12 dB |
| `envelope` | 从片段零秒开始的 2–128 个 `{at,deltaDb}`，按秒递增，使用线性音量键 |
| `duck` | 最多 500 个序列秒数区间。与自动压低一样，衰减 −60 至 −0.1 dB，进入和退出各 0.01–5 秒，最多生成 128 个键 |

例如，在序列第 1 至第 3 秒压低选中的音乐。可从复核后的转写结果提取 `start` 和 `end`，去掉文字。若使用原始素材的时间，先映射到序列。

```json
{"operations":[{"op":"audioLevel","duck":{"spans":[{"start":1,"end":3}],"deltaDb":-12,"rampSeconds":0.25}}]}
```

三项操作都要求原生 `Internal Volume Stereo` 的电平为非零静态值。已有动画时先用 `pr_effects` 检查，避免覆盖原有键。若需要先审阅，向 `pr_plan` 传 `revision`，操作中补上 `clipId`，手动 `audioLevel` 还要补 `effectRevision`。确认后用 `pr_apply` 提交。调整后抽查对白前、中、后的音量，试听接点，并用 `pr_quality` 测成片响度与真峰值。

## Lumetri 基本校正

选中一个视频片段，直接传入要修改的参数。缺少 Lumetri 时，服务会自动添加并读回实际组件索引，再写入参数。

```json
{"operations":[{"op":"lumetri","settings":{"temperature":4,"tint":1,"saturation":95,"exposure":0.2,"highlights":-10}}]}
```

使用绝对值。曝光 `exposure` 接受 −5 到 5，饱和度 `saturation` 接受 0 到 200。色温 `temperature`、色调 `tint`、对比度 `contrast`、高光 `highlights`、阴影 `shadows`、白色 `whites`、黑色 `blacks` 均为 −100 到 100。当前适配已知中英文布局，其他语言或版本可能拒绝。用同一时间戳的导出画面对照。参考镜头匹配和 .cube 的用法与限制见[调色指南](COLOR.md)。

## 成片检查

先将导出任务 ID 交给 `pr_verify`。带文件指纹的任务会返回 `exportMatch`，核对文件身份、大小和修改时间。再对已经生成的工作区媒体调用 `pr_quality`。使用文件相对路径，最长 600 秒。长文件可用重叠窗口，报告中的时间是绝对文件秒数。面板后端可在未连接 Pr 时检查本地文件。

```json
{"file":"delivery.mp4","start":0,"end":8,"blackSeconds":0.12,"frozenSeconds":1,"silenceSeconds":0.35,"silenceDb":-45}
```

- 用 FFmpeg 检查第一路视频和第一路音频。缺失的流返回 null。输出包含时长、编码、分辨率、平均帧率、采样率和声道数。
- 静帧按 −50 dB 噪声阈值检测，黑帧使用 98% 画面占比和 0.1 像素阈值。上例四个阈值取默认值。静止标题、缓慢变化的字幕、淡出和语气停顿均可能触发提示。请在 `intervals` 的边界取帧或试听后判断。
- 返回所测窗口的综合响度 LUFS、响度范围 LU、真峰值 dBTP。数字全静音可能没有可表示的真峰值。不要将分段响度直接取算术平均。
- 最多返回 500 个区间。若 `truncated` 为真，缩小窗口复查。此工具没有评估字幕语义、音画同步或艺术质量。

<a id="audio-reference"></a>

## 同路径换源后的音频复核

选用剪辑顺序、混音和时间起点一致的独立参考文件。将成片放在外层 `file`，参考混音放在 `audioReference.file`，两者均为工作区相对路径。以下示例检查成片前 90 秒。省略 `audioReference` 时，原有质检结果保持不变。

```json
{"file":"delivery.mp4","start":0,"end":90,"audioReference":{"file":"mix.flac","cuts":[52.5,59.8,77.7,81],"toleranceMs":50,"windowSeconds":0.5}}
```

1. `cuts` 可省略。按文件绝对秒递增填写最多 100 个剪点，必须落在扫描范围内部。每个剪点的前后两侧、扫描起点和终点各取默认 0.5 秒，遇相邻剪点或文件边界就截短。`windowSeconds` 可选 0.1 至 2 秒。
2. 两个文件的第一路音频须同为单声道或同为立体声。按 24 kHz 解码，用分布在整段的有声样本估计一个固定延迟，避免把局部错音单独对齐。`toleranceMs` 为双向搜索上限，默认 50 毫秒，允许 0 至 100，填 0 可关闭补偿。正的 `delayMs` 表示导出声音较晚。报告按参考文件绝对秒计，在成片中试听时加上 `delayMs / 1000`。参考比对与外层黑场、静音等检测各有自己的时间依据。
3. 查看 `audioComparison`。先核对 `coverage` 和 `delayMs`。在 `probes` 个有声样本中，`support` 表示支持本次延迟的样本数。周期性声音可能存在多个相似的时移，无支持时按零偏移比对。存在时钟漂移、变速、转场、音量处理或不同编码时，请复听候选。
4. `windows` 逐项报告 `head`、`tail`、`before` 和 `after`。另外以 100 毫秒为单位逐声道扫描整个可比范围，末尾不足 20 毫秒的余量并入上一块。均方根电平不超过 −60 dBFS 视为低电平。单侧低电平记为 `dropout` 或 `unexpectedAudio`。两侧有声时，归一化波形相关系数低于 0.90 记为 `different`，否则电平相差超过 3 dB 记为 `level`。相邻同类异常合并进 `intervals`，声道编号从 0 开始。最多返回 100 段，`truncated` 为真时缩小范围复查。
5. `status=ok` 只表示分析执行成功。`matches=false` 表示发现差异。未发现差异时，如果缺少覆盖、所有块都安静、或有不足 20 毫秒的取样窗，返回 `null`。其余情况下返回 `true`。双侧安静的窗口标为 `quiet`，无法据此确认声音内容。覆盖终点允许 1 毫秒的封装舍入误差。

若差异集中在被替换的片段，先保留异常导出和原序列，再尝试用新路径重新导入相应媒体，在副本中导出并复检。此工具仅对本地文件做信号比较，不会刷新缓存、重新链接媒体或阻止导出。
