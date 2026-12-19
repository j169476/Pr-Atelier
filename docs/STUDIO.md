# Pr Atelier 工作室功能

用 `pr_capabilities` 检查 0.4.0 面板连接、写入、预览和离线模型。推荐先剪口播，再在定稿上做运动，最后制作字幕。每次提交后重新调用 `pr_inspect` 核对当前工程、序列与修订。

**文件范围**　`timelineEdit`、`karaoke` 和 `editSaved` 使用 Pr 24.5 非公开工程格式，存在兼容性与宿主退出风险。处理重要素材前保存、备份并关闭无关工程。为新工程指定同目录下空闲的文件名，路径相对工作区。保留源媒体与生成的 SRT，切换工程后核对实际时间线。提交失败时检查 `pr_job`、输出文件及当前打开的工程，避免重复执行。

## 1. 语音去静音和口误剪辑

`pr_speech_cut` 临时导出完整活动序列的 WAV 混音并在本机识别，最长 600 秒。需要 `--write --preview`、离线识别依赖和 Pr WAV 预设。它会返回待核对的计划，提交时才执行剪辑。**创建工程副本传 `file` 和 `savedRevision`，新建粗剪序列传 `name`，两组参数互斥。** 以下均以普通话口播为例，两种模式共用识别参数。

### 在新工程中保留多轨、效果与原生链接

用 `pr_route({"task":"speech","technique":"speech-ripple"})` 检查环境。实验功能仅限 Pr 24.5。备份并保存工作工程，再调用 `pr_timeline({})` 检查轨道锁、同步锁及链接组。将同一快照的两项修订传入 `pr_speech_cut`。假设当前工程在工作区根目录，下面的 `file` 为输出工程名。

```json
{
  "revision": "<revision>",
  "savedRevision": "<savedRevision>",
  "file": "口播多轨版.prproj",
  "language": "zh",
  "minSilence": 0.55,
  "padding": 0.12,
  "thresholdDb": -38,
  "repeats": true,
  "corrections": true
}
```

返回的 `timelineEdit` 计划在全部轨道上做波纹删除。`analysis.cuts` 是以序列秒数表示的候选区间，`operations[0].remove` 才是实际删除的帧区间。服务先合并候选，再向内取整以保护相邻语音。例如 25 fps 下的 `[2.01,3.19)` 秒会删除 `[51,79)`，即第 51 至 78 帧。最多 100 个合并后的删除区间。核查 `preview.keep`、`preview.totalFrames`、受影响的轨道和链接数量。

若只想采用上例这一处删除，另用 `pr_plan` 单独规划。所有帧号都从本次操作前的原序列第 0 帧起算。

```json
{
  "revision": "<revision>",
  "operations": [{
    "op": "timelineEdit",
    "file": "口播多轨-复核版.prproj",
    "savedRevision": "<savedRevision>",
    "remove": [{"start": 51, "end": 79}]
  }]
}
```

提交时会基于已保存状态创建并打开同目录的新工程，原工程不被覆盖。当前要求素材在线、常速正放，无已有转场、序列标记和显式入出点。受影响的轨道需解锁并启用同步锁。保留的音乐、叠层和字幕随画面一起移动，截短的字幕仍保留整条原文。逐一检查音乐跳接、字幕文字、画面与语音。完整限制见[多轨时间线](TIMELINE.md)。

### 从源素材建立独立粗剪序列

用 `pr_route({"task":"speech","technique":"speech-cleanup"})` 检查单对音视频条件。给 `pr_speech_cut` 传入唯一的新序列名。

```json
{
  "revision": "<pr_inspect 返回值>",
  "name": "口播粗剪 01",
  "language": "zh",
  "minSilence": 0.55,
  "padding": 0.12,
  "thresholdDb": -38,
  "repeats": true,
  "corrections": true,
  "fillers": ["嗯", "呃"],
  "removePhrases": ["这一段不要"]
}
```

此模式要求一对从第 0 秒开始连续、同步、在线、常速正放的音视频轨。叠层、错位、静音、禁用、变速和已有转场会被拒绝。查看 `analysis.keep` 和按帧对齐的 `preview.parts`。保留区间可跨切点，按素材入点拆成至多 100 个源子剪辑。新序列和子剪辑会保留在当前工程内，调色、动画、字幕和混音留在原序列。按需保存工程。

若要更改保留区间，另用 `pr_plan` 规划。以下各段代码是 `operations` 数组。这里的 `keep` 使用序列秒数，提交时按视频帧对齐。

```json
[{"op":"speechCut","name":"手工复核版","keep":[{"start":5.44,"end":9.36},{"start":10.56,"end":14.76}]}]
```

### 两种模式的候选判据与复核

| 判据 | 说明 |
| --- | --- |
| `silence` | 结合 10 毫秒音量窗口和识别词的空档检测停顿。`thresholdDb` 为 RMS 阈值，`minSilence` 和保护相邻语音的 `padding` 均以秒计 |
| `repeat` | 相邻的完整重复片段，保留最后一遍。刻意重复可设 `repeats:false` |
| `correction` | 检测“说错了，重来”等明确重说信号，且后一句与前一句开头至少 4 个字符相同。用 `corrections:false` 关闭 |
| `filler` | 识别到的独立犹豫词。传空数组关闭。语音模型有时会直接省略犹豫词 |
| `phrase` | 匹配明确传入的排除词句。多字词内的边界按字符估计 |

自动判据无法判断所有语义错误。背景音乐可能掩盖停顿，多人对话和刻意重复也可能造成误判。若没有可用剪点，`pr_speech_cut` 返回 `NO_CUTS`。可用 `pr_transcribe` 传 `cleanup:true` 只看候选，支持单个文件或序列，最多 600 秒，不能同时设置局部转写窗口。文件时间相对素材起点，勿直接套用到不同剪辑的时间线。

先对照实际混音检查 `analysis.cues`、`analysis.cuts` 和 `analysis.keep`。选定最终计划后，将它的 `revision` 和 `planId` 传给 `pr_apply`。提交后用 `pr_verify` 核对任务，回听剪点并检查音画同步。需要制作字幕时，对定剪版本重新转写。

## 2. 原生空间贝塞尔

在 `pr_effects` 定位运动组件的“位置”参数，用 `keyframes` 写两枚或多枚二维键，保存工程。调用 `pr_curve` 获取当前片段、组件和参数对应的 `savedRevision` 和 `effectRevision`。

```json
[{
  "op":"editSaved", "file":"路径版.prproj", "savedRevision":"<磁盘修订>",
  "paths":[{
    "clipId":"<时间线片段 ID>","component":1,"param":0,"effectRevision":"<效果修订>",
    "from":0,"to":3.84,"controls":[[0.465,0.44],[0.535,0.44]]
  }]
}]
```

`from` 和 `to` 为从片段起点计时的相邻位置键。两个控制点是绝对归一化画面坐标，左上角为 [0,0]，右下角为 [1,1]，允许有限范围内的画外点。Pr 保存相对端点的切线向量，`pr_curve` 的 `inTangent`、`outTangent` 可用于核对。时间插值独立保留，空间手柄改为手动。共享关键帧应连同邻段复核。只支持常速正放的“运动 → 位置”。最多 32 段。路径偏移可能露出黑边，可先适度放大。用 `pr_effects` 传入 `at` 采样运动轨迹。

## 3. 描边、背景、阴影及文字分色

用 `pr_caption_track({"track":0})` 查看 `appearance` 与多段颜色 `runs`。可在已有字幕上只传需要修改的样式字段。例子同时指定两种填色。

```json
[{
  "op":"editSaved", "file":"样式版.prproj", "savedRevision":"<磁盘修订>",
  "captions":[{
    "track":0,"index":0,"text":"今天一起学习",
    "runs":[{"text":"今天","fill":"#FFCA4A"},{"text":"一起学习","fill":"#FCFAF4"}],
    "style":{
      "font":"MicrosoftYaHei-Bold","fontSize":56,
      "stroke":{"enabled":true,"color":"#0A1730","width":3},
      "background":{"enabled":true,"color":"#2E4168","opacity":94,"padding":16,"radius":52},
      "shadow":{"enabled":true,"color":"#050B1B","opacity":76,"angle":138,"distance":5,"size":2,"blur":5}
    }
  }]
}]
```

`enabled` 控制各项开关，背景与阴影透明度参数 `opacity` 取 0–100，数值越高越不透明。角度以度为单位。仅设置开关时沿用原有数字，默认透明度为零的背景还需设置 `opacity`。宽度、边距、圆角和阴影按 Pr 控件数值输入。分色文字按顺序拼接必须等于整条字幕。每条最多 32 个同字型颜色段。若只改文字且未指定 `runs`，会按第一段样式重建整条。复杂多文本块、多字体、锁定轨及不支持的工程布局会被拒绝。

## 4. 逐字高亮

在已剪好的活动序列上调用 `pr_transcribe` 并传入 `revision`、`language:"zh"` 和 `words:true`，校对后把 `cues` 和 `words` 交给下面的操作。时间均为绝对序列秒数。手工测试也可以单独提供 `cues`。

```json
[{
  "op":"karaoke","file":"高亮版.prproj",
  "cues":[{"start":0,"end":2.4,"text":"欢迎来到工作室"}],
  "words":[{"start":0,"end":0.6,"text":"欢迎"},{"start":0.6,"end":1.2,"text":"来到"},{"start":1.2,"end":2.4,"text":"工作室"}],
  "mode":"progressive","maxChars":18,
  "baseColor":"#FCFAF4","activeColor":"#FFCA4A",
  "style":{"font":"MicrosoftYaHei-Bold","fontSize":56,
    "stroke":{"enabled":true,"color":"#0A1730","width":3},
    "background":{"enabled":true,"color":"#2E4168","opacity":94,"padding":16,"radius":52},
    "shadow":{"enabled":true,"color":"#050B1B","opacity":76,"angle":138,"distance":5,"size":2,"blur":5}}
}]
```

- `current` 仅高亮当前字，`progressive` 将读过的字累积着色，每页重置。高亮色与底色使用 `activeColor` 和 `baseColor`。标点随邻字高亮，Unicode 组合字形保持完整。单个语音词内均分时间，没有提供词时间时按字幕时长估计。并非逐字声学强制对齐。
- `maxChars` 限制每页有效字形数量，优先在标点或空格处分页。每字至少一帧，最多 500 步。每一步对应一条真实的 Pr 字幕项，同一句文稿出现多次是预期行为。请在制作高亮前完成大段文字校对。
- 会另存当前工作状态到 `高亮版-timing.prproj`，生成 `高亮版.srt` 并建立新轨，再打开 `高亮版.prproj`。文件名均需空闲。SRT 仅用于时间分段，包含重复行，不保留分色。最终样式保存在工程中。旧轨道保留，务必检查哪条字幕轨可见。
- 该流程含多步 Pr 调用，失败后可能留下部分文件或新子剪辑。先检查当前状态再继续。更多说明见[验收记录](ACCEPTANCE.md)。
