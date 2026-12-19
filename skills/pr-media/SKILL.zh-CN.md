# 源媒体

用 `pr_media` 传 `{}` 或 `directory` 浏览工作目录。单独传 `file` 检查流、分辨率、采样率和时长。对照 `total` 判断列表是否完整。路径相对于已配置的工作目录。要查看原片画面，用 `pr_preview` 传 `file` 和从源素材起点计算的秒数 `at`。

向 `pr_inspect` 传 `section` 为 `items`，核对素材箱归属和离线状态。用 `files` 及可选 `binId` 规划 `import`。`pr_apply` 后比较新增和原有 ID，尤其留意同名素材。

要截取素材片段，用在线媒体的 `itemId`、唯一名称及相对源片的 `start` 和 `end` 秒数规划 `subclip`。重新读取新 ID，再编排序列。最后在时间线上核对源范围、音频和视频。
