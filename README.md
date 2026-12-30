<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ink-banner-dark.svg">
  <img alt="词间 · 墨序 / Ink &amp; Type Studio" src="docs/assets/ink-banner.svg" width="1200">
</picture>

# 词间 · 墨序

**从认识一个词，到真正使用一门语言。**

词间是一套本地优先的个性化英语能力重构系统。它根据你的学习证据、到期复习和可用时间，为词汇、句法、阅读、真实输入和独立表达安排一条有共同目标的学习路线。AI 可以准备练习和诊断表达，基础学习无需账号或 AI 配置。

*Cijian is a local-first English learning studio that connects vocabulary recall, syntax, reading, authentic input and independent writing through shared goals and learning evidence.*

[快速开始](docs/getting-started.md) · [使用指南](docs/USER_START_GUIDE.md) · [产品展示](docs/showcase.md) · [文档目录](docs/README.md)

[![词间 v1.6.0 今日学习工作台，使用隔离演示数据](docs/assets/v1.6.0/today.webp)](docs/showcase.md)

## 今天练什么，明天检验什么

常规背词工具主要解决词条记忆。词间把主动回忆当作后续理解和表达的起点。举例来说，回忆时混淆了 *affect* 和 *effect*，后续练习可以安排相关句子，阅读和输入可以通过词形或主题承接，最后用自己的话说明一个真实现象。新错误会帮助调整尚未开始的任务。

| 能力 | 练习 |
| --- | --- |
| 词汇 | 先预览新词，再主动回忆，按 FSRS 复习到期词。 |
| 句法 | 从主语和谓语入手，拆解与目标词或语法点相关的句子。 |
| 阅读 | 逐段理解文章，在作答后核对主旨、细节与依据。 |
| 真实输入 | 使用可追溯的英语音频、视频或文章，先冷测，再复盘。 |
| 独立表达 | 用自己的话回应材料，按需获取提示和 AI 诊断，并保留原稿与修订。 |

**Personal English Model** 把这些练习的证据留在同一个本地学习库。预览和观看记为接触，主动回忆与独立使用分别记证据。FSRS 依据实际复习记录调度，学习报告按能力展示证据和样本限制。

**Mini Unit** 围绕同一主题跨日推进。第一天建立材料和语言目标（Build），下一次强化错点（Strengthen），再换材料或写作任务检验能否迁移（Transfer）。

**AI 教学** 可围绕共同目标生成定向句子与强化阅读，对写作逐词核对实际用法。应用校验生成结果，分别记录有无提示、用词是否正确和是否独立产出。[学习原理](docs/learning-method.md) · [AI 教学](docs/ai-teaching.md)

## 快速开始

1. 从 [v1.6.0 正式发布](https://github.com/Huyaen/english-reconstruction-system/releases/tag/v1.6.0) 下载完整 ZIP 并解压，安装 Node.js 22 或 24。
2. Windows 双击 `启动词间.cmd`，以 [http://localhost:4173/](http://localhost:4173/) 作为日常入口。发布包已有 `dist`。手动启动或从源码构建见[快速开始](docs/getting-started.md)。
3. 在「词库」导入你的词书，核对 Excel 的英文、中文释义和词性映射。在「阅读」和「输入练习」分别添加材料，再到「今天」生成计划。

数据保存在当前浏览器的 IndexedDB。固定使用同一浏览器配置和地址，在「设置」启用本机或目录自动备份，也可以随时导出完整 JSON。[备份与恢复](docs/BACKUP_AND_RESTORE.md)

## 版本与验证

当前正式版本为 **v1.6.0「墨序」**。Node 22／24 CI 通过。隔离 Edge 已验证五能力路线、真实音频到写作的交接、Mini Unit 跨日迁移和 DB9 恢复。截图使用演示数据。长期保持与迁移效果仍需真实学习数据验证。

首次使用要准备阅读和真实输入材料。缺少材料时，计划会提示缺口。AI 生成与模型诊断需要自行配置服务、模型和密钥。[已知限制](docs/known-limitations.md) · [变更记录](CHANGELOG.md)

**技术栈**　TypeScript、Vite、IndexedDB、Service Worker / PWA、Node.js 本地服务、ts-fsrs、SheetJS、Tesseract.js。[系统架构](docs/architecture.md) · [开发指南](docs/development.md)

## 开源许可 / License

本项目由 Huyaen 有权授权的原创软件源代码按 [MIT 许可证](LICENSE) 开放。MIT 许可不改变第三方依赖、构建产物中的第三方代码、词库、教材、媒体素材、标识等的既有权利或许可；这些内容仍适用各自的授权。用户导入的学习材料与个人数据不属于本项目的开源授权范围。

The original software source code that Huyaen has the right to license is released under the [MIT License](LICENSE). Third-party software and other materials retain their own licenses and rights; user-provided learning materials and personal data are not licensed by this repository. See [package-lock.json](package-lock.json) for dependency license metadata.
