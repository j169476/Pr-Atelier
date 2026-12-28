---
name: pr-audio
description: Normalize Premiere Pro clip loudness, duck music under dialogue, adjust stereo levels or mute tracks with Pr Atelier MCP.
---

# Clip volume

On Premiere 24.5 with panel 0.4.0, select one audio clip or pass `clipId`. Run one operation at a time. `pr_run` resolves the native stereo Volume component and revisions. Start with a nonzero static level. Preserve existing animation.

- `normalizeAudio` sets static gain toward −16 LUFS, subject to a −1 dBTP ceiling and +15 dB native limit. Use `pr_run({"operations":[{"op":"normalizeAudio"}]})`.
- `autoDuck` targets the music clip. Use a separate unmuted dialogue track. `pr_run({"operations":[{"op":"autoDuck","dialogueTrack":0}]})` lowers music 12 dB under detected activity on A1.
- `audioLevel` takes relative `deltaDb`, an `envelope` starting at clip second zero or `duck` with reviewed spans in sequence seconds.

Automatic analysis uses the first source audio stream at normal forward speed. Noise may trigger ducking. Check `pr_effects`, audition joins and meter the render with `pr_quality`.

For an unchanged mix, compare against an independent master with `pr_quality({"file":"export.mp4","audioReference":{"file":"mix.wav","cuts":[2.5,5]}})`. Check the fixed delay and inspect both channels. Intentional gain, ducking or retiming can trigger differences.

For whole-track `mute`, specify `kind`, zero-based `track` and `muted`. For fades, resolve an `audioTransition` through `pr_catalog` and apply `transition` separately.
