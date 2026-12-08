---
description: 从 GitHub Issue 接手另一台电脑交接过来的任务
argument-hint: "[可选: Issue 编号]"
---

按以下步骤接手：

1. 判断本机系统：macOS 对应标签 `handoff: to-mac`，Windows 对应 `handoff: to-win`。
2. 确认 `gh` 已登录（`gh auth status`），且默认仓库是 `YingM19/SlidePointer`（`gh repo set-default --view`）；不是的话先停下告诉我。
3. 找到要接手的 Issue：
   - 指定了编号（`$ARGUMENTS`）就运行 `gh issue view $ARGUMENTS --comments`。
   - 否则运行 `gh issue list --label "<本机标签>" --state open`。有多条就列出来让我选，只有一条就直接读它的正文和全部评论。
4. 检查 Git 状态：
   - 工作区有未提交的改动（`启动.cmd` 除外，它本来就不提交）就先停下提醒我。
   - `git fetch origin`，切换到 Issue 指定的分支并拉取最新提交，核对本地 `HEAD` 与上一条交接评论里的提交号是否一致，不一致要告诉我。
5. 移除本机的接力标签：`gh issue edit <编号> --remove-label "<本机标签>"`。
6. 输出简短的接手摘要：上一端做了什么、本端要做什么、有哪些风险，以及打算先做哪一步。等我确认后再动手。
