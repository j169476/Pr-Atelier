# Pr Atelier 0.4 剪辑指南

以下功能在 `--backend panel` 下可用。查询无需开启写入。每个编辑示例都展示 `pr_plan` 的 `operations` 内容。外层还需传入 `pr_inspect` 返回的 `revision`。检查计划后用同一份 `planId` 和 `revision` 调用 `pr_apply`。不同批次要重新读取工程。

## 查询名称和效果

`pr_catalog` 支持 `videoEffect`、`videoTransition`、`audioTransition`，选填 `query` 按名称过滤。中文 Pr 可尝试查询 `{"kind":"videoEffect","query":"高斯"}`。返回名称已去重。添加效果采用准确的本地化名称，必须单独规划。

```json
[{"op":"addEffect","clipId":"<视频轨道项 ID>","name":"高斯模糊"}]
```

使用 `pr_effects({"clipId":"<轨道项 ID>","at":0.8})` 查询组件、参数和动画。省略 `at` 时读取片段起点。务必使用返回的索引和效果修订。一个片段可以有两个同名效果，索引会随效果顺序改变。部分组件显示名重复，优先结合 `matchName` 和当前值定位。

| 字段 | 含义 |
| --- | --- |
| `revision` | 项目、活动时间线、转场和组件数量等结构信息的修订 |
| `effectRevision` | 指定片段的参数与关键帧修订，单独修改参数也能令旧计划失效 |
| `components[].index` | 操作中的 `component` |
| `components[].params[].index` | 操作中的 `param` |
| `value` | 原生数值、布尔值或二维坐标。动画参数返回采样时刻的值 |
| `keyframable`、`animated`、`keys` | 是否支持动画、是否启用及现有键值和位置 |

## 静态参数和关键帧

下方的索引来自本机测试片。其他片段请按实际查询结果替换。位置采用 Pr 原生归一化坐标，`[0.5,0.5]` 是画面中心。音量参数使用宿主原始数值，不能直接按 dB 填写。

```json
[
  {"op":"setParam","clipId":"<片段 ID>","component":2,"param":0,
   "effectRevision":"<该片段的效果修订>","value":18}
]
```

有关键帧时，静态写入默认受保护。确定要清除该参数已有动画时再加 `"clearAnimation":true`。程序会核对原生回读值，若 Pr 钳制或忽略了输入值，提交结果可能为 `UNCONFIRMED`。

```json
[
  {"op":"keyframes","clipId":"<片段 ID>","component":2,"param":0,
   "effectRevision":"<效果修订>","mode":"upsert",
   "keys":[{"at":0,"value":28,"interpolation":"linear"},{"at":1.6,"value":0,"interpolation":"linear"}]},
  {"op":"keyframes","clipId":"<同一片段 ID>","component":1,"param":1,
   "effectRevision":"<同一效果修订>","mode":"upsert",
   "keys":[{"at":0,"value":100},{"at":3.6,"value":116}]}
]
```

- `at` 是相对该片段开头的秒数。服务将其与片段源入点相加，交给 Pr 组件接口。当前支持常速正放片段。
- 同一时间使用 `upsert` 会更新原键。删除用 `"mode":"remove","keys":[{"at":1.6}]`。删除时只传已存在的时间。键按严格递增顺序排列，每次最多 128 个。
- `interpolation` 可以省略，或传 `linear`、`hold`、`bezier`。插值由 Pr 执行，`pr_effects` 的键列表只包含时间和值。用中间时刻采样验证运动曲线。控制原生贝塞尔速度和影响范围见[高级编辑](ADVANCED.md)。
- 参数计划可批量修改同一片段的多个不同参数，末尾可以附加 `save`。结构修订和效果修订分别校验。修改后请用 `pr_verify({"jobId":"<本次计划 ID>"})` 检查效果修订。

## 转场

使用左侧片段 ID 添加居中交叉溶解。下方示例需要两个紧贴的片段。时长按帧传递，在 25 fps 序列上 20 帧即 0.8 秒。

```json
[{"op":"transition","clipId":"<左侧视频轨道项 ID>","edge":"cut","frames":20,"name":"交叉溶解"}]
```

`edge` 的 `start` 和 `end` 用于单个片段的入场和退场。音频片段可使用 `恒定功率` 等音频转场。每个转场单独规划。交叉转场需要足够的源媒体余量。后段音频没有足够前置余量时，服务会返回 `HANDLES`。视频余量不足时 Pr 可能重复边界帧。可在 `pr_inspect` 的 `active.tracks[].transitions` 查看实际范围。若宿主把转场移到另一侧，服务会报告 `UNCONFIRMED`，先核对现场，再决定是否重做。

## 中文及多行字幕

```json
[
  {"op":"captions","file":"字幕-v1.srt","offset":0,
   "cues":[{"start":0.4,"end":1.8,"text":"第一行\n第二行"},{"start":2,"end":3.6,"text":"画面开始拉远。"}]}
]
```

- 提供 `cues` 时，在提交时以独占模式写入新 UTF-8 SRT，随后导入并创建原生字幕轨。只给 `file` 则使用已有 UTF-8 SRT。字幕单独规划，时间单位为秒，整体平移使用 `offset`。最多 500 条，按时间排列，不得重叠或超过序列时长。
- `captions` 每次成功调用创建一条新字幕轨。自动转写用 `pr_transcribe`。要保留已有轨道和字幕项，使用 `pr_caption_track` 和 `editSaved`，详见[高级编辑](ADVANCED.md)。
- 如果创建轨道失败，已经写入的 SRT 可能仍在工作目录内。检查文件和活动序列，必要时改用已有文件方式继续。

### 核对保存结果

保存后调用 `pr_captions({"file":"字幕-v1.srt","savedTrack":0,"offset":0})`。输出包括 SRT 条目和 `comparison.positions` 中的实际时间、起止帧偏差及 `textConfirmed`。正值表示延后，负值表示提前。只有条目数、文字和所有时刻均匹配时，`exact` 才为真。

此项诊断只读工作目录中已保存的 Pr 24.x 工程，按活动序列 ID 查找字幕轨。压缩工程上限 32 MiB，解压上限 128 MiB。复杂样式、多文本块或不同格式可能无法确认文字。未保存的更改请用时间线取帧检查。不同时间基准之间换算可产生一帧偏差。最终画面是否带字幕还取决于字幕轨可见状态与导出预设。

逐字高亮、分段填色及语音粗剪另见[工作室功能](STUDIO.md)。

## 实机复测

打开独立的 `Pr-Atelier-Test.prproj` 和面板，运行 `npm.cmd run check:edit`。脚本和测试媒体生成器见 [live-edit.mjs](../scripts/live-edit.mjs) 与 [test-media.mjs](../scripts/test-media.mjs)。脚本使用 Windows 自带的 Segoe UI 字体和 FFmpeg，在本机动态生成测试素材。

宿主实现参考 [ComponentParam](https://ppro-scripting.docsforadobe.dev/sequence/componentparam/) 和 [Sequence.createCaptionTrack](https://ppro-scripting.docsforadobe.dev/sequence/sequence/#sequencecreatecaptiontrack)。QE 扩展接口的可用性请以目标机器实测为准。
