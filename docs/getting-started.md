# 快速开始

## 运行正式版

1. 在 [v1.6.0 Release](https://github.com/Huyaen/english-reconstruction-system/releases/tag/v1.6.0) 选择 **Source code (zip)**，完整解压。
2. 安装 Node.js **22 或 24**，用 `node -v` 检查版本。发布包提交了 `dist`，可直接启动。
3. Windows 双击 `启动词间.cmd`，或在项目根目录手动运行：

   ```sh
   node server.mjs --dir=dist --port=4173
   ```

4. 在现代浏览器打开 [http://localhost:4173/](http://localhost:4173/)。手动启动时用 Ctrl+C 停止。使用 Windows 启动器时可用 `停止词间.cmd`。

发布验收使用 Windows 和 Edge。其他系统可尝试手动启动，本机目录备份与浏览器功能视实际环境而定。固定使用相同的浏览器配置和 `localhost:4173`，不同主机名或端口各有自己的学习库。

## 从源码构建

```sh
git clone --branch v1.6.0 https://github.com/Huyaen/english-reconstruction-system.git
cd english-reconstruction-system
npm ci
npm run build
node server.mjs --dir=dist --port=4173
```

## 开始第一天

在「词库」导入自己的词书。准备一篇可合法保存的英语文章，以及一个真实英语音频、视频或文章链接。到「今天」选可用时间与状态，按「生成今天的计划」。需要 AI 生成或批改时，在「设置」填写服务地址、模型和密钥。[使用指南](USER_START_GUIDE.md) · [AI 配置](ai-teaching.md)

## 更新正式版

先[导出完整备份](BACKUP_AND_RESTORE.md)并在隔离浏览器验证恢复。停止旧服务，将新版完整解压到单独目录，启动新版并继续访问原地址。核对词书和记录，继续使用 Windows 本机自动备份时核对目录和一次实际写入。保留旧版目录和升级前备份，必要时按[回滚指南](RELEASE_ROLLBACK_GUIDE.md)操作。
