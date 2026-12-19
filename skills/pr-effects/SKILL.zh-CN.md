# 调色与效果

在 Pr 24.5 的活动序列里用 `select` 单选目标视频片段，或从 `pr_inspect` 取得其 `clipId`。每次单独执行一种调色操作。用 `lumetri` 调整基本校正，例如 `pr_run({"operations":[{"op":"lumetri","settings":{"exposure":0.3}}]})` 会立即把曝光设为 0.3。服务自动识别选中片段、唯一组件并补齐缺少的修订。缺少 Lumetri 时会自动添加。若有多个实例，先用 `pr_effects` 确认 `component` 索引并显式指定。保留已有动画。

- `matchColor` 需要另一个视频片段的 `referenceClipId`。从两段源素材的入出点之间取样，写入曝光、色温、色调和饱和度的静态绝对值。默认 `strength` 为 1，设为 0 会将这四项设为中性值。已有时间线调色不参与取样。
- `applyLut` 通过 `lut` 指定工作区里的三维 .cube，通过 `file` 指定新的 MP4 相对路径。服务渲染源画面，并把无声视频放在同一时段的空闲上层视频轨。底层原片段和音频仍保留，检查上层是否遮住已有运动和效果。匹配与 LUT 均使用正常速度正放的 SDR 视频。

添加其他效果时，向 `pr_catalog` 传 `kind` 为 `videoEffect`，将返回的准确本地化名称交给单独的 `addEffect`。重新读取 `pr_effects`，核对 `matchName`、`component` 和 `param`。静态值用 `setParam`。仅在用户要求清除动画时使用 `clearAnimation`。

`keyframes` 使用从片段起点递增的秒数。`upsert` 提交键值及可选插值，`remove` 只提交已有键的时间。每批操作同一片段，每个参数只出现一次。

将 `jobId` 交给 `pr_verify`，再对照相同序列时间的导出画面。用 `play`、`pause` 和 `step` 检查剪切点前后颜色是否连贯。
