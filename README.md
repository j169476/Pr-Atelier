# Pr Atelier

**简体中文** · [English](README.en.md)

**把 Codex 接到 Adobe Premiere Pro，让大模型直接上手剪辑。** 你在对话里说想怎么改，Codex 通过 MCP 读取当前时间线、操作本机 Pr，再把结果和预览帧带回对话。你随时可以在 Pr 里接着剪。

> 选中 V1 的第二个镜头，把曝光设为 +0.3，饱和度调到 95。给我看同一帧调整前后的对比，先别保存。

`Codex → 本地 MCP 服务 → Pr Atelier 面板 → Premiere Pro`

**v0.8.5** · Windows · Premiere Pro 2024（24.5）· [验证范围与限制](docs/ACCEPTANCE.md#v085)

**0.8.5 增加导出音频比对。** 从 0.8.4 升级时，更新 MCP 源码并重连服务即可，继续使用 CEP 0.5.1。已安装项目技能的工作区可运行 `npm.cmd run setup:skills` 更新指引。

同路径换源后，即使片段时长正确，也可能有局部错音。给 `pr_quality` 传独立的参考混音和剪点，逐声道核对整段、首尾及剪点两侧。无需打开 Premiere。[参数、回执与试听方法](docs/FINISHING.md#audio-reference)

当 Premiere 缩短带斜杠的序列名时，检查回执中的 `sequenceId` 和 `actualName`。可以直接改名，无需重建。新增[按帧批量标记、1:1 局部预览和黑场取样](docs/WORKFLOW.md#shot-review)。

## 连接 Codex 和 Pr

### 1. 安装面板

准备好 Codex、Premiere Pro 2024、Node.js 22+ 和 npm。在仓库根目录打开 PowerShell，运行以下命令。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run setup
```

首次安装会下载 Adobe 签名工具，并在本机签名和安装面板。重启 Pr，**打开工程和序列**，选择 **窗口 → 扩展 → Pr Atelier**。看到「已就绪 · 仅本机」后，保持面板打开。

### 2. 配置 Codex

在 Codex 中打开一个受信任的项目，把以下配置合并到项目的 `.codex/config.toml`。将 `args` 中的脚本路径换成本机路径，`PR_HOME` 填写包含 `Adobe Premiere Pro.exe` 的目录。

```toml
[mcp_servers.pr_atelier]
command = "node"
args = ["D:/Tools/Pr-Atelier/apps/mcp/main.mjs", "--backend", "panel", "--write", "--preview"]
env = { PR_HOME = "C:/Program Files/Adobe/Adobe Premiere Pro 2024" }
env_vars = ["CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432"]
tool_timeout_sec = 630
```

从旧版升级时，保留原来的安装路径并合并上面的 `env_vars`。本机实测中，缺少这三个公共组件目录变量时，Pr 已打开工程，CEP 面板却仍然离线。保存后，在该项目中打开新的 Codex 会话。Codex 会自动启动 MCP 服务。其他支持 stdio 的 MCP 客户端可使用 [JSON 配置](examples/mcp.json)。

### 3. 试一次剪辑

先让 Codex 确认它连到了哪个工程。

> 用 pr_atelier 告诉我当前工程名、活动序列名、帧率和时长。不要修改工程。

确认无误后，在 Pr 时间线上选中一个视频片段，再发一句。

> 在这个镜头的开头加一个叫「转场候选」的标记，把播放头停在那里。

回到 Pr 就能在时间线上看到标记。上面的配置已开启 `--write`，允许直接修改当前工程。只想查看时移除该参数。保留 `--backend panel` 才会连接真实的 Pr。

## 还可以让 Codex 做什么

| 任务 | 试着这样说 |
| --- | --- |
| [时间线](docs/WORKFLOW.md#controls) | 暂停，往回走 3 帧，给我看这一帧。 |
| [关键帧与转场](docs/EDITING.md) | 给这两个镜头之间加 10 帧交叉溶解。 |
| [语音剪辑](docs/STUDIO.md) | 找出口播中的长停顿和重复句，先列出建议剪掉的时间段。 |
| [字幕与逐字高亮](docs/STUDIO.md) | 把这段中文对白转成字幕，读到哪个字就把它标成黄色。 |
| [混音](docs/FINISHING.md) | A1 是对白。说话时把选中的配乐压低 12 dB，停顿时恢复。 |
| [调色](docs/COLOR.md) | 参考第一个镜头，调整第二个镜头的曝光和颜色。 |
| [导出](docs/WORKFLOW.md) | 导出 H.264 MP4，检查黑帧、静音和整体响度。 |

## 按需启用

- **预览与媒体分析**　将 `ffmpeg` 和 `ffprobe` 加入 `PATH`，重新启动 Codex。画面对比、自动混音、镜头匹配和 LUT 渲染都需要它们。
- **本地转写**　准备 Python 3.11 和 FFmpeg，运行 `npm.cmd run setup:speech` 下载模型。转写活动序列需保留 `--write` 和 `--preview`。
- **Codex Skill**　运行 `npm.cmd run setup:skills`，在本仓库打开新会话即可使用 13 个[基础 Skill 和分级工作流](docs/SKILLS.md)。

## 使用须知

- **保留当前工程**　已有空白模板时可用 `pr_new_project({"file":"edit/next.prproj","template":"blank.prproj"})` 离线准备新文件。`prepared:true`、`opened:false` 表示已核验磁盘副本，桌面工程保持原样。副本沿用模板 ID，稍后打开请核对路径。
- **原生新建与退出**　`pr_new_project({"file":"edit/新工程.prproj","launch":true})` 在已有目录创建空工程，不需要模板。仅打开该工程时，向 `pr_save_project` 传入相对路径 `file` 和当前 `revision`，会一并保存手动修改。要退出，向 `pr_quit` 传相同路径、保存后返回的修订及一次性 `saveId`。需要同一会话，回执有效期十分钟。只请求正常退出，保留原生提示。[完整步骤](docs/WORKFLOW.md#native-project)
- **打开工程**　启用 `--write` 后，用 `pr_open_project({"file":"edit/片头.prproj","launch":true})` 请求打开已有工作区工程。省略 `launch` 只核对路径。若检测到其他工程正在编辑，会停下并保留当前工程。首次使用仍需按安装步骤启用面板。冷启动最多等待 120 秒。可用 `pr_job` 跟踪阶段和耗时。超时后先核对工程与面板，避免重复启动。
- **按帧验收**　用 `pr_preview({"frame":752})` 取从 0 开始计数的序列帧。用 `pr_inspect({"section":"captions"})` 查看 Pr 24.5 已保存字幕轨的条数与起止时间。[批次限制、启动诊断和导出回执](docs/WORKFLOW.md#project-open)
- **工程与文件**　直接编辑会改变当前时间线，保存工程需单独下达指令。文件操作默认使用仓库下的 `runtime/work/`。也可在 `args` 中追加 `"--root", "D:/Video/MyProject"`，指向已有的工作目录。
- **编辑副本**　[多轨精剪](docs/TIMELINE.md)、已有字幕编辑、逐字高亮和贝塞尔手柄依赖 Pr 24.5 的非公开工程格式，会生成工程副本。使用前请先保存进度并备份。应用三维 LUT 会生成上层无声视频，保留原片和音轨。
- **数据去向**　面板通信和语音识别在本机完成。工程信息、转写文本和请求的预览帧会返回 Codex，可能发送给所用模型。

连接异常时，确认面板处于就绪状态，在仓库根目录运行 `npm.cmd run doctor`。若 Pr 安装在自定义目录，可将路径单独写入本机的 `runtime/pr-home.txt`。环境变量 `PR_HOME` 优先。

[操作指南](docs/WORKFLOW.md) · [架构](docs/ARCHITECTURE.md) · [实测记录](docs/ACCEPTANCE.md)

## 许可证

Pr Atelier 的自有代码采用 [MIT 许可证](LICENSE)。第三方依赖、工具和模型沿用各自的许可证。
