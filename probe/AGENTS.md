[根目录](../AGENTS.md) > **probe**

# AGENTS.md — probe（探针）

## 变更记录 (Changelog)

| 时间 | 变更 | 说明 |
| --- | --- | --- |
| 2026-12-15T14:45:00+08:00 | 用例 10 补 sg-mem 供应商断言 | 用户病例：`memory_edit` 被面板归类到「其他」。根因是 `@dongasai/dsh-sg-mem-client` 的 16 个工具（`memory_*` / `ask` / `skill_*`）注册得比本插件早，register 拦截没捕到，约定表也没这行。约定表新增 `sg-mem-client`（label「简单记忆」）后，`probe.mjs` 248 → **252** 项：`memory_edit` 归 `sg-mem-client` 且 label 正确、`memory_write`/`memory_soul` 同组、`ask` 与 `skill_list` 同组，全部不再是「其他」。 |
| 2026-12-15T14:10:00+08:00 | 新增新宿主对口探针 `modern.mjs` | DSH 0.3.0 移除了 `ToolsService.resolve()` / `schemas()`，主探针仍只覆盖老 API 桩，新增 **29** 项新宿主探针：桩提供 `ctx.tools.getAll()` 与 `agent.ctx.tools.restrict({ allow })`，且 `restrict()` 内部同步发 `tools/change`（照抄宿主顺序，钉住 `restrict → tools/change → syncAdmission` 的重入保护）。断言：agent/created 就装限制（默认档在、可发现档被藏、入口在、allow 不点名 `run_code`）、pre-step 注入 catalog（`source.kind/form/entries`、消息 ID 来自假宿主构造器、目录含被限制藏起的工具与晚注册工具、默认档不进目录）、同 digest 不重投、激活后 allow 立刻变宽、屏蔽名单同时收窄声明与 guard、面板数据 200 且 `admission.installed=true`、关闭自动发现后不注入且入口消失、可发现工具直通。 |
| 2026-12-15T09:30:00+08:00 | 主探针改到 pre-step catalog 目录 | `probe.mjs` 227 → **248** 项：桩新增 `makeCatalogSession` / `makeCatalogAgent` / `runPreStep` / `stepCatalog`（模拟宿主把 decision.messages 追加进会话历史）；用例 2/4/7/8/15/18/19 改写/重写——断言不再注册 system prompt 段落、`inject` 不含 systemPrompt、pre-step 注入 `source = { kind: 'tool-discovery', form: 'catalog', entries, digest, update? }` 的 user/message、正文与 entries 同源、无变化不重投、工具晚注册/策略改档 update、列表清空发空目录、关闭/入口屏蔽什么都不发且不调 schemas、历史同 digest 不重投、压缩后重投、旧 `plugin:tool-discovery` 标记被忽略并补发、预算截断、不同 agent 独立、schemas 抛错失败开放、reject 透传、构造器解析失败只 warn 一次（子进程）；`client.mjs` 144 项文案断言同步为 `catalog` 消耗字段与新文案、tooltip 断言改「不注入目录」；`universe.mjs` 通过 |
| 2026-11-12T23:18:32+08:00 | 初始化 | 由 `init-architect` 技能扫描生成，模块覆盖 3/3 文件 |
| 2026-11-14T01:23:07+08:00 | 新增 `client.mjs` | 浏览器半边 UI 探针（最小 React 桩，38 项断言）；补用例段 14/15 说明；文件覆盖 3/4 → 4/4 |
| 2026-11-14T17:55:00+08:00 | 悬停底色可见性断言 | 38 → 48 项：① 悬停样式必须引用 `--dsw-alias-interactive-bg-*`，且不许出现 `--dsw-alias-bg-layer`；② 从主题包真 CSS（`DSH_THEME_CSS_PATH` / profile resolve / 本仓 node_modules 三路探测）解析 token 实色，断言浅色下悬停色 ≠ 面板底色、且不是纯白——这条直接钉住「浅色主题下 `bg-layer-2` = 纯白 = 悬停看不见」的历史 bug；③ 分组计数药丸底色必须与分组头常态底不同色（原两者同用 `bg-module-platform`，数字糊在分组头里看不见）。为此把 token 抽取正则从「只收 `--dsw-alias-*`」放宽到「收 `--dsw-*`」——`alias` 大量是 `var(--dsw-static-*)` 的别名，只收 alias 会让 `resolveToken` 在第二跳断掉而假失败 |
| 2026-11-21T11:30:24+08:00 | 分组头提示 + 顶部折叠按钮 + 可发现配色断言 | `client.mjs` 48 → 85 项（+37）：三组各挂一枚状态药丸（「全部默认可用 / 全部可发现 / 全部屏蔽」）、tooltip 带组大小与档位、三种语义色 token；行内开关改成混档后提示消失、改回一致后恢复、整组快捷设档实时更新、全局面板同样渲染。前 16 项覆盖状态提示/混档/实时更新/全局面板；后 21 项钉住分组头「本工作区 N」（计数、tooltip、强调色、全局面板不挂）、「全部可发现」深灰底白字（token 名 + 从真主题 CSS 解析亮度：浅色底色 <100、文字 >200）以及顶部「全部收起 / 全部展开」：默认文案、全收起后所有分组头 `aria-expanded=false` 且无工具行、按钮翻转、全展开后恢复四行、只收起一个分组时不误判为全展开、全局面板同样有按钮。五条变异验证均被抓住：提示计算恒 `undefined`、混档判定改 `false`、去掉分组来源提示、改错可发现底色 token、折叠状态误判为全收起 |
| 2026-11-18T12:10:00+08:00 | 新增用例段 17（面板工具全集作用域） | 143 项（+12）：桩 `schemas(agent)` 支持 `agent.scopedTools`，用来模拟「项目 MCP 只挂在某个会话作用域上」。断言带 `sessionId`/`workspacePath` 的工作区视图**只并同一工作区**的活 agent（正反两向都不泄漏 emlog ↔ Bevy 的会话作用域工具）、显式 `workspacePath` 与按 `sessionId` 结论一致、不带参数的全局面板仍是全部活 agent 的并集、不在 `agents.list()` 里的会话按 `sessionId` 也并进来。两条变异验证：删掉 `scoped` 过滤 → 泄漏断言失败；删掉显式 agent 兜底 → list 滞后断言失败 |
| 2026-12-04T18:20:00+08:00 | 用例段 15 整段重写（入口工具可屏蔽） | Host 语义从「`tool_discovery` 钉死默认档」改为「可以是默认可用或屏蔽，永不可发现」，原用例段 14 的断言全部反过来：① 全局 / 工作区 / 插件配置三处 `blocked` 写 `tool_discovery` 现在**真的生效**——`stepDeclarations` 里它必须消失；② guard 同步拒绝（三处一致才算屏蔽）；③ 面板数据面 `bucket === 'blocked'`、`blockedTools` 保留它、`defaultTools` 不再有它、工作区视图 `origin === 'workspace'`；④ 路由 POST 一份含它的屏蔽名单，落盘保留屏蔽且不同时写进默认；⑤ 从没有任何策略写过它时兜底成 `default`（不会掉进可发现），来源如实报 `none`；⑥ 索引工具行永不列它。段号顺延（旧 15 → 14，旧 16 → 16、17 → 17 不变）。`client.mjs` 85 → 83 项：钉死行只读改为「入口工具两档」——断言有「默认可用」「屏蔽」、**没有**「可发现」、挂「入口」说明且 tooltip 讲清原因、不再有「固定」角标。三份探针全绿 |
| 2026-12-05T01:15:00+08:00 | 新增用例段 18（关闭自动发现） | `probe.mjs` 147 → 176 项：声明里 `tool_discovery` 与非默认可用工具都消失、默认可用档不受影响、索引段落整段为空（`''`，不是「列得少」）、guard 三处一致拒绝、数据面 `autoDiscover.enabled/origin` 与行 `origin=auto-discover`、工作区未写时跟随全局、工作区显式开启覆盖全局关闭、插件配置 `autoDiscover:false` 同样生效、写入路由带/不带 `autoDiscover` 两种落盘（不带时沿用磁盘原值）、全局落盘不把屏蔽后的入口写回默认。`client.mjs` 83 → 113 项（用例段 9）：开关文案与说明、点击后角标/提示条、草稿态关闭时档位仍可编辑（磁盘未保存）、数据面关闭时档位与整组开关锁住且 tooltip 解释原因、锁住时点档位不改草稿、保存体带 `autoDiscover:false`、数据面已关闭时的来源文案与「自动发现已关闭」角标（错误色）、关闭态保存不吃合成档位（不把开关造成的屏蔽写进 blocked 名单）。八条变异验证：删索引清空 / 关闭时桶不清 / 写入不沿用磁盘开关 / 面板保存不带开关 / guard 不拦 / 档位不锁 / 保存吃合成档位 / 工作区不覆盖全局 |
| 2026-12-05T03:20:00+08:00 | 发版 v0.3.0（行数口径校正） | 两份探针断言数随 12-04 / 12-05 两次改动落到 176 / 113；「相关文件清单」的**估算**行数（约 680 行）换成实测 `647` 行，与根 `AGENTS.md` 同一份数字对齐 |
| 2026-12-07T21:50:00+08:00 | 用例段 18 改写为「卸载等效」语义 | `probe.mjs` 176 → **182** 项：原断言「关闭后原本可发现的工具也不进声明」整段反过来——现在它们**直通进声明**；新增「连屏蔽名单写过的 `danger_tool` 也直通」（fixture 的 `blocked` 从 `[]` 改成 `['danger_tool']`，否则那条断言是空跑）、「guard 只拦入口工具」「直通行 `origin=none`」「默认档 `origin=none`」「`counts.discoverable=0`」，以及**关闭态 `buildIndex` 根本不调 `ctx.tools.schemas()`**——这条是补 M3 漏网的：原先只断言「索引为空」，但关闭态桶里已无 `discoverable`，索引顺带就空了，去掉提前返回照样通过（假绿），改用 `schemas` 调用计数才钉得住。`client.mjs` 113 → **126** 项：关闭态从「档位按钮 `disabled`」改为「三档开关、状态药丸、整组按钮**整排不渲染**」，新增「每行/分组头挂 `未参与`」「计数行不报三档」「直通行不挂来源角标」三类断言；原来的「锁住时点档位不改草稿」随按钮消失而删除（探针会 TypeError，已换成「不渲染即不可点」）。九条变异验证全部被抓住 |
| 2026-12-07T23:05:00+08:00 | 用例段 10 补「tool_discovery 归本插件供应商」 | `probe.mjs` 182 → **185** 项：新增「id 是 `tool-discovery`」「label 是「工具发现」」「id 不等于 `core`」三条（用户报告它被归进「内核」，根因是约定表缺这一行、只能落 `CORE_TOOLS` 兜底）。`client.mjs` 126 → **132** 项：fixture 把 `tool_discovery` 从 `core` 挪到自己的供应商，内核组补一个 `bash` 以保住「混档后提示消失」断言的组内两项前提，随之把行数断言 4→5（四处）、组数断言 3→4（两处），并新增「归工具发现组」「内核组仍存在」两条。四条变异验证全部被抓住 |
| 2026-12-13T21:20:00+08:00 | 新增用例段 19（上下文注入标记） | `probe.mjs` 185 → **204** 项（+19）：① 造一棵**假宿主依赖树**（`fake-host/node_modules/@deepseek-ai/dsh-llm`，构造器给 id 打 `probe-host-` 前缀）并把 `process.argv[1]` 指进去，让 `createRequire(argv[1])` 那条解析链真的跑一遍——断言最终消息确实来自宿主构造器；② 断言 `source.kind = plugin:tool-discovery` / `source.plugin = tool-discovery` / 不声明 `form` / 正文点明 `<available-tools-index>`（这四条一起钉死历史上「常量未定义 → ReferenceError 被吞 → 永不投」的 bug）；③ 幂等（两个触发点只投一条）；④ 恢复会话历史已有同 kind 不重复投；⑤ 待投队列已有同 kind 不重复投；⑥ 关闭自动发现不投；⑦ 入口工具被屏蔽不投；⑧ 创建时 0 个可发现工具先不投、工具晚注册后由索引兜底补投；⑨ `inject` 抛错不穿透且下一步可重试成功；⑩ 子进程（`spawnSync`，`DSH_HOME` 指向没有 profiles 的空目录）钉住「三条解析锚点全落空 → 不投、不崩、只 warn 一次」。五条变异验证全部被抓住（恢复 `PACKAGE_NAME` / 去掉 `agent/created` 触发 / 失败即占位 / 去掉历史去重 / kind 写错） |
| 2026-12-13T22:20:00+08:00 | 用例段 19 补「正文是索引本体」 | `probe.mjs` 204 → **209** 项：新增「正文列出每个可发现工具（名字 + 一句话说明）」「默认可用档不出现在清单里」「与索引段落逐字同源」「兜底补投那条也带完整清单」「历史里是旧版一句话正文时补投带清单的新正文」五条，直接钉住「只发一句『已注入』」与「有旧标记就永远不再更新」两种退化。去重改成**按正文内容**（`WeakMap<agent, 正文>` + 历史/待投逐条比对），恢复会话用例的 fixture 也跟着带上真实正文。变异验证：正文换回一句话 → 断言炸；去重退回「有标记就跳过」→ 升级补投那条 waitFor 超时 |
| 2026-12-13T23:20:00+08:00 | 用例段 19 改「每会话一次 + 完整清单」 | `probe.mjs` 209 → **214** 项：① 标记带 `source.injectionVersion`；② 工具后注册（正文变了）**不补投**——钉住「每条用户消息都注入」的历史 bug；③ 预算极紧（`indexBudgetChars: 200`）时段落被截断并指向注入条目，标记仍列出全部工具且没有「还有 N 个未列出」；④ 恢复会话按版本判定（旧版无版本号 → 补投一次）。三条变异验证全部被抓住（去掉版本去重 / 完整清单也吃预算 / 去掉尾行提示） |
| 2026-12-13T23:40:00+08:00 | 新增「注入消耗」断言 | `probe.mjs` 214 → **224** 项（用例段 8）：数据面带 `injection`、两段字符与 token 都 > 0、`totalApproxTokens` = 两段之和、预算紧（200）时 `truncated` 且段落列出数 < 完整清单（完整清单 = 全部可发现工具）、关闭自动发现时 `available:false` 且字符为 0。`client.mjs` 132 → **142** 项：工作区/全局面板都渲染消耗行、含「（粗估）」「≈」「已按 indexBudgetChars 截断，段落只列 12/64 个」「合计 ≈3.4k tokens/轮」、tooltip 讲口径、老 Host 无字段不渲染、关闭态如实说「不注入索引」。三条变异验证全部被抓住（完整清单退化成段落 / 老 Host 硬渲染 / token 粗估恒 0） |
| 2026-12-14T00:20:00+08:00 | 用例段 19 / 8 改「清单进 source」 | `probe.mjs` 224 → **227** 项：① 标记正文 < 200 字且不含 `\n- ` 清单行；② `source.discoverable` 含全部可发现档、不含默认档；③ 预算极紧（200）时正文仍短、source 清单仍全量；④ 历史里是「无版本号」或「v1」时补投 v2（两条）；⑤ 消耗口径：`totalApproxTokens` = `section` + `message`，`guiList` 不计入。`client.mjs` 142 → **144** 项：消耗行改成「段落 + 正文 + 完整清单只在 source」，并断言不再出现旧的「完整清单 9.8 KB」。两条变异验证被抓住（清单塞回正文 / source 清单算进合计） |

---

## 模块职责

本仓库的**唯一测试层**。给 Host 半边（`../index.js`）造一个贴近 Cordis 最小面的桩 ctx，
让三档策略、索引段落、`tool_discovery`、屏蔽 guard、两条面板路由、供应商分组、步级准入闸
全部能在**真文件系统**上跑起来，不依赖真实宿主进程。

另有两个**确定性核查脚本**：

- `client.mjs`：给 `client.js` 造一个最小 React 桩，把面板的文案、来源角标、悬停高亮、
  入口工具两档（无「可发现」）、分组档位一致提示、分组来源提示、可发现档配色与顶部折叠按钮变成可回归断言（真 React 装不上——profile 里没有 `react`）；
- `universe.mjs`：用真实工具名快照模拟「所有插件都先于本插件注册」的最坏情形，
  打印面板会看到的供应商分组，看哪些工具还落「其他」。

## 入口与启动

```bash
node probe/probe.mjs      # Host 半边主探针，252 项断言，末尾打印 "probe: 252 项全部通过"
node probe/modern.mjs     # 新宿主（0.3.0+）路径探针，29 项断言，末尾打印 "modern probe: 29 项全部通过"
node probe/client.mjs     # 浏览器半边探针，144 项断言，末尾打印 "client probe: 144 项全部通过"
node probe/universe.mjs   # 分组模拟，打印各供应商分组与「其他」残留
```

无参数、无环境变量要求（`probe.mjs` 自己把 `process.env.DSH_HOME` 指向 `probe/.tmp/home`）。
无第三方依赖（仅 Node 内置 `assert` / `fs` / `path` / `url`）。`client.mjs` 也不需要 `react`——它自带最小桩。

## 对外接口

模块本身不作为库被外部调用，三个脚本都是「直接执行」。内部可复用的构造：

| 符号 | 位置 | 用途 |
| --- | --- | --- |
| `makeCtx(options)` | `probe.mjs` | 桩上下文：`tools` Map、guards、sections、listeners、routes；`options.stepAdmission` 决定是否挂 `tools.resolve`；桩 `schemas(agent)` 会并上 `agent.scopedTools`（模拟会话作用域挂载的项目 MCP） |
| `boot(options)` | `probe.mjs` | `makeCtx` + `apply(ctx, { indexBudgetChars: 2000, summaryChars: 40 })` |
| `assemble(ctx, agent, schemas)` | `probe.mjs` | 手跑 `system-prompt/assemble` 瀑布链 |
| `stepDeclarations(ctx, agent)` | `probe.mjs` | **模拟宿主 0.2.2 preStep**：先 assemble，再取 `tools.resolve().view(agent)` 的键 |
| `emit(ctx, event, payload)` | `probe.mjs` | 触发 `agent/created` / `agent/disposed` |
| `schemasOf(ctx)` | `probe.mjs` | 桩注册表的模型侧 schema 表（`schemas(undefined)`） |
| `callRoute(route, method, url, body)` | `probe.mjs` | 打桩 HTTP 路由（async iterator 请求体 + 假 res） |
| `check(ok, label)` | `probe.mjs` | `assert.ok` + 计数 |
| `ctx.inject(deps, callback)` | `probe.mjs` | 桩的可选依赖注入：仅当 `options[dep]` 存在才回调，async 回调收进 `__.injects` 由 `settleInjects(ctx)` 等待 |
| `settleInjects(ctx)` | `probe.mjs` | `Promise.all(ctx.__.injects)`，让 async 注入回调落地 |
| `makeProjectionService()` / `makeSession(cwd)` | `probe.mjs` 用例 13 | 最小 session-projection 桩与可 append 事件的桩会话 |
| `makeCtx(tools)` / `universe()` | `universe.mjs` | 只给面板路由的最小上下文 / 快照+缺省内核工具去重 |

## 测试覆盖（`probe.mjs` 的 19 个用例段）

| # | 段 | 覆盖点 |
| --- | --- | --- |
| 1 | 默认档过滤 | 默认档保留、`tool_discovery` 恒保留、可发现档被删、插件工具进可发现档 |
| 2 | 目录注入（pre-step） | 不注册 system prompt 段落、`inject` 无 systemPrompt、pre-step 注入 `form: catalog` 的 user/message、entries 带名字+摘要、正文 `<available_tools>` 与 entries 同源、宿主 createUserMessage 构造 |
| 3 | `tool_discovery` 检索与激活 | 名字片段命中、中文意图命中（按说明）、激活回执、激活后进声明、激活只作用于本会话、未命中 `Not found` |
| 4 | 屏蔽闸 | 工作区屏蔽摘掉默认档工具、guard 拒/放、屏蔽不进索引 |
| 5 | 工作区覆盖默认档 | 工作区 `default` 把工具提为默认 |
| 6 | 全局文件覆盖插件配置 | `global.json` 的 `defaultTools`/`blockedTools` 生效、保留名不受屏蔽、guard 同步 |
| 7 | 目录预算截断 | 预算不够给「还有 N 个未列出」且 entries 只记实际列出的条目、极小时退成「列不下」计数提示（不静默丢弃） |
| 8 | 面板路由 | 两条路由注册、数据路由可用并带工作区列表、**注入消耗粗估**（`section` + `message` 进模型、`guiList` 只给 GUI 且不计入合计、预算紧时段落截断而 source 清单全量、关闭态为 0）、写入落盘内容正确、非法 scope 400 |
| 9 | 无 agent 全局视图 | `workspacePath === null` |
| 10 | 来源自动感知 | `tool-*`→内核、约定表优先、MCP 按服务器、未捕获→其他、`tool_discovery` 归本插件供应商「工具发现」（不混内核）、内核集合兜底、**先注册后挂钩**的 gitea/qb_/sg-mem/teams/web-search-free 防回归 |
| 11 | 步级准入闸（0.2.2） | 放行默认档、挡可发现、只放默认+保留名（`length === 3`）、注册表不收窄、激活后下一步进声明、跨会话隔离 |
| 12 | 准入闸 × 屏蔽 / 子代理 / 降级 | 屏蔽的默认档不进声明、`agent/created` 首步前即收窄、`dispose` 后失败开放、面板报 `installed:true`、全新会话首次 `resolve` 即收窄、老宿主退回瀑布且报 `installed:false` |
| 13 | 激活持久化（session projection） | 有成对断言：`sessionProjections` 在场时 `inject` 回调执行并注册 unit、激活输出带全量 `activated`、`presentationMeta` 打标签且查询类调用投影空名单、fold 从 `tool/result.meta` 还原、无关事件返回同引用、**新进程（内存空）靠日志 fold 仍让工具进声明**、无服务时 `inject` 挂起且退回纯内存 |
| 14 | 档位来源角标（origin） | 全局 / 本工作区 / 会话 / none 四种来源各一条，并验证 origin 与 bucket 逐条自洽 |
| 15 | 入口工具语义（可屏蔽，永不「可发现」） | 全局 / 工作区 / 插件配置三处 blocked 都真的让 `tool_discovery` 从声明里消失、guard 同步拒绝、面板数据面 `bucket=blocked` 且 `origin=workspace`、落盘保留屏蔽且不同时留默认、索引工具行不列它、没被任何层写过时兜底成默认可用 |
| 16 | 名单新鲜度（默认可用的真含义） | 「策略晚落盘」：`agent/created` 之后才写工作区策略，下一次 `resolve` 就按新策略算（不吃旧名单）；「注册晚到」：`resolve` 之后才注册的工具，在**同一个** toolSet 的 `view()` 里就可见；`tools/change` 要刷新到 `agents.list()` 里的每个 agent；`list()` 抛异常时失败开放；`dispose` 过的 agent 不因 `tools/change` 被重新收窄 |
| 17 | 面板工具全集作用域 | 工作区视图只并同工作区的活 agent（跨工作区会话作用域工具双向不泄漏）、显式 `workspacePath` 同结论、全局面板仍并全部活 agent、`list()` 滞后的会话按 `sessionId` 也并进来 |
| 18 | 关闭自动发现（总开关，**卸载等效**） | 关掉后**所有工具（含此前屏蔽名单里的）都直通进声明**、只有 `tool_discovery` 自己消失、索引段落整段为空**且不枚举工具表**（用 `schemas` 调用计数钉住）、guard 只拦入口工具、数据面开关状态与来源、直通行 `origin=none`、`counts.discoverable=0`、工作区跟随/覆盖全局、插件配置关闭、写入路由带与不带 `autoDiscover` 的落盘语义 |
| 19 | 可发现工具目录注入（pre-step） | 首步注入 `form: catalog` 的 `user/message`（正文 + entries 同源）；无变化不重投；工具晚注册/策略改档发 `update: true`；列表清空发空目录；关闭自动发现/入口屏蔽什么都不发且不调 schemas；恢复会话同 digest 不重投；压缩移出可见面后重投；旧 `plugin:tool-discovery` 消息被忽略并补发 catalog；预算截断 entries 与正文一致；不同 agent 独立；schemas 抛错失败开放；reject 透传；构造器解析失败只 warn 一次（子进程） |

`probe.mjs` 的 `TOOLS` 假表：`read` / `bash` / `web_search` / `mcp__mail__send` / `danger_tool`。

目录注入用例的桩 session 需实现 `seq` / `eventAt()` / `surface.nodes` / `appendMessage()` / `hideNode()`（`makeCatalogSession`），用以模拟宿主的会话历史落日志与压缩。

## 关键依赖与配置

| 文件 | 作用 |
| --- | --- |
| `probe/universe-tools.json` | 真实工具名快照（109 个，取自会话 `<available-tools-index>` 与各插件源码核实过的注册名）。新增插件工具时往这里补名字 |
| `probe/.tmp/` | 每次运行前 `rmSync` 清空并重建；`DSH_HOME` 指向 `probe/.tmp/home`；已在 `.gitignore` |

`universe.mjs` 的 `universe()` 会把快照与 12 个缺省内核工具合并去重，避免快照漏项。

## 数据模型

无持久数据。运行期只写 `probe/.tmp/` 下的：

- `home/tool-discovery/global.json`（用例 6 写、用例 7 删、用例 18 反复写删）
- `ws-auto-off/`、`ws-auto-open/`、`ws-auto-route/` 的 `.dsh/tool-policy.json`（用例 18；段尾自行清理）
- `ws-block/.dsh/tool-policy.json`、`ws-default/.dsh/tool-policy.json`、`ws-step-block/.dsh/tool-policy.json`
- `ws-route/.dsh/tool-policy.json`（用例 8 由路由写入）

激活持久化用例（13）**不写磁盘**：projection 状态存在桩会话的事件数组里，随进程消失——
真实环境由宿主把 `tool/result.meta` 落进会话日志。

## 常见问题 (FAQ)

### 探针绿但线上某工具还是不可见

桩 ctx 是简化面。线上还有第二个准入闸（`dsh-tool-activator` 也包 `ToolsService.resolve`），
叠加后模型侧收敛为**交集**（不是「先装的赢」）；桩里只有一个插件，测不到这层叠加。
完整机制与本机现状见根 `AGENTS.md` 的 FAQ 与 [`../docs/vs-tool-activator.md`](../docs/vs-tool-activator.md)。

### 改悬停/配色类样式时，为什么探针能测到「看不见」

桩不渲染真实 DOM，但 `client.mjs` 会读**主题包的真实 CSS** 把 token 解析成实色：
浅色主题下 `--dsw-alias-bg-layer-1/2/3` 全是 `rgb(255,255,255)`，与面板底色相同——
写成悬停底色等于没画（2026-11-14 用户报「悬停无效果」的根因）。
所以样式相关断言是「token 族 + 实色对比」两条，而不是只看 style 对象里有没有 background。

> 抽 token 时正则要覆盖 `--dsw-*` 全族，不能只收 `--dsw-alias-*`：大量 alias 的值是
> `var(--dsw-static-*)` 别名，只收 alias 会让递归解析在第二跳拿到 `undefined`，断言假失败。

### 改了 `client.js` 之后跑什么

`node probe/client.mjs`。它用最小 React 桩（`useState` setter 同步落值）渲染面板，
断言三档文案、来源角标（含全局面板不挂）、悬停事件接线与样式切换、入口工具两档（有「屏蔽」无「可发现」）、分组档位一致提示（含混档消失与实时更新）、分组来源提示、可发现档深灰底白字（真主题实色亮度）、顶部全部收起/展开按钮的状态翻转与行渲染。

桩不跑真实 DOM，所以**视觉层**（底色深浅、`.12s` 过渡、sticky 分组头）仍只能 GUI 肉眼验。

### 改了 `VENDOR_RULES` 之后要看哪个

跑 `node probe/universe.mjs` 看「其他」组是否收敛；再在 `probe.mjs` 用例 10 补一条防回归断言
（这个用例段专门防「同一供应商被拆组」与「不同供应商被混组」两类历史 bug）。

### 桩里的 `tools.resolve` 为什么要有 `scope !== agent → 空 Map`

照抄宿主语义：`toolSet.view(scope)` 只有在 `scope === agent` 且未 dispose 时才返回内容。
不这么写，`stepDeclarations` 就测不出真实漏入口，用例 11/12 会假绿。

### 为什么用例 7 要先删 `global.json`

用例 6 写进去的全局文件会覆盖后续 `apply()` 的 `indexBudgetChars`，不删会让预算截断断言失真。
用例段之间的文件依赖是显式的，改顺序时必须看这些 `rmSync`/`writeFileSync`。

## 相关文件清单

- `probe/probe.mjs` — Host 半边主探针（1626 行，252 项断言，19 个用例段）
- `probe/client.mjs` — 浏览器半边探针（最小 React 桩，743 行 / 144 项断言）
- `probe/universe.mjs` — 工具全集分组模拟（86 行）
- `probe/universe-tools.json` — 工具名快照（109 项）
- `probe/.tmp/` — 运行期临时产物（忽略，不提交）
