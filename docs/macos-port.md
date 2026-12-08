# macOS 适配：交接与测试清单

这份文档给在 Mac 上继续工作的人（或 Claude Code 会话）提供上下文。先读完再动手。

## 背景

- SlidePointer 是本地课件阅读助手：Node 24 + Express 服务端（`server/`），React + Vite 前端（`src/`），数据在 `data/`（SQLite `library.sqlite`、PDF、附件），启动器 `scripts/launch.mjs`。
- 原先只支持 Windows。适配工作在分支 `feat/macos` 上进行，完成后通过 PR 合并回 `main`，不长期维护平台分支。
- 仓库规范：每项改动单独提交（作业会评阅提交历史）；只推送到 `origin`（个人仓库 YingM19/SlidePointer），不要推送到合作仓库 YingM19/PowerPointer。
- CI（`.github/workflows/ci.yml`）在 Windows 和 macOS 上运行 `npm test` 与 `npm run build:core`。单元测试在 CI 上能验证；下面清单里的真实操作只能在 Mac 上人工确认。

## 已完成的平台适配（都集中在 `server/platform.ts` 附近）

| 项目 | Windows | macOS | 位置 |
|---|---|---|---|
| 结束 AI / 转换进程 | `taskkill /T` | 子进程放入独立进程组，`kill(-pid)` 整组结束 | `server/platform.ts` → `killTree`、`processGroup` |
| API 密钥保存 | DPAPI 加密后存数据库 | 登录钥匙串（`security -i` 从标准输入读命令，密钥以十六进制传入），数据库只记录存在 | `server/ai-vault.ts` |
| 选择课程文件夹 | PowerShell 对话框 | `osascript` 的 `choose folder`，取消返回空 | `server/platform.ts` → `pickFolder` |
| PPT 转 PDF | PowerPoint（COM）或 LibreOffice | 优先 Keynote（`osascript` 让 Keynote 打开并导出 PDF，取消时关闭本次打开的文稿；Keynote 是本次转换启动的才退出），其次 LibreOffice | `server/imports.ts` → `officeCapabilities`、`keynoteExport` |
| 启动 | `启动.cmd` | `启动.command`（需可执行权限），启动器在 `lib/node_modules` 下找 npm，用 `open` 打开浏览器，终端关闭（SIGHUP）时结束服务 | `启动.command`、`scripts/launch.mjs` |

Claude Code（`claude`）、Codex（`codex`）、Antigravity（`agy`）的命令查找已有非 Windows 分支，依赖它们在 PATH 中。

## Mac 上的测试清单

准备：安装 Node.js 24+，`git clone` 后 `git checkout feat/macos`。需要测试 PPT 时确认装有 Keynote（App Store 免费）；LibreOffice 可选。

1. **启动**：在访达里双击 `启动.command`。首次若被拦截，右键选“打开”。确认会安装依赖、构建并自动打开浏览器；关闭终端窗口后，服务也结束（`lsof -i :17317` 应无结果）。
2. **PDF 阅读**：导入一个 PDF，翻页、缩放、按住 → 连续翻页、框选。
3. **选择文件夹**：新建课程 → 连接课程文件夹，应弹出系统的“选择文件夹”对话框；取消不报错；选中后课件被导入。
4. **PPT 转换（Keynote）**：导入一个 .pptx。第一次会弹出“想要控制 Keynote”的系统询问，选“允许”；确认转换成功、页数与原课件一致（含跳过的幻灯片），导入记录和文档信息里引擎为 Keynote；Keynote 原本没开时，转换后应自动退出，原本开着则保持打开且你自己的文稿不受影响。转换中取消，Keynote 里不应留下名为一串哈希的文稿。如果拒绝了权限，应提示去“系统设置 → 隐私与安全性 → 自动化”开启。
   - 未在真机验证、最可能出问题的地方：导出属性 `{PDF image quality:Best, skipped slides:true}` 的写法；Keynote 处于沙盒中，导出到数据目录时是否有写入权限；打开 .pptx 时是否弹出阻塞的对话框（如字体缺失）。
   - 装了 LibreOffice 时，可在导入记录里点“使用兼容引擎重试”测 LibreOffice，确认取消后没有残留的 `soffice` 进程（`pgrep -fl soffice`）。
5. **API 密钥**：在 AI 连接中心添加一个需要密钥的连接（如 DeepSeek），保存后重启应用，确认密钥仍可用；在“钥匙串访问”里能看到名为 `SlidePointer xxxxxx` 的条目；删除连接后条目随之删除。
6. **订阅连接**（按已安装的工具测试）：Claude Code / Codex / Antigravity 检查登录并载入模型，提一个问题；生成中点停止，确认没有残留的 `claude` / `agy` 子进程（`pgrep -fl claude`、`pgrep -fl agy`）。
7. **整理章节**：对一个小 PDF 整理本章，确认能完成并显示章节成果。

## 已知差异与注意

- 从 Windows 拷来的 `data/`：课程绑定的是 Windows 路径，需要在 Mac 上重新连接课程文件夹；DPAPI 加密的 API 密钥无法在 Mac 上解开，会提示重新填写；Claude Code / Codex / Antigravity 的会话记忆留在原 Windows 电脑上，「基于本章提问」会自动改用文字继承。
- `security -i` 的引号解析、`osascript` 中文提示、进程组结束整棵进程树等，只经过代码审查和模拟测试，尚未在真机上验证——这正是上面清单要确认的。

## 在 Mac 上开新会话时

把这份文档交给新会话即可，例如：“读 docs/macos-port.md，按测试清单在这台 Mac 上逐项验证，遇到问题修复并按每项一个提交推送到 origin 的 feat/macos 分支。”
