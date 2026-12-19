# Premiere Pro 工作台

- 直接执行已获授权的操作用 `pr_run`。例如 `pr_run({"operations":[{"op":"seek","at":2}]})` 把播放头移到第 2 秒。服务自动补齐缺少的修订。只看画面用 `pr_preview({"at":2})`。
- 需要定位对象和 ID 时用 `pr_inspect`。用 `pr_capabilities` 检查权限，区分实机 `panel` 和模拟 `mock`。工作区外的当前工程也可在内存中接受原生控制，不会自动保存。
- 要先审阅再写入，可用 `pr_plan` 和 `pr_apply`。时间基准与修订字段见[操作指南](references/operations.zh-CN.md)。

多步骤任务可用 `pr_route({})` 查看目录。传入 `task` 和可选的 `technique`，或同时指定 `style` 和 `version` 后选用 `preset`。语音剪辑要保留效果和字幕时设置 `preserveTimeline`。路由只读。

按 `selected`、`preflight` 和 `gaps` 选择可行步骤。用户选择优先于默认值。切换序列后重新核查。兼容性见[能力边界](references/limitations.zh-CN.md)，操作中断后见[恢复指南](references/recovery.zh-CN.md)。报告实际改动与验证结果。
