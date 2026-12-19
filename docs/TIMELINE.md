# 保留原生效果与链接的多轨剪辑

`pr_timeline` 读取活动序列已保存的轨道、剪辑帧位与链接组。`timelineEdit` 在保留原生轨道、支持的片段效果和音视频链接的前提下切分、波纹删除或重排时间线。**这项实验功能仅支持 Premiere Pro 24.5。提交时会在原工程同目录创建并打开一个新的 .prproj，原工程不会被覆盖。** 新工程只包含磁盘上的已保存状态，未保存的调色、音频或字幕修改可能不会出现在副本里。

若只需要从一对连续的音视频源素材创建粗剪序列，可用 [assembly](ASSEMBLY.md)。它按每一步开始时的排列计帧，原序列的效果和字幕留在原处。

## 读取和检查

1. 用 `pr_capabilities({})` 确认面板已连接。规划和提交需要 `--write`。用 `pr_inspect({"section":"timeline"})` 确认活动序列属于目标工程。若工程在工作区外，先用 `pr_checkpoint` 和 `pr_apply` 创建工作副本。
2. 备份工程，保存需要带入副本的改动，再调用 `pr_timeline({})`。保留同一次返回的 `revision` 和 `savedRevision`。前者标识当前宿主状态，后者标识已保存的工程文件。读到 `savedOnly: true` 时，仍需注意尚未保存的手工修改。
3. 检查 `sequenceId`、`sourceFrames` 和 `ticksPerFrame`。`tracks` 中的 `kind` 为 `video`、`audio` 或 `caption`，同类轨道的 `index` 从 0 开始。每条轨道给出 `locked`、`syncLocked` 和 `clips`。音视频项用 `clipId` 标识，字幕项用 `index` 标识，起止帧为 `start` 和 `end`。`links` 中每个数组是一组原生链接的音视频片段 ID。

## 帧位和操作

用 `pr_plan` 单独规划一次 `timelineEdit`。`file` 是相对工作区的路径，父目录须与当前工程相同，文件名须空闲。所有位置均为**本次计划开始前原序列的整数视频帧号**，从 0 起算，忽略时间码显示偏移。半开区间 `[start, end)` 包含起点，排除终点。每帧秒数为 `ticksPerFrame / 254016000000`。

下面各例相互独立。假设原工程是工作区中的 `work/访谈.prproj`，序列为 25 fps、250 帧，V1 和 A1 有一对贯穿全程的链接片段。调用时替换尖括号及其中的说明。

### 切分或波纹删除

- `cuts` 最多 100 个不重复的切点。每个切点都须落在至少一个选中片段内部。默认切分全部音视频轨，字幕保持原有区间。仅单独切分时可以传 `tracks`，最多选择 64 条不同的音视频轨。链接成员须一起切分。
- `remove` 最多 100 个原序列区间，在所有轨道上删除并合拢空隙，字幕同步调整。相邻区间会合并，重叠区间会被拒绝。可和 `cuts` 同时使用，此时省略 `tracks`。切点不能位于删除范围内或其任一端点。

只在 V1 和 A1 的第 50 帧前切一刀，调用 `pr_plan`。

```json
{
  "revision": "<revision>",
  "operations": [{
    "op": "timelineEdit",
    "file": "work/访谈-切分.prproj",
    "savedRevision": "<savedRevision>",
    "cuts": [50],
    "tracks": [{"kind": "video", "index": 0}, {"kind": "audio", "index": 0}]
  }]
}
```

要切分原第 50、150 帧并去掉第 3 秒到第 4 秒之间的停顿，可向 `pr_plan` 传入以下参数。删除 `[75,100)` 共 25 帧，成片为 225 帧。两个指定切点落在成片的第 50、125 帧。

```json
{
  "revision": "<revision>",
  "operations": [{
    "op": "timelineEdit",
    "file": "work/访谈-去停顿.prproj",
    "savedRevision": "<savedRevision>",
    "cuts": [50, 150],
    "remove": [{"start": 75, "end": 100}]
  }]
}
```

### 整段移动、复制或覆盖

一次 `transfer` 作用于全部轨道，包括字幕。它与 `cuts`、`remove`、`tracks` 互斥。以下 `pr_plan` 示例把原来的第 1 至第 2 秒这段画面、声音和字幕移到原第 150 帧前。

```json
{
  "revision": "<revision>",
  "operations": [{
    "op": "timelineEdit",
    "file": "work/访谈-移动.prproj",
    "savedRevision": "<savedRevision>",
    "transfer": {"type": "move", "start": 25, "end": 50, "to": 150}
  }]
}
```

| `type` | 目标规则 | 同一组帧号的结果 |
| --- | --- | --- |
| `move` | 抽出选区，插到原 `to` 帧前。目标须在选区及两端之外。向右移动时服务会扣除抽走的帧数 | 选区落在 `[125,150)`，总长 250 帧 |
| `duplicate` | 复制选区并在原 `to` 帧前插入，推移后续内容。可插到序列末尾 | 副本落在 `[150,175)`，总长 275 帧 |
| `overwrite` | 从原序列复制选区，覆盖从 `to` 开始的等长目标。目标须完全位于序列内，起点须与源起点不同。重叠时从原内容取样 | 覆盖 `[150,175)`，总长 250 帧 |

**字幕需要人工复核。** 波纹删除会移除完全落在删除范围内的字幕，横跨删除区间的同一条字幕会缩短。重排时跨越源区间或目标边界的字幕可能被切成多条。每个保留或复制的片段沿用整条原文，系统不会按字删改。逐条核对是否有重复、错词或显示时间过短的情况。

### 语音去静音与口误剪辑

启用 `--write --preview`，备好离线识别依赖和 Pr WAV 预设。完整活动序列最长 600 秒。向 `pr_speech_cut` 传入两项修订和输出工程路径。这里的 `file` 是待创建的副本。此入口直接返回一份 `timelineEdit` 计划。

```json
{
  "revision": "<revision>",
  "savedRevision": "<savedRevision>",
  "file": "work/访谈-口播精剪.prproj",
  "language": "zh",
  "minSilence": 0.6,
  "padding": 0.12,
  "thresholdDb": -38,
  "fillers": ["嗯", "呃"],
  "repeats": true,
  "corrections": true
}
```

`name` 与 `file`、`savedRevision` 这一对参数互斥。选择 `name` 会走[源素材粗剪](STUDIO.md)流程。多轨模式分析完整序列混音，背景音乐可能掩盖停顿。核查 `analysis.cuts` 的秒数、原因和识别内容，特别留意有意重复的词句。服务先合并候选，再将开始帧向上取整、结束帧向下取整，只删除完全落在候选范围内的帧。实际区间见 `operations[0].remove`。需要调整时可用核准的帧区间重新调用 `pr_plan`。没有可用区间时会返回 `NO_CUTS`。

## 提交前后的核对

- 使用在线、常速正放的素材，各片段起止位置需对齐视频帧，链接成员须有相同的起止位置。当前不支持已有转场、嵌套素材、错位链接或无法安全复制的组件结构。受影响的轨道不能锁定。波纹删除和重排要求这些轨道开启同步锁，序列没有标记或显式入出点。变更总长时，目标序列不能已被其他序列嵌套。
- 核对 `preview.keep` 的原帧区间和输出起点 `at`、`totalFrames`、`tracks` 的前后数量及 `linksBefore`、`linksAfter`。结果最多 1000 个音视频片段，每条字幕轨最多 500 项。至少保留一个音视频片段，末尾不能留下空白。
- 在 10 分钟内用计划返回的 `planId` 与 `revision` 调用 `pr_apply`。打开新工程后，用 `pr_verify({"jobId":"<jobId>"})` 检查 `matches` 和 `savedMatch`，再用 `pr_timeline({})` 核对新帧位和链接。通过 `pr_effects`、`pr_caption_track` 和实际回放检查剪点、效果、字幕与音画同步。
- 遇到 `STALE` 或 `UNSAVED` 时先检查宿主和磁盘状态。多个同源副本可能沿用相同的序列 ID，切换工程后时间线也可能仍属于上个副本。先核对工程名，再用 `openSequence` 显式激活目标序列，重新读 `pr_timeline` 核对时长、链接和片段。确认所见工程与序列一致后再决定是否保存。若写入中断或重开失败，磁盘上可能已经有新副本。先用计划 ID 查询 `pr_job` 并核对当前工程和输出文件，避免重复提交。
