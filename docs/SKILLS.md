# 工作区 Skill 和四级路由

## 安装与检查

本仓库的源码在 [skills](../skills/)，入口是简短英文 `SKILL.md`，同目录的 `SKILL.zh-CN.md` 供中文阅读。只有英文入口参与自动发现。工作台的参数、恢复及限制说明在 [references](../skills/pr-workbench/references/) 中，按当前任务读取。

```powershell
npm.cmd run check:skill -- --metadata
npm.cmd run setup:skills
npm.cmd run check:skill
npm.cmd run check:router
npm.cmd run check:skill -- --live
```

1. 元数据检查覆盖双语文件、相对链接、入口词数上限、工具名、操作名和参数名。可独立于 Pr 和安装状态运行。字段检查覆盖词汇，实际调用仍须通过对应工具的 JSON Schema。
2. 安装器复制整个 Skill 至本仓库的 `.agents/skills`，在安装清单记录由它管理的文件摘要。更新前检查同名第三方目录、符号链接和手工改动。重复执行没有变化时写入数为零。编辑源码后重新运行安装。目录外的工作区和用户全局设置不受影响。
3. 默认检查会比对安装字节，启动本机 Codex App Server，对当前工作区强制刷新 `skills/list`。逐项核验启用状态、目录及描述。路由回归不启动 Pr。
4. `--live` 还会建立临时只读线程，核对实际项目的 `pr_atelier` 工具清单，调用 `pr_capabilities`、`pr_route` 和 `pr_inspect` 比较修订。此步骤需要项目已接入 MCP、Pr 面板在线，不请求模型推理或提交修改。开启新会话可让已运行的客户端载入新技能与新工具。

## 如何使用

可直接说“用 $pr-workbench 检查当前序列给我一份口播剪辑计划，保留原调色和字幕，先不要提交”。先判断保留要求能否满足。若只需要检查帧级编排或现有字幕，可分别使用 `$pr-timeline` 或 `$pr-captions`。

| 层级 | 选择依据 | 内容 |
| --- | --- | --- |
| L0 | 当前任务和技法需要的入口 | `pr-workbench`、`pr-project`、`pr-media`、`pr-timeline`、`pr-effects`、`pr-motion`、`pr-transitions`、`pr-captions`、`pr-audio`、`pr-speech`、`pr-export`、`pr-verify`、`pr-recovery` |
| L1 | `technique` 与任务范围一致 | 快照恢复、原生多轨编辑、语音波纹删除、源素材语音粗剪、逐字高亮、转写建轨、帧级编排、位置曲线、切点转场、时间线抽帧、按区间压低、基本调色、自动混音、镜头匹配、LUT 叠层、成片检测 |
| L2 | `style`、`version` 与任务匹配 | `talking-head` v1 组合语音剪辑和高亮。教学风格 `captioned-lesson` v1 只转写建轨，保留讲解节奏 |
| L3 | 风格版本、Pr 与面板版本、帧率和约定的画幅全部匹配 | 口播 `gold-captions` v1 使用金色逐字累积、描边、圆角底框和阴影。课程 `mandarin-lesson` v1 使用中文简体转写 |

L0 是可独立发现的 Skill。L1–L3 在 [本地目录](../core/skill-catalog.mjs) 中维护，由 [路由器](../core/skill-router.mjs) 按需返回步骤、风格指令和参数，不额外安装到 Codex 的全局候选列表。标识符由调用方根据用户意图选择，路由器本身不解析自然语言。查询目录用 `pr_route({})`。

### 口播剪辑如何选择

若要沿用既有调色、原生链接、字幕和多轨混音，可将以下参数传给 `pr_route`。它只检查条件、返回建议，不提交修改。仅传 `task` 会取得基础技能，明确选择技法或风格才会检查对应的剪辑流程。

```json
{"task":"talking-head","style":"talking-head","version":1,"preset":"gold-captions","preserveTimeline":true}
```

检查 `matched`、`selected`、`requires`、`runtime`、`gaps` 和 `preflight`。两种语音剪辑都需要工作区内的活动工程、写入和预览权限、本地语音模型、WAV 预设，以及不超过 600 秒的完整序列。金色预设另需 Pr 24.5、面板 0.3.0 或 0.4.0、1280×720、25 fps。仅需语音剪辑时，可直接选择下表中的技法。

| 目的 | `pr_route` 参数 | 核对与提交方式 |
| --- | --- | --- |
| 保留多轨工程 | `{"task":"speech","technique":"speech-ripple"}` | 保存后调用 `pr_timeline({})`，用同一快照的两项修订和同目录新工程 `file` 调用 `pr_speech_cut`，省略 `name`。返回 `timelineEdit` 计划 |
| 从源素材单独粗剪 | `{"task":"speech","technique":"speech-cleanup"}` | 一对连续、同步、常速正放的音视频轨。向 `pr_speech_cut` 传 `revision` 和唯一的 `name`，返回 `speechCut` 计划。新序列使用源子剪辑，原效果、字幕与混音留在原序列 |

`preserveTimeline: true` 将 `speech-cleanup` 路由到 `speech-ripple`。上面的完整口播风格仍包含逐字高亮。显式指定 `technique` 时只选择该项技法。多轨剪辑实验功能要求 Pr 24.5 与面板 0.3.0 或 0.4.0。遇到转场或变速时，`gaps` 会出现 `timeline-transitions` 或 `timeline-speed`。条件不满足时只返回 L0 帮助。即使匹配成功，也要核查磁盘修订、锁轨、同步锁及链接关系。路由不会替用户保存工程或自动改用源素材粗剪。

按[工作室操作](STUDIO.md)核对识别结果和所有受影响的轨道，再提交已核准的计划。重读新工程或新序列，检查截短字幕的完整原文是否仍与语音一致。剪辑后的高亮需要新的词时间。已有对应定稿时，可以只选高亮。

```json
{"task":"talking-head","style":"talking-head","version":1,"preset":"gold-captions","technique":"word-highlight"}
```

此时仅核对当前技法的依赖，不再要求 ASR 或无叠层。把 L3 的 `defaults.karaoke` 合入单独的 `karaoke` 操作，补入新文件、当前定时稿和可选词时间。以用户给定的颜色等明确选择覆盖默认值。字幕样式涉及私有工程格式，先保存备份，再验证新工程、目标字幕轨和导出画面。详见 [工作室操作](STUDIO.md)。

### 其他常用选择

定位、加标记或调参数可以直接用 `pr_run`，无需先路由。需要恢复时，`pr_route({"task":"recovery","technique":"checkpoint-recovery"})` 返回[快照恢复步骤](WORKFLOW.md#recovery)。

| 需要 | 传给 `pr_route` 的内容 |
| --- | --- |
| 只看当前工程 | `{"task":"inspect"}` |
| 在新工程中保留原生轨道并按帧编辑 | `{"task":"timeline","technique":"native-timeline"}` |
| 从源素材按帧编排新序列 | `{"task":"timeline","technique":"frame-assembly"}` |
| 新建课程字幕 | `{"task":"lesson","style":"captioned-lesson","version":1,"preset":"mandarin-lesson"}` |
| 已知区间，按区间压低配乐 | `{"task":"audio","technique":"dialogue-ducking"}` |
| 响度统一与按对白轨自动压低音乐 | `{"task":"audio","technique":"auto-mix"}` |
| 参考镜头匹配 | `{"task":"effects","technique":"shot-match"}` |
| 用三维 LUT 生成上层画面 | `{"task":"effects","technique":"lut-overlay"}` |
| 调整 Lumetri | `{"task":"effects","technique":"basic-color"}` |
| 导出前取帧 | `{"task":"verify","technique":"timeline-preview"}` |
| 检查本地成片 | `{"task":"verify","technique":"delivery-check"}` |

`frame-assembly` 与 `preserveTimeline: true` 同用会返回 `source-only-conflicts-with-preservation`。需要保留轨道时，显式选择 [native-timeline](TIMELINE.md)，按原序列帧号规划。

`trial` 表示证据尚不足或出现反例。`reproduced` 表示已有记录的复现。`transferable` 还要求跨素材验证并记录适用边界。单次合成素材实测不能推断其他口音、节目和工程都适用。当前验证记录见 [实机验收](ACCEPTANCE.md)。
