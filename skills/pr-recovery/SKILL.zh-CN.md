# 作业历史

用 `pr_history({"kind":"jobs"})` 查最近作业。将返回的 `jobId` 或原计划的 `planId` 作为 `jobId` 传给 `pr_job`，查看阶段、进度与变更。用同一 ID 调用 `pr_verify` 对照当前状态。

中断后检查实际文件和 `pr_inspect`。执行中的作业先等待，结果明确后只补做缺失部分。不要重放归档作业。

# 按需恢复

用 `pr_history({})` 列出快照。向 `pr_history` 传入 `checkpointId` 校验文件摘要。要恢复时，单独执行 `restoreCheckpoint`，传入该 ID 与原工程同目录的新文件名。

`pr_run({"operations":[{"op":"restoreCheckpoint","checkpointId":"<id>","file":"恢复版.prproj"}]})`

使用包含原工程目录的工作区相对路径。核对重新打开的副本、活动序列和媒体链接。原工程保持不变。
