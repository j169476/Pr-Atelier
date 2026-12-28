# 工程与副本

已有工程时，`pr_new_project` 传 `file` 和已保存的空白工程 `template`，省略 launch。检查 prepared 和路径，副本尚未打开。

面板 0.5.1 支持 `pr_new_project({"file":"edit/新工程.prproj","launch":true})` 无模板启动和原生新建。路径必须尚未占用。仅打开该工程时，向 `pr_save_project` 传 `file` 和 `revision` 明确保存全部修改。需要退出时，在同一会话十分钟内向 `pr_quit` 传相同的路径、保存后返回的 `revision` 和一次性 `saveId`。保留原生提示，写入超时先核对结果。

用 `pr_open_project({"file":"edit/片头.prproj"})` 核对已有工作区工程的路径。需要启动时加 `"launch":true`。检测到其他活动工程后会停止。超时后先检查宿主再重试。工程副本可能共用 ID。

用 `pr_inspect` 核对工程和序列。可见时间线可能属于另一工程。用 `sequences[].id` 作为 `sequenceId`，单独执行 `openSequence`。切换序列或创建素材箱 `bin` 后刷新 ID。父箱用 `binId` 指定。`newProject` 要求没有打开的工程。

有写入权限时，工作区外的工程可以在内存中编辑。`import` 和 `save` 需要工作区内的工程。单独执行 `copy` 可另存并切换到工作区内的新 .prproj。`save` 放在批次末尾，会一并保存手工修改。

需要备份时，激活工作区工程中的序列，调用 `pr_run({"operations":[{"op":"snapshot"}]})`。它只复制最近保存的工程，不切换工程，媒体仍为外部引用。

要预审时，向 `pr_checkpoint` 传 `revision`。省略 `file` 规划 `snapshot`，传入空闲的工作区相对路径规划 `copy`。用 `pr_apply` 提交。

新建文件前先准备好父目录。若标题被缩短，单独使用 `renameSequence`，传 `sequenceId` 和唯一的 `name`。写入结果未确认时，先核对活动序列 ID 和剪辑内容。
