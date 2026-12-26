# 工程与副本

用 `pr_open_project({"file":"edit/片头.prproj"})` 核对已有工作区工程的路径。需要启动时加 `"launch":true`。检测到其他活动工程后会停止。超时后先检查宿主再重试。工程副本可能共用 ID。

用 `pr_inspect` 核对工程和序列。可见时间线可能属于另一工程。用 `sequences[].id` 作为 `sequenceId`，单独执行 `openSequence`。切换序列或创建素材箱 `bin` 后刷新 ID。父箱用 `binId` 指定。`newProject` 要求没有打开的工程。

有写入权限时，工作区外的工程可以在内存中编辑。`import` 和 `save` 需要工作区内的工程。单独执行 `copy` 可另存并切换到工作区内的新 .prproj。`save` 放在批次末尾，会一并保存手工修改。

需要备份时，激活工作区工程中的序列，调用 `pr_run({"operations":[{"op":"snapshot"}]})`。它只复制最近保存的工程，不切换工程，媒体仍为外部引用。

要预审时，向 `pr_checkpoint` 传 `revision`。省略 `file` 规划 `snapshot`，传入空闲的工作区相对路径规划 `copy`。用 `pr_apply` 提交。
