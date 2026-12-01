# Issue tracker：本地 Markdown

本仓的 issue 和设计稿都是 `.scratch/` 下的 markdown 文件，不走 GitHub Issues。`.scratch/` 已被 git 忽略，是本地工作记录。

## 约定

- 一个功能一个目录：`.scratch/<feature-slug>/`
- 设计稿：`.scratch/<feature-slug>/spec.md`
- 实施票：一票一文件，`.scratch/<feature-slug>/issues/NN-<slug>.md`，从 `01` 编号；**不要**把所有票塞进一个文件
- 分诊状态写在每个票文件靠上的 `Status:` 行（取值见 `triage-labels.md`）
- 评论与对话追加到文件底部的 `## Comments` 标题下

## 技能说「publish to the issue tracker」时

在 `.scratch/<feature-slug>/` 下新建文件（目录不存在就建）。

## 技能说「fetch the relevant ticket」时

读对应路径的文件。用户通常直接给路径或票号。

## Wayfinding（`/wayfinder` 用）

- **Map**：`.scratch/<effort>/map.md`，正文放 Notes / Decisions-so-far / Fog
- **子票**：`.scratch/<effort>/issues/NN-<slug>.md`，从 `01` 编号，正文写要回答的问题；`Type:` 行记票型（`research`/`prototype`/`grilling`/`task`），`Status:` 行记 `claimed`/`resolved`
- **阻塞**：靠上的 `Blocked by: NN, NN` 行；列出的文件全部 `resolved` 才算解除
- **Frontier**：扫 `.scratch/<effort>/issues/`，取未完成、未阻塞、未认领的，号小的优先
- **Claim**：动工前先写 `Status: claimed` 并保存
- **Resolve**：答案追加到 `## Answer` 标题下，`Status:` 改 `resolved`，再把上下文指针（结论摘要 + 链接）追加到 `map.md` 的 Decisions-so-far
