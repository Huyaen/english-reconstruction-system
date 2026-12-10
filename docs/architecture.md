# 系统架构

词间运行在一个固定地址的浏览器中。Node 本地服务提供静态构建，启用时接收本机备份请求。学习状态由浏览器的 IndexedDB 管理。

![浏览器内的学习界面、Daily Planner、Personal English Model、FSRS 和 AI Provider，以及 IndexedDB、Service Worker 与本机备份路径](assets/system-architecture.svg)

| 组件 | 实现与职责 |
| --- | --- |
| 浏览器工作台 | [app.ts](../src/app.ts) 编排学习界面、会话与路由。 |
| Daily Planner | [planner.ts](../src/planner.ts)、[planFocus.ts](../src/planFocus.ts) 选择共享目标与任务，[plannerStore.ts](../src/plannerStore.ts) 按 revision 管理计划。 |
| Personal English Model | [model.ts](../src/model.ts) 提供学习模型查询，[evidence.ts](../src/evidence.ts) 处理词汇证据，[diagnosticsModel.ts](../src/diagnosticsModel.ts) 定义分域诊断口径。它是一组本地状态和计算规则。 |
| FSRS | [fsrs.ts](../src/fsrs.ts) 复用 ts-fsrs，程序根据实际复习结果计算，AI 无调度写入权。 |
| AI Provider | [aiProvider.ts](../src/aiProvider.ts) 从浏览器调用用户配置的服务。生成与诊断结果先经领域校验，与目标、材料和会话关联后保存。 |
| IndexedDB | [db.ts](../src/db.ts) 负责 DB9 迁移、事务写入、备份导出和恢复。浏览器配置与地址决定数据库归属。 |
| Service Worker | [public/sw.js](../public/sw.js) 缓存静态外壳，构建脚本为预缓存生成指纹。IndexedDB 持有学习记录。 |
| 本机备份 | [autoBackup.ts](../src/autoBackup.ts) 触发备份，可使用浏览器目录授权，或经 [server.mjs](../server.mjs) 与 [local-backup.mjs](../local-backup.mjs) 写入用户配置的本地目录。 |

### 数据流

浏览器把实际作答、目标快照和素材关系存入 IndexedDB，供下一次规划、复习和报告读取。选用 AI 时，证据摘要和任务所需内容由浏览器发送到配置的服务。用户选择目录和启用备份后，应用将剔除密钥的 JSON 写入该目录。备份恢复校验通过才以事务替换当前浏览器库。[算法与数据字典](ALGORITHMS.md) · [备份与恢复](BACKUP_AND_RESTORE.md)
