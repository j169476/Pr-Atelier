# Check access and compatibility

- Live control requires the Pr Atelier panel and `--write`. Native actions such as `seek`, `marker`, `mute` and `setParam` can run on an open project outside the workspace without saving.
- Use a workspace project for `save`, `import`, exports, snapshots and saved edits. Run `copy` to switch to a working copy if needed. Use workspace-relative paths, existing folders and fresh output names.
- Frame previews need `--preview`. Sequence transcription also needs write access, the offline speech model and a WAV preset. File probes and workspace history can work offline.
- Use panel 0.4.0 for playback, selection and automatic finishing. Keep Premiere in front for playback. LUT renders need a workspace project.
- Native saved edits and highlights use private Premiere 24.5 data. Back up important work. Check preset version, frame rate and dimensions before applying defaults.
