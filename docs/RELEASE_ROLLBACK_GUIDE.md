# 更新与回滚

v1.6.0 的上一个正式版本和回滚点是 [v1.5.1](https://github.com/Huyaen/english-reconstruction-system/releases/tag/v1.5.1)。源码标签和浏览器数据独立管理。

1. 在当前实际使用的地址导出完整备份并保留原件。测试恢复时使用空白浏览器配置和隔离端口。
2. 下载旧版完整包到单独目录。先在隔离环境验证旧构建能启动并读取计划使用的备份。
3. 如需回到旧版日常使用，先停止新版服务，再从旧目录启动，保持 `http://localhost:4173/` 与原浏览器配置。
4. 回滚代码不会倒带学习记录或降低数据库版本。若旧版无法打开当前数据，保留当前环境，使用已隔离验证的兼容备份。只在确认目标库后执行恢复。
5. 验收可用版本、词书、学习记录、到期词和一次实际备份写入。保留两次导出的 JSON。

[备份恢复步骤](BACKUP_AND_RESTORE.md) · [正式启动步骤](getting-started.md) · [历史 v1.0.0 回滚文档](https://github.com/Huyaen/english-reconstruction-system/blob/v1.0.0/docs/RELEASE_ROLLBACK_GUIDE.md)
