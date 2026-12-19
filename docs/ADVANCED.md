# 语音转写、已有字幕与贝塞尔手柄

## 先选择操作方式

| 需求 | 接口 | 结果 |
| --- | --- | --- |
| 从音频、视频或时间线取得文稿 | `pr_transcribe` | 返回可校对的 `cues`，不会自动添加字幕 |
| 用定时文本建立新轨 | `pr_plan` 的 `captions` | 导入 SRT，创建原生字幕轨 |
| 读取已有原生字幕 | `pr_caption_track` | 获取保存版本的字幕项、文字、样式、时间和修订 |
| 编辑已有字幕或时间曲线 | `pr_plan` 的 `editSaved` | 新工程中保留原轨、原项，打开编辑结果 |
| 关键帧检查 | `pr_curve` 和 `pr_effects` | 分别读取保存的时间手柄和实时动画样本 |

**先保存重要工作并备份。** `editSaved` 是针对 Windows Pr 24.5 的实验功能。它使用非公开的保存格式，无法热改当前打开的文件。只在工作目录中创建同目录、不同文件名的工程版本，保留原文件和已有 SRT。没有保存的内容不会进入新版本。测试早期有一次实验格式导致 Pr 意外退出。当前实现检查已知布局，仍应避免同时打开无关工程。字幕素材和音视频继续使用原有媒体引用。

## 1. 本机转写

若 `pr_capabilities.speech.installed` 为假，安装 Python 3.11 和 FFmpeg 后在根目录执行 `npm.cmd run setup:speech`。安装脚本固定 [faster-whisper](https://github.com/SYSTRAN/faster-whisper) 和 OpenCC 版本，下载 [small 模型](https://modelscope.cn/models/pengzhendong/faster-whisper-small) 并核对四个文件的 SHA-256。识别在本机 CPU 上执行。麦克风和 Adobe 云端转写服务均不参与。

下面任选一种调用。素材从首个音频流取音，活动序列取 Pr 的整段混音，包含剪辑和混音处理。序列转写需开启 `--write --preview` 并有本机 Waveform Audio 48kHz 16-bit 预设。

```json
{"file":"采访.mp4","language":"auto","start":0,"end":45}
```

```json
{"revision":"<pr_inspect 返回的修订>","language":"zh","script":"simplified"}
```

- 每次识别最多 600 秒。可用 `start`、`end` 分段。默认覆盖整个输入。活动序列混音上限一小时，即使只识别部分范围，Pr 也会先混出整个序列。编码期间界面可能短暂忙碌。
- 默认自动检测语言，中文默认转换为简体。`script: "original"` 保留识别结果原字形。素材结果以素材起点计时，序列结果以序列起点计时并按帧对齐。截取识别窗口后无需再次加上窗口起点。
- 返回的 `cues` 可校对后直接交给 `captions`，仅传入 `start`、`end`、`text`。静音可能返回空列表。人名、混响、背景音乐和多人对话需要人工复核。字幕时间与划分也要检查。
- 识别在本机进行，MCP 客户端可以看到返回的文字。不要将不允许传给客户端或模型的内容作为输入。

## 2. 读取保存状态

1. 用 `pr_inspect` 核对目标工程与活动序列。在工作目录外先走 `pr_checkpoint` 和 `pr_apply`。工作副本里若有需要带入的更改，请先保存。普通 `save` 也会保存现有的手工修改。
2. 调用 `pr_caption_track({"track":0})` 检查原有 C1 字幕。先核对 `uid`、`cues[].index`、`text` 和起止时间。`unsupported: true` 的条目不可编辑。
3. 如需修改动画，用 `pr_effects` 找到目标组件和参数，然后用下面的参数调用 `pr_curve`。片段需要已有两枚以上关键帧并已保存。用 `keyframes` 创建关键帧的例子见[基础剪辑](EDITING.md)。

```json
{"clipId":"<时间线片段 ID>","component":1,"param":1}
```

## 3. 通过一次计划编辑

将以下对象交给 `pr_plan`，再将返回的 `planId` 和同一份 `revision` 交给 `pr_apply`。只改字幕时去掉 `curves`，只改曲线时去掉 `captions`。新文件名相对于工作目录，必须与源工程同目录。一次计划只放一个 `editSaved`。

```json
{
  "revision": "<活动工程结构修订>",
  "operations": [{
    "op": "editSaved",
    "file": "采访-v2.prproj",
    "savedRevision": "<pr_caption_track 或 pr_curve 的磁盘修订>",
    "captions": [{
      "track": 0,
      "index": 0,
      "text": "大家好，欢迎来到视频剪辑工作室",
      "end": 4.2,
      "style": { "font": "MicrosoftYaHei-Bold", "fontSize": 58, "fill": "#FFCA4A" }
    }],
    "curves": [{
      "clipId": "<时间线片段 ID>",
      "component": 1,
      "param": 1,
      "effectRevision": "<pr_curve 的效果修订>",
      "from": 0,
      "to": 10,
      "controls": [0.32, 0.12, 0.64, 0.94]
    }]
  }]
}
```

字幕轨、字幕序号与效果索引从 0 起。单个字幕可以只改文字、时间或一种样式。时间取序列秒数并对齐到最近帧。不能重叠、换序或越过序列终点。字体使用本机可用的 PostScript 名称，缺失时 Pr 可能替换。字号范围 5–400，填充色为六位 RGB。同一字体下可读写分段颜色、描边、背景与阴影。多文本块、复杂混合样式、共享定义、锁定轨和未知布局可能被拒绝。每条轨最多读取 500 项，每次最多改 100 项。不会同步更改原 SRT。旧字符串可能留在工程内部，不能用来做敏感信息擦除。

曲线时间为相对片段起点的秒数。`from` 和 `to` 指向同一连续标量参数的相邻键。控制点按 `[x1,y1,x2,y2]` 归一化，起点为 (0,0)，终点为 (1,1)。横坐标满足 `0.001 ≤ x1 ≤ x2 ≤ 0.999`，纵坐标范围为 -4 至 4。以两端值差除以时长得到斜率 m，出射速度为 `m*y1/x1`，入射速度为 `m*(1-y2)/(1-x2)`，对应影响范围分别为 `x1` 和 `1-x2`。例如 `[0.42,0,0.58,1]` 使两端速度为零。只改现有两键的时间插值和对应手柄，无逐帧插键。共享端点的插值方式可能影响邻段，需一起检查。

支持正常正放、可唯一定位的视频效果连续数值参数。要求两端数值不同、无自动手柄标记、原键为线性或手动贝塞尔。一次最多指定 32 段。运动位置的二维路径使用 [paths](STUDIO.md)。尚未覆盖隐式不透明度、同名重复效果、音频和变速。工程压缩上限 32 MiB，解压上限 128 MiB。

## 4. 复核结果

- `pr_verify` 传本次 `jobId` 核对结构和新文件摘要。文件若经 Pr 再次保存，会产生不同摘要，应重新查询。
- 核对 `pr_inspect` 的工程名和序列。用 `pr_caption_track` 比对轨道与对象标识，用 `pr_preview` 查看修改后的画面。用 `pr_curve` 检查手柄，用 `pr_effects` 在区间内多点取样。导出预设决定成片是否带字幕。
- 如果 Pr 未成功打开结果，先检查活动工程和新文件，不要反复提交。保留原件，仅从已核实的工程继续操作。实机测试步骤见[验收记录](ACCEPTANCE.md)。
