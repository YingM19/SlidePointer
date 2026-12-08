# SlidePointer

本地运行的 AI 课件阅读工具：Node 24 + Express 服务端（`server/`），React + Vite 前端（`src/`），共享类型与逻辑在 `shared/`，测试在 `tests/`（`npm test`）。

## 项目约定

- **一项改动一个提交**：作业会评阅 git 历史，功能和修复分开提交，不要把多项改动攒成一个提交。
- **只推送到 `origin`**（`YingM19/SlidePointer`）。
- **`启动.cmd` 有本机专用的改动，不要提交**；它必须保持 CRLF 换行。
- **测试不能调用真实的 Claude Code / Codex / agy 命令行**，要用假的进程或别的协议代替，否则会消耗真实额度。
- **API 密钥等机密**只通过标准输入传给子进程，不放进命令参数，也不写进日志、提交或 Issue。
- macOS 适配的背景、改动位置和真机测试清单见 `docs/macos-port.md`（在 `feat/macos` 分支上）。

## 跨设备协作（Mac ↔ Windows，通过 GitHub Issue）

本项目在 macOS 和 Windows 两台电脑上交替开发：代码通过 Git 分支同步，上下文通过 GitHub Issue 的评论传递。用 `/pickup` 接手，用 `/handoff` 交接。

1. **先设默认仓库**：每台电脑第一次用 `gh` 前，在仓库目录运行 `gh repo set-default YingM19/SlidePointer`。
2. **接手前先同步**：先读 Issue 正文和全部评论，切换到 Issue 指定的分支并 `git pull`，确认本地 `HEAD` 与上一条交接评论里的提交号一致。
3. **先推送再交接**：发交接评论前，所有改动必须已提交并推送到 `origin`；评论里写明分支名和最新的短提交号。
4. **平台代码隔离**：平台差异尽量放在 `server/platform.ts` 等独立模块里，不要顺手改另一个平台的代码；修改了公共接口要在交接评论里写明。
5. **评论要精炼**：只写结构化摘要、验证命令和结果、关键报错（不超过 20 行）、给对端的明确待办，不贴完整日志。
6. **仓库是公开的**：Issue 和评论任何人都能看到，不要贴密钥、本机用户路径、课件内容或个人信息。
7. **卡住就上报**：需要本机图形界面操作、系统权限或产品决策时，不要猜着硬改，加上 `status: blocked` 标签并在评论里提问。

标签只用三个：`handoff: to-mac`（等 Mac 接手）、`handoff: to-win`（等 Windows 接手）、`status: blocked`（需要人来决定）。
