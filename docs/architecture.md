# 架构

系统现在怎么跑：每个模块负责什么、一次升级的数据怎么流、哪些行为不能违反。
「当初为什么这么定」在 `docs/adr/`；这里只写现在的事实，与代码冲突时以代码为准、改这份文档。
词的定义见 `GLOSSARY.md`。

## 模块

| 模块 | 路径 | 职责 | 谁调用它 |
|---|---|---|---|
| 入口 | `src/index.ts` | 导出 `name` / `inject` / `apply`；挂路由、注册 agent 工具、启动时补发升级通知并清掉已兑现的**待重启标记**，每一步独立 try/catch | 宿主插件加载器（`dsh web`） |
| 版本 | `src/server/versions.ts` | 解析与比较版本、判定 stable / rc / alpha 频道、按 Node 要求筛目标版本、生成 engines 不满足时的中文说明 | `host`、`releases`、`survey`、`upgrade` |
| 状态 | `src/server/state.ts` | 读写 `~/.dsh/dsh-upgrade/` 下的 cache / pending / last，给出备份目录路径；维护 last 里的**待重启标记** | `host`、`notify`、`routes`、`tools`、`upgrade`、`index` |
| 宿主 | `src/server/host.ts` | 找本机全局安装的 dsh（12 层祖先 + 额外目录），拉 npmmirror 的 registry 元数据，读目标版本 manifest 里的 engines | `routes`、`tools`、`index` |
| 发布 | `src/server/releases.ts` | 拉 GitHub releases 并抽出中文更新内容，失败只降级、不阻塞升级 | `routes` |
| 升级 | `src/server/upgrade.ts` | **本体升级**状态机：precheck（engines / 磁盘 / 安装前缀可写）→ backup → install → verify → rollback；engines 与可写性校验都在备份之前，写不进去就早退成 `INSTALL_DIR_NOT_WRITABLE`（唯一产物是两行可复制命令） | `routes`、`tools` |
| 克隆 | `src/server/clone.ts` | 备份安装目录的 cp 候选表：darwin `-c` → linux `--reflink=auto` → 兜底 `-R`；绝不硬链接（共享 inode，试跑会写穿线上安装目录）；`upgrade.ts` 的 `moveDirDefault` 是回滚搬回备份的最后兜底，仍硬编码 `cp -R`（有意保留） | `upgrade` |
| npm 前缀 | `src/server/npm.ts` | 从安装目录反推**安装前缀**（只认绝对路径且落在 `<prefix>/lib/node_modules/@deepseek-ai/dsh`，相对路径一律 null）、定位 npm 可执行、给子进程 PATH 补 node 目录；本模块只做纯路径推导 | `upgrade` |
| 通知 | `src/server/notify.ts` | 升级开始前写 pending，下一次启动发「DSH 已升级」并结算，7 天过期；平台分支收在这里：darwin → `osascript`、linux → `notify-send`、其它 → 空 argv 静默返回 false；对调用方永不抛 | `routes`（markPending）、`index`（settlePending） |
| 调查 | `src/server/survey.ts` | 路由和 agent 工具共用的一份判定：当前版本、目标版本、可升级列表、是否被 engines 拦住 | `routes`、`tools` |
| 单飞锁 | `src/server/lock.ts` | 进程内单飞：HTTP 与 agent 工具同一时刻只允许一个升级在跑 | `routes`、`tools` |
| 版本名 | `src/server/plugininfo.ts` | 把市场给的 40 位 commit 翻成版本号：已装版本读 `<profile>/node_modules/<name>/package.json`，目标版本按 profile 里该包的 spec 认出 GitHub 仓库、再取 `<commit>/package.json`（先 raw.githubusercontent，失败退 ghproxy 镜像）；同一 commit 缓存 10 分钟；包名与 commit 先过正则；任何一步失败只回 null | `routes` |
| 路由 | `src/server/routes.ts` | 五个端点（status / check / releases / upgrade / plugin-version）+ 请求门（方法、`x-dsh-upgrade:1`、同源 Origin）+ NDJSON 进度；status 与 check 都读 last.json，把「装完没重启」报成 `restartRequired` | `index`；页面与 agent 经 HTTP 调用 |
| 工具 | `src/server/tools.ts` | 两个 agent 工具：`dsh_upgrade_check`（只读）与 `dsh_upgrade`（会动安装目录）；成功后写 `restartRequired` 并只回这个标记，不写 pending、不自己重启 | `index` 注册；agent 调用 |
| 市场适配 | `src/client/market.ts` | 浏览器侧适配 dshmarket v1 的 summary / start / poll 协议，纯映射，按 code 区分市场不可用 / 操作用未知 / 未授权 / 更新失败；running 时带回 `progress` 与 `wait`（排队原因）；兜底文案 `UNAVAILABLE_MESSAGE` 对外导出，批量队列复用同一句 | `panel`、`batch` |
| 批量升级 | `src/client/batch.ts` | 串行执行**可更新表**里的插件：按顺序 POST 起包、GET 轮询、3 分钟没有推进就判**卡住**、单包失败 / 回滚 / 卡住后继续下一个，宿主 409 或叫停时把剩余记成**跳过**提前收尾，汇总 succeeded / failed / skipped 与 restartRequired；只发事件，不碰 DOM | `panel` |
| 升级会话 | `src/client/session.ts` | 一次升级的唯一事实来源（按 `Document` 记账）：本体 + 插件会话的 `running` / `percent` / `finished` / `success` / `acknowledged` / `lines` / `items` / `summary`（本体失败还带 `failure`）；收尾时算**结果三态**；本体阶段 → 百分比也在这里（`PHASE_LABELS` / `HOST_PHASES` / `hostPercent`）；跨类型升级互斥 | `panel`、`src/client/index.ts` |
| NDJSON | `src/client/ndjson.ts` | 逐行解析 NDJSON（`readNdjson`）：真浏览器走 `response.body.getReader()`，jsdom 假响应没有 body 就退回 `text()` 再按行拆；本体升级与**预检**共用 | `session`、`panel` |
| 注入 | `src/client/inject.ts` | 在底栏挂**底栏入口**：三级退路（dshmarket 底栏 → sidebar.footer → settings.launcher）+ MutationObserver 重挂；`setEntryState` 按状态切角标 / 忙碌态，没更新时整颗隐藏（`known === false` 时保持可见）；部分失败画黄环；空闲 / 0% 时给 `.dshu-ring-fill` 加 `hidden` | `src/client/index.ts` |
| 面板 | `src/client/panel.ts` | 两段式面板：当前 / 可升级版本、更新内容折叠、NDJSON 进度；外壳不滚，`.dshu-head` 固定、只有 `.dshu-body` 滚动；插件段一个「全部升级」按钮 + 两行式插件行（第一行名字 / 版本，第二行自己的进度条与行内文案）+ 结束后的「重启 DSH」（**二次确认**）；行内失败原因不往底部抛红条，长文压成中文首句、全文进 title；版本对是 40 位 commit 时先显示前 7 位，再向 `/api/plugin-version` 要真版本号；操作 3 分钟没有推进就解锁按钮并写明卡在哪；升级完成后走**重启链**；status 报 `restartRequired` 时提示「需重启」；`openPanel` 只对 `outcome === 'failed'` 的结果 `acknowledge` | `src/client/index.ts` |
| 客户端入口 | `src/client/index.ts` | 浏览器入口 `apply`：挂图标 → `probeEntryState` 拉一次决定图标显隐 → 每 5 分钟（`ENTRY_REFRESH_MS`）静默复查 → 打开面板；卸载时 teardown 并清掉定时器；入口保留规则：绿 / 黄看 `restarted`，红看 `acknowledged` | 宿主客户端插件加载器 |

## 数据流

### 浏览器 → 服务端

点底栏图标 → `panel` 先 GET `/dsh-upgrade/api/status`（带 `x-dsh-upgrade:1`）拿当前 / 目标版本；插件行两端都是 40 位 commit 时再 GET `/api/plugin-version?name=&commit=`，把短哈希换成版本号；POST `/check` 与 GET `/releases` 只刷新展示；点「升级」POST `/upgrade`，读回 NDJSON 进度（precheck / backup / install / verify / done / fail）。

### 插件：全部升级 → runBatch → dshmarket → 汇总 → 可选重启

点「全部升级」→ `panel.startBatch` 先把这一轮名单里的每行按 `pending` 清空（不在名单里的行保持原样）→ 名单优先取 `view.retryNames`（**重试名单**），没有才取整张**可更新表** → `runBatch(names)` 串行：`POST /dsh-market/api/v1/updates {packageName}` 拿 operationId，随后每 800ms `GET /dsh-market/api/v1/operations?operationId=<id>`；非终态发 `running`，终态发 `settled`，一个包到终态才起下一个 → `panel` 只按 `item.name` 把事件画到对应行 → 结束后把成功的包从 `plugins.updatable` 摘掉，`paintPluginsHead` 重算标题与按钮：全升完则按钮收起；有失败 / 跳过则按钮写「继续升级」→ 写汇总「n 个已升级，m 个失败，k 个跳过（，需重启生效）」→ 有成功项时 `offerRestart`：`GET /dsh-restart/api/status` 200 露出「重启 DSH」，404 提示手动重启，其它状态码写明 HTTP 码 → 点按钮第一下只进「确认重启？」，第二下才走重启链。

### 服务端 → 本机安装目录

`routes` → `survey`（经 `host` + `versions`）算目标版本；确认升级后抢单飞锁 → `upgrade.runUpgrade` → `state` 把结果写进 `~/.dsh/dsh-upgrade/`；安装动作落在宿主发现的全局 dsh 目录（本机为 `/opt/homebrew/lib/node_modules/@deepseek-ai/dsh`，由 `host` 向上找，不写死），失败按 removeDir → moveDir 回滚。

### 服务端 → registry / GitHub

`host` 拉 npmmirror registry 的版本号与 engines，`releases` 拉 GitHub releases 的中文更新内容。前者决定「能不能升」，后者只决定「升级说明好不好看」：GitHub 挂了照常升级，说明降级为空。

### 服务端 → dsh-restart

本体升级成功后 `panel` 先 GET `/dsh-restart/api/status` 确认插件在（404 或连不上则显示「已升级，需手动重启」），再 POST `/dsh-restart/api/precheck`（NDJSON，必须读到 done 才继续），最后 POST `/dsh-restart/api/restart`。插件批量走同一条链：有成功项时先 GET status 决定露不露按钮；点了按钮后再走一次 status → precheck → restart。

### 关掉面板之后

升级都跑在**升级会话**里（`src/client/session.ts`），关掉面板不叫停。入口 `src/client/index.ts` 订阅会话三态显示：空闲时上箭头（或按「没更新」整颗藏起）、升级中画进度环 + 整数百分比、结束后按**结果三态**上色。重开面板 `restoreSession` 按快照把上一轮接回来：本体按 `lines` 还原进度行、按 `percent` 还原阶段条、按 `failure` 还原红条；插件按 `items` 逐行还原、按 `summary` 还原汇总与「继续升级」。

## 行为约定

- 默认通道跟随当前版本（`src/server/survey.ts`）：`includePrerelease` 不传时，当前是 rc / alpha 就把预发布算进候选，当前是稳定版就只看稳定通道；显式布尔两个方向都能覆盖默认。status 不传、check 与 agent 工具只在拿到显式布尔时才覆盖。面板的勾选框与下一次 check 都以服务端解析出的 `includePrerelease` 为准（`loadHost` 同步），不在前端另算一套。
- engines 校验必须在备份之前（`src/server/upgrade.ts`）：顺序反了会先复制一份用不上的备份，再报 Node 不满足。
- 安装前缀可写性也要在备份之前（`src/server/upgrade.ts`）：npm 全局安装会写三处 —— installDir、`<prefix>/lib/node_modules`、`<prefix>/bin`，按这个顺序第一个写不进去就报 `INSTALL_DIR_NOT_WRITABLE`。漏查 bin 会在 NAS 上晚失败 + 整轮回滚。消息固定两行：哪一处不可写 + `sudo npm i -g --prefix <prefix> @deepseek-ai/dsh@<target>`，版本号用本次 target（不是「latest」），面板靠 `.dshu-error` 的 `white-space:pre-line` 保住换行。不可写就当场失败，不尝试 `sudo -n`、不读密码、不改安装目录属主。
- 安装前缀只从 installDir 反推（`src/server/npm.ts`），推不出来就 `INSTALL_FAILED`，绝不退回 npm 自己的 `prefix -g`（原因见 ADR-0005）。
- 安装脚本三步顺序固定：依赖 → 软链 → patch。patch 最后写，中途失败最坏只留「链在配置没认领」，重跑自愈。
- 所有 HTTP 路由必须过请求门：方法对、带 `x-dsh-upgrade:1`、有 Origin 时与 Host 同源。这是和 dsh-restart 一起硬化的门，改一处要同步另一处。
- 升级单飞：HTTP 与 agent 工具共用一把锁，第二个请求回 409 BUSY。
- 备份没成功就不进入安装；回滚顺序固定 removeDir → moveDir。备份的 cp 参数只从 `src/server/clone.ts` 的候选表来；`scripts/install.mjs` 的 `cloneCandidateList` 是纯 JS 副本，由 `test/clone.test.ts` 动态 import 逐项比对钉住，改表必须同批改两边。
- 通知是尽力而为（`src/server/notify.ts`）：写 marker、spawn 通知程序、marker 过期或损坏，任何一步失败都只降级成静默，绝不抛、也不影响升级结果。
- 运行期零第三方依赖（ADR-0003）：服务端只用 Node 内置与宿主注入能力，客户端只用浏览器 API 与 dshmarket v1 协议。
- 插件批量只串行：dshmarket 没有批量端点，同一时刻只允许一个活动操作 —— 一个包到终态才起下一个；单包失败 / 回滚 / 卡住只记在自己名下；只有 `cancelled()` 或宿主 `OPERATION_BUSY` 才把剩余记成跳过并立即收尾（409 不连报 N 次）。
- 文案归数据层，样式归视图层：`batch.ts` 决定 `message` 与 `unavailable`，`paintBatchItem` 只做 `compactReason` 与红字判定（`failed && !unavailable`）；running 文案按 `message ?? detail ?? '正在升级…N%'`，终态 `message` 已是完整句时不再补「升级失败：」，排队 / 卡住不上红字。
- 行内进度的显隐必须切整个 `.dshu-plugin-progress`：只切 `.dshu-bar` 会让进度永远不可见；`percent === null` 时画不确定进度，不假装 0%。
- `runBatch` 自身不抛：网络异常由 `pollPluginOperation` 收敛成结果对象，`onEvent` 抛错由 `emit` 内部吞掉 —— 单行绘制失败不能打断整批。
- 批量收尾就地更新可更新表：成功的包从 `plugins.updatable` 里摘掉再 `paintPluginsHead`，所以「全升完按钮收起」不依赖重新查询；失败 / 跳过的包记进 `view.retryNames`。重画列表（新一次查询）会清空 `retryNames`。
- **升级会话**才是事实来源（ADR-0001）：会话按 `Document` 记账，`cancelled` 恒 false —— 关掉面板不叫停升级；整页刷新会让会话随页面销毁，这是接受的边界。重开面板按快照接回，不重复起请求。
- **重启链**是危险动作，宁可不动（ADR-0002）：确认要两次分开的点击（首次进入 confirm 态并记 `restartArmedAt`，800ms 内的点击一律忽略）；**预检**必须读到 `done` 才算通过，空 body / 半截流一律不重启；非 2xx 的原因依次取 `body.error ?? body.message ?? 纯文本 ?? 「HTTP n」`（dsh-restart 真实契约是 `{ ok:false, error }`）；status 的「404 没装」与「连不上」分开提示。
- 预检阶段一次只显示一项：stage 推进只替换 `SessionSnapshot.restart.detail`，统一由 `paintRestartProgress` 画成 `.dshu-progress` 里的一条，不写底部 `notice`、不堆历史行。`POST restart` 成功后 `closePanel(view.doc)` 关掉**当前**面板——升级途中可能关掉又打开，链握着的是旧 view，只 `close(view)` 会把用户正在看的那张留下。
- 重启进度也进会话：`预检中/正在重启/失败原因` 写进 `SessionSnapshot.restart`，状态推进不依赖面板是否还开着；关掉面板重启照跑，重开时 `paintRestartProgress` + `applyRestartState` 还原进度并禁用重启按钮。重启链在途或成功后都独占进度区：`running` / `error === null` 时 `paintHostSession` 不铺本体历史行，底部 `notice` 只留给失败原因；成功态的「正在重启…」也只画在 `.dshu-restart-line` 这一条线上，绝不再由 `notice` 画第二遍。
- 重启链在途时按住所有能起新工作的入口：`startBatch`、`runHostUpgrade`、`hostUpgradeDisabled` 都看 `restartRunning`，`setRestartBusy` 同时禁用「全部升级 / 重新检查 / 预发布 / 本体升级」——否则 `POST restart` 可能落在安装中途，留下半装。
- **底栏入口**平时是藏着的：只有确认「有更新」、`busy`、`progress !== null` 或「查询失败（known=false）」才可见；有更新但没有进度时，画面是「细线常驻空环 + 中间上箭头」——环就是圆形底座（`.dshu-ring` 绝对定位叠在箭头上）；箭头只有一条竖线和箭头，没有方形托盘底座；图形按 24×24 画在 28×28 的按钮里，细环 `r=10.4`、线宽 1.5，有进度时线宽加到 2.6；表示「有新版本」的红点在按钮右上角（`top/right:-2px`），只要有进度环就收起；`openPanel` 首屏数据回来之前不向入口 `onState` 报状态（否则「点一下闪一下」）；插件列表还没回来而本体又没有更新时，`emitState` 直接跳过不报；外壳重渲染把注入按钮冲掉时，`MutationObserver` 的补挂要**同步**执行，`settling` 标志防重入；`src/client/index.ts` 每 5 分钟静默复查一次。
- 状态必须跟着座位走：`setEntryState` 把状态记进 `inject.ts` 的 `entryStates`（WeakMap<Document, EntryState>），`mountFooterEntry` 每次把按钮插进座位时立刻 `paintEntry` 重画一次（实测：查询 t≈100ms 完成、按钮 t≈420ms 才落座）；`teardown` 要 `entryStates.delete(doc)`。
- 发布契约：`package.json` 的 `dsh` 段必须带 `manifestVersion: 1` 与 `bundle.patch: ./cordis.patch.yml`。安装器只认这一处——拿不到 `dsh.bundle.patch` 就直接报 not-a-bundle，声明了但路径拼错同样装不上，所以 `check.sh` ③.5 两条都验。产物 `lib/*.js` 必须入库（ADR-0004）。
- 入口三态取自会话：`running` 显示 `percent`（未知时画空环）、`finished` 显示完成环（成功绿 ✓ / 部分失败黄 ! / 全失败红 !）；**成功与部分失败（绿 / 黄）要先点过重启才退**——没重启前升级动作不算完；失败（红）在打开面板确认后退回「空环 + 上箭头」；成功中心是绿色勾（`.dshu-ring-check`），失败是红色感叹号（`.dshu-ring-bang` + 圆点），部分失败用同款感叹号染黄（`#f5a623`）；`data-progress-state`（`running` / `done` / `partial` / `failed`）是环状态的唯一钩子。409「已有一轮升级在进行」不算失败，入口不画红环。
- 本体百分比按服务端真实阶段顺序：`precheck → backup → install → verify → done`，`hostPercent = round((index+1)/5*100)` → 20 / 40 / 60 / 80 / 100；服务端 `upgrade.ts` 从不 emit `restart`，别照直觉补。
- 空闲 / 0% 不画进度弧：给 `.dshu-ring-fill` 加 `hidden`（`display:none`）——`stroke-linecap:round` 会把零长度弧在 12 点方向画成一个圆点。
- 部分失败 = 有成功且有 failed/skipped；全失败 = `succeeded` 为 0（skipped 计入未成功）。`outcome` 由会话收尾时算，入口按它选绿 / 黄 / 红。
- `openPanel` 只对 `outcome === 'failed'` 的结果 `acknowledge`，绿 / 黄不因打开面板变化。

## 维护

- 改了上面提到的任一模块，同批改这张表。
- 表里出现的路径必须真实存在，`check.sh` 会验。
- 与代码冲突时以代码为准，改这份文档，不要改代码迁就它。
