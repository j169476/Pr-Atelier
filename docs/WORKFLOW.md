# 从素材到成片

<a id="shot-review"></a>

## 导入、建序列与逐帧审片

新建前在工作区准备好父目录。对新文件路径，`PARENT_MISSING` 表示上级不存在，`PARENT_NOT_DIRECTORY` 表示上级是文件，`LINK` 表示路径含链接，`EXISTS` 表示目标已被占用。`detail.segment` 显示首个有问题的相对路径，`detail.index` 从零开始。路径错误不会触发启动。

1. 用 `import` 导入素材，在 `edits[].items` 中按请求顺序读取 `file` 和 `itemId`。不同目录的同名文件按源路径匹配。重复路径或多个候选的 ID 留空，核对素材箱后再选。旧面板缺少源路径回执，升级到 0.5.1 才能直接取得映射。
2. 单独提交 `sequence`，用上一步的素材 ID 排列 `itemIds`。名称含斜杠或反斜杠时，计划会提示宿主可能把名称当作路径。核对新增且已激活的序列 ID、素材顺序、片段覆盖和总长。读回名称变化时，回执在 `edits[0]` 保留 `requestedName`、`actualName`、`sequenceId` 及警告。不同镜头的音视频轨道覆盖不一致时检查 `mixedStreamIndexes`。音频素材或无声素材本身可能只有一类轨道。
3. 如需更正名称，将下列示例中的 ID 换成回执中的 ID，调用 `pr_run`。选择未占用且不含路径分隔符的名称。改名不切换序列，保存需另行执行。

```json
{"operations":[{"op":"renameSequence","sequenceId":"sequence-id","name":"Main Cut 60p"}]}
```

### 帧标记

`markers` 单独使用。一次 1–128 项，受 245759 字节的总载荷上限约束。起始帧从零开始，结束帧排他。每个键 1–64 字符，写入可见备注前缀 `[PrAtelier:key]`，不要删除前缀。预检时同一批内重复键、同帧占位、已有键的内容变化均会阻止写入。和现有标记完全一致的键会跳过。

```json
{"operations":[{"op":"markers","items":[{"key":"shot-01","frame":0,"name":"Open"},{"key":"shot-02","frame":180,"endFrame":210,"name":"Hold","comments":"Check the light"}]}]}
```

先在 `pr_plan` 加入当前 `revision` 并核对 `preview.create` 与 `preview.skipped`。每个原生批次最多 32 项，逐批回读。遇到 `unconfirmed` 或 `detail.retrySafe=false` 时，用 `pr_job`、`pr_verify`、`pr_inspect` 检查已写范围。进度的 `completed` 是宿主返回的步数。只有确认宿主空闲、目标改动缺失后才重新规划。恢复标记要沿用原键。历史记录保留有限的计数和 ID，不记原始请求、标记正文或完整路径。

### 像素和质检

`pr_preview` 默认等比适配 960×540。回执列出源尺寸 `sourceSize`、捕获尺寸 `frameSize`、PNG 尺寸 `imageSize` 和两轴 `scale`。以下两次调用分别预览时间线和工作区文件。坐标从左上角算起，宽高各 1–1024。局部按 RGBA8 输出，保留源像素网格。时间线捕获尺寸与序列不一致时返回 `RESOLUTION`，可改用全分辨率输出文件。源文件预览按自动旋转后的尺寸计坐标。

```json
{"frame":9270,"crop":{"x":969,"y":339,"width":351,"height":237}}
```

```json
{"file":"out/master.mp4","at":154.5,"crop":{"x":969,"y":339,"width":351,"height":237}}
```

给 `pr_quality` 传文件路径。开启 `--preview` 后加 `evidence` 可取得黑场和静帧候选的首、中、末帧拼图，默认每页 3 段，最多 4 段。按 `nextOffset` 翻页，`rows[].intervalIndex` 对应原候选。单帧最多 8,847,360 像素，窗口最多 100,000 个视频时间戳。取样失败查看警告，勿把缺失证据视为全黑。

```json
{"file":"out/master.mp4","evidence":{"offset":0,"limit":4,"highlightThreshold":64},"intentRanges":[{"start":0,"end":2,"label":"Opening hold","type":"black"}]}
```

`maxLuma` 按原始编码坐标的全分辨率 8 位 RGB 和 Rec.709 系数计算，范围 0–255。`highlightBox` 是达到阈值的像素包围框，无高亮时为 null。拼图保留每格最亮像素，便于定位微光。最多 16 段意图区间，以文件绝对秒计，`intentMatches` 标记完整或部分重合。原始黑场、静帧、静音、响度和真峰值仍保留。

<a id="native-project"></a>

## 从零进程到重新打开

`pr_open_project` 分别报告是否打开工程与 `timelineReady`。冷启动时，带序列的工程会多次核对同一活动序列。返回 false 时检查 `pr_inspect`，必要时指定 ID 调用 `openSequence`。如果工作区切换导致面板空白且离线，在窗口菜单中关闭并重新打开 Pr Atelier，先检查工程路径和修订再操作。不要重复启动 Pr。

使用 Windows、Premiere 24.5、签名面板 0.5.1 和 `--backend panel --write`。安装面板前正常退出 Premiere。确认 Codex 已按 README 配置公共目录变量。首次调用需要工作区内一个已经存在的父目录。以下步骤中省略的值都来自前一步的回执。

1. 用 `pr_capabilities` 检查连接。用 `pr_new_project({"file":"edit/新工程.prproj","launch":true})` 打开无工程参数的 Premiere，等待面板在线后调用原生新建。目标已存在、打开了其他工程、工程数未知或已有进程但面板离线时会停下。省略 `launch` 要求面板已经在线。
2. 核对 `created`、`project.file`、`project.id` 和 `summary`。例如用 `pr_run({"operations":[{"op":"bin","name":"回读验证"}]})` 添加一个素材箱，再用 `pr_inspect({"section":"project"})` 取最新修订。
3. 确认要保存全部修改后，用 `pr_save_project` 传入 `file` 和最新 `revision`。检查返回的 `saved`、`file.sha256` 和 `saveId`。一次性凭据只在该 MCP 会话有效，十分钟后过期。其他写操作会使其失效。
4. 获准退出时，调用 `pr_quit`，传入相同的相对路径字符串 `file`、保存回执中的 `revision` 和 `saveId`。此操作不会主动保存、放弃修改或关闭其他工程。确认 `exited:true` 和 `pr_job` 的 `done`。退出作业的 `pr_verify` 仅核对历史回执，返回 `recordedOnly:true`。
5. 调用 `pr_open_project({"file":"edit/新工程.prproj","launch":true})`，核对原路径和文档 ID。用 `pr_inspect({"section":"items"})` 检查素材箱。保存作业可用 `pr_verify` 比较修订和磁盘摘要。

### 失败时怎么处理

- `PROJECT_OPEN`、`PROJECT_MISMATCH` 或 `PROCESS` 提示工程数量、身份或进程不符合预期。先检查现场。不会自动关闭原有工程。
- `STALE` 或 `SAVE_REQUIRED` 提示已发生变化或没有合适的保存回执。重新检查，确认可以保存后再操作。
- `UNCONFIRMED` 表示结果尚未确认。用 `pr_job` 和 `pr_inspect` 查看状态，核对进程、文件与原生保存提示。避免重复新建、保存或退出。

无参数启动等待面板最多 120 秒，新建和保存的宿主响应各最多 120 秒，退出确认预算为 45 秒。Codex 示例的 630 秒工具超时可覆盖冷启动及新建。进程检查使用 Windows 自带 PowerShell 只读查询 PID、启动时间与安装路径。没有可靠的全量未保存标志，结构修订可能遗漏手工效果编辑，原生保存提示仍然有效。测试期间保持客户端连接。

<a id="project-open"></a>

## 打开并核对工作区工程

先用 `pr_capabilities({})` 查看 `connection.online` 和 `ready.projectFile`。所有文件参数都相对于 `workspace`。例如根目录是 `D:/Video` 时，传 `edit/片头.prproj`。工作区内的工程可用 `pr_inspect({}).project.file` 核对。模板的副本有时沿用同一文档 ID，核对时也要看路径。

在已启用面板的机器上，`--backend panel --write` 提供 `pr_open_project`。省略 `launch` 只核对已打开工程。需要打开时传入以下参数。

```json
{"file":"edit/片头.prproj","launch":true}
```

| 观察结果 | 如何继续 |
| --- | --- |
| `launched:false` | 目标已在前台工程中，无需再次启动。核对返回的 `project.file` 和 `summary`。 |
| `launched:true` | 已发出一次打开请求，面板回读到同一路径及修订。空工程允许没有活动序列。 |
| `PROJECT_OPEN` | 检测到另一工程，未发出启动请求。先核对正在编辑的版本。 |
| `BUSY` 或 `PAIRING` | 检查面板暂停状态和连接文件，恢复后再检查当前工程。 |
| `UNCONFIRMED` | 启动后 120 秒内没有确认目标、出现异名工程或等待中断。检查欢迎页、对话框和扩展状态，用 `pr_job` 和 `pr_inspect` 核对，避免重复启动。 |

客户端的工具超时建议设为 180 秒或更长，给启动前的检查留出时间。现有 Codex 示例的 630 秒足够。发出一次打开请求后，服务最多等待 120 秒。支持 MCP 进度通知的客户端可从消息开头获取作业 ID。阶段变化时会更新进度，持续等待时约每 10 秒更新一次。

用 `pr_job({"jobId":"…"})` 查询 `progress.stage` 和 `progress.elapsedMs`。等待面板时可能看到 `panel offline`、`panel busy` 或 `no active project`。尚无最终回执时，归档查询的 `phase` 为 `unconfirmed`。成功核对后阶段变为 `confirmed`，回执为 `done`。取消等待不会关闭 Premiere。

Codex 客户端按白名单传递环境变量。升级已有配置时，合并 README 的 `env_vars` 行并重新连接服务。本机缺少三个 Windows 公共组件目录变量时，主窗口显示了正确的文件名，CEP 面板却始终离线。首次安装仍需在 Premiere 中启用扩展。离线只说明面板不可达，无法据此断定 Premiere 已退出。启动请求只允许工作区内已有的普通 `.prproj`，不会代替用户保存、关闭工程或操作系统对话框。

## 批次与导出状态

`pr_capabilities.limits` 报告每批最多 32 步。解析路径等参数后的操作数组上限为 245759 个 UTF-8 字节，CEP 的完整请求上限为 262144 字节。前者按紧凑 JSON 计算，见计划的 `batch.operationCount` 和 `batch.payloadBytes`。超限时看错误的 `detail`。同一序列的一组镜头标记可用一个 `markers` 操作，服务端按批次回读。含生成 ID 或需要单独提交的操作要按依赖划分。

`pr_export` 返回 `phase:"planned"` 和 `next:"pr_apply"` 时还没有创建文件。复核文件名和范围后，把同一会话的 `planId` 与 `revision` 交给 `pr_apply`。收到 `phase:"done"` 时检查 `files` 中的文件名、字节数和导出指纹。需要再次核实时把 `jobId` 交给 `pr_verify`。

## 按帧预览和字幕检查

序列预览二选一，用 `pr_preview({"frame":752})` 指定零基帧，或用 `pr_preview({"at":5})` 指定秒数。在起始时码为零的 24 fps 序列中，第 752 号帧对应 `00:00:31:08`。截断为 31.333333 秒会落到上一帧。返回的 `at` 表示帧起始秒数，`timecode` 来自宿主，包含序列起始时码。源素材仍使用 `file` 和 `at`。

常规 `pr_inspect` 的 `active.tracks` 只列音视频。单独传 `{"section":"captions"}` 可检查工作区内 Pr 24.5 活动序列的保存版字幕。结果在 `captions.tracks`，含轨道下标、条数、起止秒数、静音和锁定标志。缺少的标志或空轨的时间为 `null`。该读数忽略未保存改动，无法判断最终成片中字幕是否可见。查看文字时再用 `pr_caption_track`。

## 直接控制

把需要立即执行的操作交给 `pr_run`。例如用下面一组参数跳到第 5 秒、静音第二条音频轨并添加标记。

```json
{"operations":[{"op":"seek","at":5},{"op":"mute","kind":"audio","track":1,"muted":true},{"op":"marker","at":5,"name":"检查画面"}]}
```

用 `pr_preview({"at":5})` 取当前序列画面。涉及特定片段时先用 `pr_inspect` 找到 ID，需要效果参数时用 `pr_effects` 找到组件及参数索引。传给 `pr_run` 的操作字段与 `pr_plan` 一致。可以省略 `revision`、`effectRevision` 和 `savedRevision`，已提供的值仍会校验。`pr_run` 会直接写入，重复调用会执行新的操作。需要先看剪辑计划时仍可用 `pr_plan` 加 `pr_apply`。

<a id="controls"></a>

## 播放、步进与选择

下表每行单独调用一次 `pr_run`。轨道和片段下标从 0 开始。

| 目标 | 参数 |
| --- | --- |
| 播放当前序列 | `{"operations":[{"op":"play"}]}` |
| 暂停 | `{"operations":[{"op":"pause"}]}` |
| 暂停时后退一帧 | `{"operations":[{"op":"step","frames":-1}]}` |
| 选择 V1 第二段 | `{"operations":[{"op":"select","kind":"video","track":0,"index":1}]}` |
| 追加选中另一片段 | `{"operations":[{"op":"select","clipIds":["<片段ID>"],"add":true}]}` |
| 清空音视频选择 | `{"operations":[{"op":"select","clipIds":[]}]}` |

播放时保持 Pr 在前台，用同一个会话直接暂停。后台播放可能收到命令但画面停留原位。播放过程中读取完整时间线可能要等到片尾。暂停后再读 `active.playhead`。步进按序列时间基计算，到首帧和最后一帧为止。

片段的 `selected` 可从 `pr_inspect` 回读。选中一个对应类型的片段后，`pr_run` 可在音量、响度、压低音乐、Lumetri、匹配、LUT 和添加视频效果时省略 `clipId`。显式 ID 优先。操作对象中的 `component` 仅在有多个同类组件或需明确目标时指定。

<a id="recovery"></a>

## 可选的检查点与恢复

| 需要 | 调用 |
| --- | --- |
| 保存工作区工程的磁盘版本，不切换工程 | `pr_run({"operations":[{"op":"snapshot"}]})` |
| 列出最近的快照 | `pr_history({})` |
| 核对快照文件完整性 | `pr_history({"checkpointId":"<ID>"})` |
| 在原目录另开新工程 | `pr_run({"operations":[{"op":"restoreCheckpoint","checkpointId":"<ID>","file":"恢复版.prproj"}]})` |
| 查看最近作业 | `pr_history({"kind":"jobs","limit":10})` |
| 核对某次写入 | 用返回的 `jobId` 调用 `pr_job` 或 `pr_verify` |

快照来自工作区中最近保存的工程，单文件上限 32 MiB，有活动序列即可创建。快照沿用原有素材引用。需要包含未保存修改时，先按用户意图保存。若来源是 `work/片头.prproj`，则恢复文件可填 `work/恢复版.prproj`。恢复后原工程和当前工作版本都保留。快照使用同一工作区内的 `.pr-atelier-checkpoints` 目录，不要求原工程文件仍然存在。

作业结果中的 `changes` 会列出可确认的片段、轨道、标记、效果和字幕变化。快速控制返回的 ID 也能在重启后查询。失联时先查看最后阶段，`dispatched` 代表已尝试发送，`returned` 代表收到该批响应，`done` 代表整项操作已确认。若无最终确认，核对工程和目标文件后仅补做欠缺部分。MCP 客户端可以取消请求，已送入 Pr 的同步命令可能继续运行。

## 多步计划

以下示例展示 MCP 工具参数。实际 ID 和修订号来自同一会话的工具响应。

先用 `pr_route({})` 查看[可选流程](SKILLS.md)。口播剪辑需要保留原有字幕、调色和混音时，选择 `speech-ripple`，或在包含 `speech-cleanup` 的路由中设置 `preserveTimeline: true`。手工重排多轨时间线选 `native-timeline`。路由本身不修改工程。

## 先确定操作对象

调用 `pr_capabilities({})` 确认后端和权限。调用 `pr_inspect({})` 取得 `revision`，工程名在 `project.name`，可切换序列在 `sequences`，素材和箱在 `items`。活动序列的轨道、标记和播放头在 `active` 下。没有活动序列时该字段为 null。

`section` 可设为 `project`、`items`、`timeline` 或默认的 `all`。默认每页 200 项，用 `offset` 和 `limit` 翻页。一次最多 1000 项，分别应用于素材、标记和每条轨道。轨道索引从 0 开始。`pr_inspect` 的时间以秒表示，`pr_timeline` 的区间使用视频帧号。每秒为 254016000000 个 ticks，除以 `active.ticksPerFrame` 得到帧率。

如需保留原工程，调用 `pr_checkpoint` 并传入下方参数。

```json
{"revision":"<当前修订>","file":"粗剪-v1.prproj"}
```

该工具只生成计划。确认目标后，把返回的两个字段交给 `pr_apply`。

```json
{"planId":"<计划 ID>","revision":"<计划附带的修订>"}
```

每次提交后重新读取 `pr_inspect`。后续的 `pr_plan`、`pr_speech_cut` 和 `pr_export` 也使用相同的提交方式。

## 剪辑已有口播

以下为两条独立路径。都需要 `--write --preview`、离线识别和 WAV 预设，输入为不超过十分钟的完整活动序列。只想查看候选时，可先调用 `pr_transcribe({"revision":"<当前修订>","language":"zh","cleanup":true})`。

**保留原生多轨剪辑。** 仅限 Pr 24.5 的实验功能。先备份并保存，再调用 `pr_timeline({})`，检查 `tracks` 的锁定与同步锁状态、剪辑帧位及 `links`。假设工作工程在工作区根目录，把同一快照的两项修订和空闲文件名传给 `pr_speech_cut`。

```json
{"revision":"<revision>","savedRevision":"<savedRevision>","file":"口播-保留多轨.prproj","language":"zh"}
```

查看 `analysis.cuts` 中的候选秒数和 `operations[0].remove` 中的实际删除帧区间。核查 `preview.keep`、`preview.tracks` 和总长。提交这份 `timelineEdit` 计划会对全部轨道波纹删除，在原工程同目录创建并打开新工程。副本只含已保存状态。检查音乐接点及截短后仍保留完整原文的字幕。具体条件和手工剪辑示例见[多轨时间线](TIMELINE.md)。

**从源素材另建粗剪序列。** 一对连续、同步、常速正放的音视频轨可按下例调用 `pr_speech_cut`。传入唯一的序列名，省略 `file` 和 `savedRevision`。

```json
{"revision":"<当前修订>","name":"口播-粗剪","language":"zh"}
```

查看 `analysis.keep` 与 `preview.parts`。提交这份 `speechCut` 计划会在当前工程中创建源子剪辑和新序列，调色、动画、字幕和混音留在原序列。两条路径都应对照原声复核口误与重复，再用 `pr_apply` 提交选定的计划。定剪后重新转写。判据和手工修订方法见[工作室操作](STUDIO.md)。

## 拼接两段素材

1. 调用 `pr_media({})` 浏览目录，用 `{"file":"testsrc.mp4"}` 检查时长。使用 `pr_preview` 时，传 `{"file":"testsrc.mp4","at":1}` 看原始画面。
2. 通过 `pr_plan` 规划导入，确认后提交。读取新素材的 `id`。

```json
{"revision":"<当前修订>","operations":[{"op":"import","files":["testsrc.mp4"]}]}
```

3. 从同一素材选取两段。源时间以素材开头为零点。每段都要在实际可用时长内。

```json
{
  "revision":"<当前修订>",
  "operations":[
    {"op":"subclip","itemId":"<素材 ID>","name":"开场","start":0.4,"end":1.6},
    {"op":"subclip","itemId":"<素材 ID>","name":"结尾","start":2,"end":3.6}
  ]
}
```

4. 提交后读取两个子剪辑的 ID。以目标顺序创建序列并提交。

```json
{"revision":"<当前修订>","operations":[{"op":"sequence","name":"粗剪","itemIds":["<开场 ID>","<结尾 ID>"]}]}
```

5. 检查新序列的时长和轨道，再设置标记、移动播放头并保存。

```json
{
  "revision":"<当前修订>",
  "operations":[
    {"op":"marker","at":1.2,"name":"切点"},
    {"op":"seek","at":1.2},
    {"op":"save"}
  ]
}
```

6. 将 `pr_apply` 返回的 `jobId` 交给 `pr_verify`，并用 `pr_preview` 的 `revision` 和 `at` 核对时间线画面。导出前用 `pr_export` 生成计划。

```json
{"revision":"<当前修订>","file":"粗剪-v1.mp4","format":"mp4","range":"entire"}
```

`range` 可以选 `inOut`，先在序列里设置有效的入出点。输出整个序列的 XML 时使用 `format: "xml"` 和新的 .xml 文件名。提交后用 `pr_media` 读取 MP4 的时长和音视频流。

## 编辑操作

用 `pr_help({"topic":"trimEnd"})` 查询参数，换成其他操作名即可查看相应定义。一批最多 32 步。引用新生成的 ID 需要先提交并回读。

| 操作 | 说明 |
| --- | --- |
| `timelineEdit` | [原生多轨剪辑](TIMELINE.md)。单独规划。用原序列帧号切分、波纹删除或整段移动、复制、覆盖。提交后打开同目录的新工程 |
| `speechCut` | 单独规划。按序列秒数给出 `keep` 区间，从一对连续的音视频轨创建源素材粗剪序列 |
| `assembly` | [帧级编排](ASSEMBLY.md)，从一对同期音视频创建新源素材序列。切割、移动、复制、修剪和波纹删除均按每步开始时的帧数计算 |
| `audioLevel`、`normalizeAudio`、`autoDuck` | [片段音量、响度统一和对白压低](FINISHING.md)。每项单独提交 |
| `lumetri`、`matchColor`、`applyLut` | [基本校正、参考镜头匹配和 LUT 叠层](COLOR.md)。每项单独提交 |
| `play`、`pause`、`step`、`select` | 控制播放、步进和音视频片段选择。每项单独提交 |
| `newProject`、`copy`、`save` | 无工程时尝试新建、另存副本、保存。新建和另存须单独规划。保存须放在批次末尾，会一同保存手工更改 |
| `bin`、`import` | 创建素材箱或导入文件，可用已有 `binId` 指向目标箱 |
| `subclip`、`sequence` | 从源时间段生成子剪辑，或按素材 ID 列表创建序列。建序列单独规划 |
| `openSequence`、`insert` | 激活序列或在指定视频与音频轨道插入素材。各自单独规划，插入会影响后续片段 |
| `marker`、`range`、`seek` | 添加序列标记、设入出点、移动播放头 |
| `mute` | 对指定类型的轨道设置静音或关闭视频输出 |
| `renameClip`、`enableClip` | 修改单个轨道项的名称或启用状态 |
| `trimEnd`、`removeClip` | 将单个常速正放片段缩短到绝对时间点，或移除单个片段并留空。移除须单独规划 |
| `addEffect`、`setParam`、`keyframes` | 添加视频效果、修改参数和增改删关键帧。关键帧使用相对片段开头的秒数 |
| `transition`、`captions` | 添加原生视频或音频转场，从新建或已有 SRT 创建原生字幕轨。各自单独规划 |
| `editSaved`、`karaoke` | [已有字幕与贝塞尔控制、逐字高亮](STUDIO.md)。各自单独规划，提交前检查新工程路径 |

详见 [Pr 24.5 的效果和字幕操作示例](EDITING.md)。这些操作需要 `panel` 后端。

## 失败处理

- `OFFLINE` 或 `BUSY` 时检查面板、暂停状态及 Pr 对话框。
- `SCOPE` 时核对工程版本和路径。工作区外的工程先创建工作副本。`timelineEdit` 的输出必须与当前工程同目录。
- `NO_SEQUENCE` 时核对当前工程的序列列表。多个工程同时打开时，Pr 可能仍在显示另一工程的时间线。
- `UNSAVED` 时核对并保存需要带入副本的改动。`STALE`、`EXPIRED` 时重新检查目标并规划。移动播放头也会改变修订。
- `LOCKED`、`SYNC_LOCK`、`LINK` 时检查受影响的锁轨、同步锁和链接成员。需要保留多轨内容时，不要自动降级到源素材粗剪。
- `PREMIERE`、`OUTPUT` 或 `UNCONFIRMED` 时，先将原计划 ID 作为 `jobId` 传给 `pr_job`。检查工程、文件和部分完成的步骤，避免整批重放。工程副本可由 Pr 的打开工程功能恢复。
