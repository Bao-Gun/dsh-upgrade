# dsh-upgrade

自用的 DSH 插件：给 dsh web 加一个升级板块，替代「手动升级全局 dsh 包 + 手动重启服务」。只服务一个人。

## 目录地图

| 路径 | 放什么 | 不放什么 |
|---|---|---|
| `src/` | 代码 | 文档、样本数据 |
| `docs/architecture.md` | 系统现在怎么跑：模块表、数据流、行为约定 | 需求、待办、为什么这么定 |
| `docs/adr/` | 难回退、且未来读者会问「为什么这样」的决策，一条一文件 | 行为细节（那是 architecture 的事） |
| `GLOSSARY.md` | 本项目的语言：**本体**、**升级会话**、**重启链** 这些词的定义与禁区 | 实现细节 |
| `docs/gotchas.md` | 踩过的坑，只追加不整理 | 通用编程常识 |
| `docs/nas.md` | NAS 真机验收：环境快照、各场景实测与日志位置 | 计划、待办 |
| `docs/agents/` | 工程技能要读的 per-repo 配置：issue tracker、triage 标签、domain docs | 需求、待办 |
| `docs/superpowers/` | superpowers 留下的计划与设计稿，**冻结的历史原件** | 任何还要维护的结论 |
| `scripts/` | 安装 / 运维脚本（纯 Node，不进打包） | 运行期代码 |
| `cordis.patch.yml` | 装进 profile 的 cordis patch 片段，安装脚本原样追加 | 项目自己的配置 |
| `.superpowers/` | superpowers 的执行工作台，自动忽略 | 任何要长期留的东西 |
| `.scratch/` | 本地 issue 与设计稿（不进 git），一功能一目录 | 任何要长期留的东西 |
| `check.sh` | 唯一的验收脚本 | —— |

## 什么时候读什么

| 你要做 | 先读 |
|---|---|
| 第一次进这个项目 | 本文件 → `README.md` → `GLOSSARY.md` → `docs/architecture.md` |
| 改某块逻辑 | `docs/architecture.md` 的模块表，按路径直接跳源码 |
| 想动一个「看着奇怪」的设计 | `docs/adr/` 里有没有记过；没有就先问，别顺手「修好」 |
| 行为看着不对、像有坑 | `docs/gotchas.md` |
| 想知道怎么验收 | 本文件「命令」一节 → `check.sh` |

## Agent skills

### Issue tracker

issue 是 `.scratch/` 下的 markdown 文件（本地，不进 git）。见 `docs/agents/issue-tracker.md`。

### Triage labels

五个角色名即标签名，全用默认。见 `docs/agents/triage-labels.md`。

### Domain docs

单上下文：根 `GLOSSARY.md` + `docs/adr/`。见 `docs/agents/domain.md`。

## 命令

- 启动：`npm run build && node scripts/install.mjs --apply`（装进 web profile 后重启 dsh web；只跑 `node scripts/install.mjs` 是 dry-run）
- 检查：`bash check.sh`（唯一判断对错的方式）。收尾要贴出退出码和结果行再说完成。
- 并行开发：工作树优先用 harness 的 worktree 工具创建（本轮在 `.agents/worktrees/`，已被 git 忽略）。

## 维护

- 本文件 ≤ 80 行，只当路由器。
- 改了某个模块，同批改 `docs/architecture.md` 对应那段；点了名的源文件被改而文档没同批改，预提交钩子会拦。
- 定下新术语写进 `GLOSSARY.md`；难回退的决策写进 `docs/adr/`。`docs/superpowers/` 不动。
- `check.sh` 只准加严：删断言、加 `|| true`、改 `exit 0` 都算作弊。
