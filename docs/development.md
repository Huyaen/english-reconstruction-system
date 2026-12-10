# 开发与验证

使用 Node.js 22 或 24。安装、测试和构建均在项目根目录运行。

```sh
npm ci
npx tsc --noEmit
npm test
npm run build
git diff --exit-code -- dist
```

仓库跟踪 `dist`，CI 会验证能从当前源码重建相同的产物、Service Worker 缓存指纹和生产包的测试钩子隔离。只改文档时也按原工作流提交 PR，等待 [Node 22／24 CI](https://github.com/Huyaen/english-reconstruction-system/actions) 后合并。

在隔离浏览器配置和独立端口测试。例如使用 `node server.mjs --dir=dist --port=4180`。需要项目测试钩子时，运行 `npm run build:test` 与 `npm run start:test`，并按测试约定打开 `?test=1`。生成的测试产物、个人学习库、词书、密钥、备份和演示浏览器配置不提交。正式启动器和用户学习库用于日常学习。

[架构](architecture.md) · [项目规格](../PROJECT_SPEC.md) · [历史验证索引](history.md)
