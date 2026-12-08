---
description: 推送代码并在 GitHub Issue 留交接评论，把任务交给另一台电脑
argument-hint: "[可选: Issue 编号] [可选: blocked]"
---

按以下步骤交接：

1. 判断本机系统和交接目标：macOS 交给 `handoff: to-win`，Windows 交给 `handoff: to-mac`。
2. 检查代码状态：
   - 运行 `git status` 和 `git diff --stat`。
   - 有未提交的改动时，按“一项改动一个提交”分开提交，每个提交信息先给我确认。`启动.cmd` 永远不提交。
   - 用 `git push origin <当前分支>` 推送。只推送到 `origin`。
   - 代码没推送成功之前，不许发交接评论。
3. 记下当前分支名和短提交号（`git rev-parse --short HEAD`）。
4. 按下面的结构起草交接评论，先给我看，确认后再用 `gh issue comment <编号> --body-file <临时文件>` 发出：
   - 标题：`### 交接：<本端> → <对端>`
   - **分支 / 提交**：`<分支>` @ `<短提交号>`
   - **本端已完成**：要点列表
   - **本端验证**：运行的命令和结果
   - **公共代码改动**：会影响另一平台的改动；没有就写“无”
   - **给对端的待办**：编号列表
   - **风险 / 未决问题**：没有就写“无”
   仓库是公开的，评论里不要出现密钥、本机用户路径或课件内容。
5. 如果 Issue 正文里有检查清单，把本端已完成的项勾上（用 `gh issue edit <编号> --body-file`）。
6. 更新标签：参数里有 `blocked` 就加 `status: blocked`，否则加对端的 `handoff: to-*` 标签。
7. 输出 Issue 链接和更新后的标签。
