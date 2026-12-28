# Pr Atelier

[简体中文](README.md) · **English**

**Connect Codex to Adobe Premiere Pro and let the model edit your timeline.** Describe the change in chat. Codex reads the active sequence through MCP, makes the edit in your local copy of Premiere, and brings the result and preview frames back to the conversation. You can keep editing in Premiere at any point.

> Select the second clip on V1. Set exposure to +0.3 and saturation to 95. Show me the same frame before and after the edit. Leave the project unsaved.

`Codex → Local MCP server → Pr Atelier panel → Premiere Pro`

**v0.8.5** · Windows · Premiere Pro 2024 (24.5) · [Test results and limitations](docs/ACCEPTANCE.md#v085)

**0.8.5 adds decoded audio comparison.** From 0.8.4, update the source and reconnect MCP. Keep CEP 0.5.1. For workspaces with installed skills, run `npm.cmd run setup:skills` to refresh the guidance.

After replacing media at the same path, verify the export against an independent reference mix with the same edit and time origin. This read-only check works with Premiere offline. For example, call `pr_quality` with the following workspace files.

```json
{"file":"export.mp4","audioReference":{"file":"mix.wav","cuts":[2.5,5],"toleranceMs":50,"windowSeconds":0.5}}
```

Inspect `audioComparison.matches` for differences (`false`) or insufficient evidence (`null`). A successful tool call only confirms analysis. Review `coverage`, the head, tail and cut-side `windows`, then listen to the flagged `intervals`. Add `delayMs / 1000` to absolute reference seconds to locate the corresponding export. Use zero tolerance to disable alignment. Quiet windows cannot establish content identity.

The first audio streams must both be mono or both stereo. The scan checks each channel at 24 kHz in 100 ms blocks for dropouts, unexpected sound, correlation below 0.90 or an RMS level difference over 3 dB. Levels at or below −60 dBFS count as quiet. Supply up to 100 increasing cuts strictly inside the selected range of up to 600 seconds. Narrow the range if `audioComparison.truncated` is true. Changes in mix, speed or codec can affect results. The comparison leaves Premiere caches and media links untouched.

If Premiere shortens a title containing slashes, inspect `sequenceId` and `actualName` and rename the sequence in place. Use `markers` to batch frame markers, `pr_preview` with a pixel crop to check fine edges, and `pr_quality` with evidence to review near-black shots. [Workflow and examples](docs/WORKFLOW.md#shot-review).

## Connect Codex to Premiere

### 1. Install the panel

You'll need Codex, Premiere Pro 2024, Node.js 22 or later, and npm. Open PowerShell in the repository root and run these commands.

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run setup
```

The installer downloads Adobe's signing tool on first use, then signs and installs the panel locally. Restart Premiere, **open a project and a sequence**, and choose **Window → Extensions → Pr Atelier**. Keep the panel open once it shows “已就绪 · 仅本机” (ready, local only).

### 2. Configure Codex

When upgrading, keep your paths and merge the `env_vars` line below. In our Windows test, Premiere opened the project but CEP stayed offline when these three common folder variables were missing.

Merge the following entry into `.codex/config.toml` in the trusted project you open in Codex. Replace the script path in `args` with its location on your computer. Set `PR_HOME` to the folder containing `Adobe Premiere Pro.exe`.

```toml
[mcp_servers.pr_atelier]
command = "node"
args = ["D:/Tools/Pr-Atelier/apps/mcp/main.mjs", "--backend", "panel", "--write", "--preview"]
env = { PR_HOME = "C:/Program Files/Adobe/Adobe Premiere Pro 2024" }
env_vars = ["CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432"]
tool_timeout_sec = 630
```

Save the file and open a new Codex session in that project. Codex starts the MCP server automatically. Other MCP clients that support stdio can use the [JSON configuration](examples/mcp.json).

### 3. Make your first edit

First, check which project Codex can see.

> Use pr_atelier to tell me the current project name, active sequence, frame rate, and duration. Leave the project unchanged.

Once the names match, select a video clip in Premiere and ask Codex to make a small edit.

> Add a sequence marker named “Possible transition” at the start of the selected clip. Park the playhead there.

You'll see the marker on the timeline in Premiere. The configuration above includes `--write`, which allows direct edits to the open project. Remove it for read-only access. Keep `--backend panel` to connect to Premiere.

## What else can Codex do?

| Task | Try asking |
| --- | --- |
| [Timeline](docs/WORKFLOW.md#controls) | Pause, step back three frames, and show me that frame. |
| [Keyframes and transitions](docs/EDITING.md) | Add a 10-frame cross dissolve between these two shots. |
| [Speech editing](docs/STUDIO.md) | Find long pauses and repeated lines in this take. List the proposed cuts for review. |
| [Captions and highlighting](docs/STUDIO.md) | Transcribe this Mandarin dialogue, create captions, and highlight each character in yellow as it's spoken. |
| [Audio](docs/FINISHING.md) | The dialogue is on A1. Lower the selected music clip by 12 dB during speech and bring it back up in the gaps. |
| [Color](docs/COLOR.md) | Use the first shot as a reference to match the exposure and color of the second. |
| [Export](docs/WORKFLOW.md) | Export an H.264 MP4 and check for black frames, silence, and overall loudness. |

## Optional features

- **Previews and media analysis** need `ffmpeg` and `ffprobe` on your `PATH`. Restart Codex after adding them. These tools also power automatic mixing, shot matching, and LUT rendering.
- **Local transcription** requires Python 3.11 and FFmpeg. Run `npm.cmd run setup:speech` to download the model. Keep both `--write` and `--preview` enabled for sequence transcription.
- **Codex Skills** are available through `npm.cmd run setup:skills`. Open a new session in this repository to use the 13 [core Skills and workflows](docs/SKILLS.md).

## Working with your project

- **Keep the current project open.** With a saved empty template, use `pr_new_project({"file":"edit/next.prproj","template":"blank.prproj"})`. This prepares a verified file offline. `prepared:true` and `opened:false` leave the desktop unchanged. The copy shares project IDs with its template. Verify by path later.
- **Create, save and quit.** Use `pr_new_project({"file":"edit/new.prproj","launch":true})` in an existing directory. No template is required. With that project alone open, call `pr_save_project` with its relative `file` and current `revision`. This includes pending manual edits. To quit, pass the same path, the returned revision and the one-use `saveId` to `pr_quit` in the same session within ten minutes. The tool keeps Premiere’s native prompts and verifies process exit.
- **Open a project** with `pr_open_project({"file":"edit/intro.prproj","launch":true})` and `--write`. Omit `launch` to check the active path only. If a different project is detected, it stays active. Enable the panel first during installation. Cold starts allow up to 120 seconds for panel readiness. Check `pr_job` for the current stage and elapsed time. After a timeout, inspect Premiere before retrying.
- **Check individual frames** with `pr_preview({"frame":752})`. Sequence frames start at zero. For media files, use seconds. Request `pr_inspect({"section":"captions"})` for counts and time ranges from the saved Premiere 24.5 sequence.
- **Check limits and exports** with `pr_capabilities.limits` and the returned `phase`. A `planned` export still needs `pr_apply`. A successful commit returns `done` and the output files.
- **Direct edits** change the active timeline. Ask Codex to save the project when you're ready. File operations use `runtime/work/` under the repository by default. To use an existing folder, append `"--root", "D:/Video/MyProject"` to `args`.
- **Save and back up your work** before [multitrack edits](docs/TIMELINE.md), changes to existing captions, word highlighting, or Bézier handle adjustments. These features use Premiere 24.5's undocumented project format and create project copies. Applying a 3D LUT adds a silent video layer above the original clip and preserves the original audio.
- **Panel communication and speech recognition** run locally. Codex receives project information, transcripts, and requested preview frames and may send them to the model you use.

If the connection fails, check that the panel is ready and run `npm.cmd run doctor` from the repository root. For a custom Premiere installation, you can store its path in the local file `runtime/pr-home.txt`. The `PR_HOME` environment variable takes precedence.

Further reading in Chinese · [Workflow guide](docs/WORKFLOW.md) · [Architecture](docs/ARCHITECTURE.md) · [Test results](docs/ACCEPTANCE.md)

## License

Pr Atelier's original code is licensed under the [MIT License](LICENSE). Third-party dependencies, tools, and models retain their respective licenses.
