# AGENTS.md — 工具发现（@dongasai/dsh-tool-discovery）

## 变更记录 (Changelog)

| 时间 | 变更 | 说明 |
| --- | --- | --- |
| 2026-11-12T23:18:32+08:00 | 初始化 | 由 `init-architect` 技能全仓扫描生成；模块覆盖 2/2（根 + probe），已读源文件 12/12（忽略 4 个 `probe/.tmp` 探针临时产物） |
| 2026-11-13T12:55:08+08:00 | 修正 + 新增比对文档 | ① 「双闸叠加 = 先装的赢」纠正为「外层作用于内层结果，模型侧收敛为交集」（已用桩 `/tmp/twogate4.mjs` 逐字复刻两侧源码复现）；② 新增 `docs/vs-tool-activator.md` 完整比对；③ 记录 profile 现状（activator 已摘除、discovery（本仓）在装）与 `tool_discovery` 硬约束 |
| 2026-11-13T14:54:20+08:00 | `tool_find` → `tool_discovery` | 工具名与常量 `TOOL_FIND` → `TOOL_DISCOVERY` 全仓同步（index.js / cordis.patch.yml / package.json / 探针 / 四份文档，共 81 处引用）；默认档、`RESERVED`、`CORE_TOOLS`、索引提示文案一并更新；探针 80 项仍全通过，`universe.mjs` 「其他」组无残留 |
| 2026-11-14T00:37:15+08:00 | 激活持久化 | 激活集合挂上 session projection（key `tool-discovery:activation`，stateVersion 1，host-only）；落日志载体是 `tool_discovery` 自己的 `tool/result.meta`（`presentationMeta` 投影**全量**名单，满足宿主「状态事件必须带完整状态」硬规则）；`sessionProjections` 走 `ctx.inject` 可选依赖（缺席时退化成进程内 Map）；探针 92 项（+12 条持久化断言，含「新进程靠日志 fold 还原」与三条变异验证） |
| 2026-11-14T00:47:18+08:00 | `tool_discovery` 钉死默认档 | 新增常量 `PINNED`（当前只有 `tool_discovery`）：① 写侧 `pinReservedTools` 在归一化策略时把它从屏蔽名单摘掉、塞进默认名单，面板数据面与落盘一致；② 读侧三处 `bucketOf` 首句判 `PINNED`；③ `client.js` 同步 `PINNED`，该行渲染成 `固定 · 默认`、三档开关不可点、整组批量设档跳过它；探针 +14 项（106 项，含全局/工作区/插件配置三处 blocked 与面板写入落盘的钉子验证） |
| 2026-11-14T01:07:47+08:00 | 档位语义化 + 来源角标 | ① 面板三档文案改为「默认可用 / 可发现 / 屏蔽」，每档带 tooltip 说明模型侧效果；② Host 新增 `originOf()`（三处 policy 视图各一份，判定顺序与 `bucketOf` 逐条对齐），数据面每行多 `origin` 字段；③ 工作区面板每行挂来源角标（本工作区 / 继承全局 / 固定 / 会话），`own` 单独配色；探针 +12 项（118 项，含 origin↔bucket 自洽与两条变异验证） |
| 2026-11-14T01:23:07+08:00 | 面板悬停高亮 + 客户端探针 | ① 工具行与供应商分组头都加鼠标悬停高亮（单值 `hover` 状态，保证同一时刻只高亮一个；带 `.12s` 过渡）；② 新增 `probe/client.mjs`（38 项断言，最小 React 桩把文案/角标/悬停/钉死行只读变成可回归断言），四条变异验证全部被抓住 |
| 2026-11-14T17:55:00+08:00 | 修「悬停无效果」 | **根因**：悬停底色用了 `--dsw-alias-bg-layer-2`，这组 token 在浅色主题下 1/2/3 全解析成纯白 `rgb(255,255,255)`，与面板底色一模一样——线上实测悬停行 `background` 确实写进去了，但合成结果与底色相同，肉眼等于没画。深色主题只因底色是 `#151517` 才勉强可见。**修法**：行 `rowHover`、分组头 `groupHeadHover` 改用 `--dsw-alias-interactive-bg-hover-accent`（浅 `rgba(38,49,72,.14)` / 深 `rgba(255,255,255,.24)`，半透明叠加），分组头常态底改用 `--dsw-alias-bg-module-platform`（浅 `#f5f6f7` / 深 `#353638`）；顺带清掉三处引用不存在 token 的样式（`--dsw-alias-label-error` / `--dsw-alias-state-success` 不存在 → `state-error-primary` / `state-success-primary`），`originOwn` 改 `state-business-primary`，`segOn`/主按钮改交互态 token。**回归防线**：`probe/client.mjs` 38 → 48 项，新增三组断言：① 悬停底色必须是 interactive token、不许回退 bg-layer；② 从主题包真 CSS 解析 token，断言浅色下悬停色 ≠ 面板底色且非纯白；③ 分组计数药丸底色必须与分组头常态底不同色（原来同用 `bg-module-platform` 会让数字糊在里面，一并改 `interactive-bg-active`） |
| 2026-11-14T18:20:00+08:00 | 修「tool_discovery 调用报 invalid output」 | **根因**：`output.presentationMeta` 在查询类调用时返回 `undefined`，而宿主管线（`dsh-tools` 0.2.2 的 `createSuccessResult`）对投影结果无条件做 lossless 快照（`snapshotJsonValue`），`undefined` 不在合法 JSON 集合里 → 直接抛 `tool "<name>" returned invalid output: output.presentationMeta returned non-lossless JSON`，**整次工具调用变成无效输出**（激活类调用反而正常，因为那时返回的是对象）。**修法**：`presentationMeta` 永远返回合法 JSON——查询类返回 `{ tag, tools: [] }` 空名单，`foldActivationEvent` 见到空名单按「无变化」处理，持久化语义不变。**回归防线**：`probe/probe.mjs` +2 项（120 项），新增「查询类调用也返回投影对象（不得返回 undefined）」与「查询类投影可 JSON 往返」两条断言 |
| 2026-11-18T03:20:00+08:00 | 修「默认可用却不默认可用」+ 档位改称「默认可用」 | **用户报告**：工作区里明明标了默认可见，新会话第一步却看不到（`gitea_issue_*` 七个尤其明显，第二步才出现）。**根因两条**：① 准入名单只在 `agent/created` / `system-prompt/assemble` 时算，闸门里只有「第一次还没有名单」才现算——会话建好 23 秒后工作区策略才落盘时，第一步吃的是空策略算出的旧名单（实测 `request/header` 只带 12 个全局默认工具，7 个 gitea 全部缺席，第二步 `reason=change` 才补上）；② 名单在 `resolve()` 时被闭包捕获，之后注册的工具当轮读不到。**修法**：闸门改成**每次 `resolve` 都按当前策略现算**（失败开放 `catch` 后沿用上一轮），名单改在 `view()` 里现读而不是闭包捕获，并新增 `ctx.on('tools/change')` 监听把名单刷新到 `ctx.agents.list()` 的每个活 agent（跳过已 `forget` 的）。**同时**按用户要求把三档文案「默认可见」统一改称「默认可用」（`client.js` 12 处、`README.md` 3 处、`AGENTS.md` 5 处、两份探针断言）。**回归防线**：`probe/probe.mjs` 新增用例段 16（131 项），钉住「策略晚落盘」「注册晚到」「通知覆盖多个 agent」「`list()` 抛异常失败开放」「dispose 后不再收窄」五条路径 |
| 2026-11-21T11:30:24+08:00 | 分组头提示 + 顶部折叠按钮 + 可发现配色 | 用户要求「分组内工具都是同一个可见状态时，给分组一个『默认可见』这样的提示」。在 `client.js` 分组头计数药丸后新增状态药丸：整组档位一致时显示「全部默认可用 / 全部可发现 / 全部屏蔽」（文案取 `BUCKETS` 展示名，沿用 11-18 已改称的「默认可用」），按语义色上色（默认可用成功色、屏蔽错误色；可发现按用户追加要求改深灰底白字）；混档与空组不挂，并补了分组头「本工作区 N」来源提示；顶部另加「全部收起 / 全部展开」按钮一键切换当前可见分组。**按草稿算**（`draft[name] ?? tool.bucket`），点行内开关或整组快捷设档后提示立刻更新，所见即所得。**回归防线**：`probe/client.mjs` 48 → 85 项（+37）：前 16 项覆盖三组合一挂、tooltip 带组大小、三种语义色、混档消失、改回一致恢复、整组设档实时更新、全局面板同样渲染；随后追加 21 项：①「本工作区 N」也挂分组头（按 `origin === workspace` 计数，全局面板不挂，沿用强调色与 tooltip）；②「全部可发现」按用户要求改**深灰底白字**——`--dsw-alias-brand-primary-invert` + `--dsw-alias-label-primary-foreground` 反转色对（主题包实测：浅色 #0f1115/#fff、深色 #f9fafb/#0f1115），探针按真实主题 CSS 解析亮度断言深灰(<100)+白字(>200)；③顶部「全部收起 / 全部展开」按钮的状态翻转与行渲染。五条变异验证均被抓住（提示计算恒 undefined / 混档判定改 false / 去掉分组来源提示 / 改错可发现底色 token / 折叠状态误判为全收起） |
| 2026-11-18T12:10:00+08:00 | 修「别人的 MCP 工具窜进本工作区面板」 | **用户报告**：BevyRtsDemo 工作区的面板里冒出一整排 `mcp__emlog__*`（那是 `/data/dongasai/emlogcl` 的项目 MCP，由 `@dongasai/dsh-project-mcp` 挂在该项目**会话作用域**上）。**根因**：`GET /tool-discovery/data` 的工具全集一律并「**所有**活 agent 的可见表」（`d591d20` 引入，本意是让 agent preset 的文件工具能被编辑到），于是 A 项目会话作用域里的 MCP 工具被并进 B 工作区的面板，还挂着「继承全局」角标——那工具在 B 会话里根本不存在，改档位只是写进一个永不适用的名单。**修法**：数据面按视图分作用域——**不带参数的全局面板仍并全部活 agent**（保住原设计意图），**带 `sessionId` 或 `workspacePath` 的工作区视图只并同一工作区的活 agent**；同工作区判定复用 `workspacePathOf`（与面板解析目标工作区同一套逻辑，会话 cwd 是子目录、登记表一对多时都不会漏算），并额外无条件并上显式 `sessionId` 对应的 agent（`agents.list()` 滞后时也不漏）。**回归防线**：`probe/probe.mjs` 新增用例段 17（143 项，桩 `schemas(agent)` 支持 `agent.scopedTools` 模拟会话作用域 MCP），钉住「跨工作区不泄漏（正反两向）」「显式 workspacePath 结论一致」「全局面板仍是并集」「不在 list() 里的会话也并进来」四条，另跑两条变异验证（去掉 `scoped` 过滤 → 泄漏断言炸；去掉显式 agent 兜底 → list 滞后断言炸） |

---

## 项目愿景

把「模型默认能看到并直接调用哪些工具」变成一份**可管理的策略**。宿主原本把全部工具塞进模型声明，
本插件把工具面收成三档：默认可用（完整 schema 进声明）/ 可发现（只在提示词索引留一行）/ 屏蔽（不注入提示词），
再由 `tool_discovery` 让模型按需把可发现工具激活进本会话声明——和 skill 的渐进披露同一套路数，
把常驻提示词的体积从「全部工具的完整 schema」压到「一档常用 + 一份一行摘要的索引」。

**与近邻插件的分工**

| 插件 | 机制 | 配置作用域 |
| --- | --- | --- |
| `@dongasai/dsh-tool-discovery`（本仓） | 先把工具管成三档（默认/可发现/屏蔽），再按意图检索激活 | 全局 + 工作区两层，可落盘 |
| `dsh-tool-activator` | 延迟声明 + 先声明后激活，用户确认 | profile 全局一份 |
| `@dongasai/dsh-tools-viewer` | 只读查看工具面 | 无 |

两者都包 `ToolsService.resolve`，同时开启会让工具面收敛成**交集**（不是「先装的赢」）；profile 当前
**只装了 discovery（本仓）**，activator 已于 2026-11-13 从 profile 摘除（`cordis.patch.yml` 里还留两段孤儿配置）。
详见 [docs/vs-tool-activator.md](docs/vs-tool-activator.md)。

> **硬约束**：`tool_discovery` 必须始终可见可调。activator 在 `filter` 与 `defer` 两种模式下
> 都会让 `tool_discovery` 拿不到 schema，因此**不能与 activator 同时启用**。

---

## 架构总览

一个 npm bundle 两半，**进程/浏览器两侧各一份，互不 import**：

```
                      cordis.patch.yml (insert 一行 tool-discovery)
                                   |
        +--------------------------+--------------------------+
        |                                                     |
  Host 半边 index.js                                 浏览器半边 client.js
  (Node 进程, 重启 dsh web 生效)                      (Web GUI, 刷新页面生效)
        |                                                     |
        |-- 策略三层 + 索引段落 + guard                        |-- 右侧栏页签 tool-discovery-workspace
        |-- tool_discovery 注册与激活                          |-- 左侧栏面板 tool-discovery-global
        |-- 步级准入闸 installAdmissionGating                 |-- fetch /tool-discovery/data
        +-- 面板路由 GET /tool-discovery/data                +-- fetch /tool-discovery/policy
            POST /tool-discovery/policy
                                   |
                             probe/ 探针（桩 ctx + 真文件系统）
```

**关键设计约束（读代码核实，2026-11-12）**

1. **视图过滤必须走步级准入**。宿主 0.2.2 起 `SystemPrompt.assemble` 由宿主自己拼 `tools`
   （`return { ...transformed, tools }`），瀑布里改 `assembly.tools` 会被覆盖；
   有效面是 agent-loop preStep 顺序 `tools.resolve() → systemPrompt.assemble()`，
   声明最终来自 `toolSet.view(agent)`。因此 `installAdmissionGating` 包住 `ToolsService.resolve`。
   老宿主（≤0.2.1）没有 `resolve`，退回 `system-prompt/assemble` 瀑布，面板用 `admission.installed:false` 报降级。
2. **只收窄准入，不动注册表**。`ctx.tools.schemas()`、面板、其他读者看到的仍是完整工具面。
3. **失败开放**。组装瀑布、guard、索引段落、闸门任一处算不出来都保持原样——宁可多给工具也不让一轮请求失败。
4. **策略读取同步**。guard 是同步函数，策略文件按 `(mtimeMs, size)` 缓存后用 `readFileSync` 读。
5. **CLIENT 半边包在 IIFE、不 import Harness 包**。宿主把所有 client bundle 拼成一个 classic script，
   顶层同名 `const` 会连带整条 combo 挂掉。

---

## 模块结构图

```mermaid
graph TD
    A["(根) dsh_tool_discovery"] --> B["Host 半边<br/>index.js"]
    A --> C["浏览器半边<br/>client.js"]
    A --> D["probe/ 探针"]
    A --> E["bundle 配置<br/>cordis.patch.yml · package.json"]
    A --> F["项目 MCP 声明<br/>.mcp.json"]

    click B "./AGENTS.md#host-半边-indexjs" "Host 半边说明"
    click C "./AGENTS.md#浏览器半边-clientjs" "浏览器半边说明"
    click D "./probe/AGENTS.md" "查看 probe 模块文档"
```

（本仓是单模块 bundle：Host/client 两半与配置都在根目录，只有 `probe/` 有独立目录，故只给 `probe/` 写模块级文档。）

---

## 模块索引

| 路径 | 语言 | 职责 | 入口 | 测试 | 配置文件 |
| --- | --- | --- | --- | --- | --- |
| `index.js` | JS (ESM) | Host 半边：三档策略、索引段落、guard、`tool_discovery`、步级准入闸、两条面板路由 | `export function apply(ctx, config)` | `probe/probe.mjs` 覆盖 | `cordis.patch.yml` 的 `config` |
| `client.js` | JS（IIFE + `__ModuleLoader__.load`） | 浏览器半边：右侧栏工作区页签 + 左侧栏全局面板，按供应商分组展示与改档 | `factory(require)` 返回 `{ name, inject, apply }` | `probe/client.mjs`（React 桩） | 无 |
| `probe/` | JS (ESM) | 探针：桩 ctx + 真文件系统跑全部闸与路由；另有真实工具全集分组模拟与客户端 React 桩 | `probe/probe.mjs`、`probe/client.mjs`、`probe/universe.mjs` | 自身即测试 | `probe/universe-tools.json` 快照 |
| `cordis.patch.yml` | YAML | bundle patch：insert 插件行 + 默认配置 | — | — | 自身 |
| `package.json` | JSON | bundle 元数据：`files`、`dsh.bundle.patch`、`dsh.client`（`platform: web`、`inject: @deepseek-ai/dsh-client-ui-sidebar-right`） | — | — | 自身 |
| `.mcp.json` | JSON | 项目级 MCP 服务器（仅 `qbittorrent`，由 `@dongasai/dsh-project-mcp` bundle 读取；**与本插件功能无关**） | — | — | 自身 |

---

## Host 半边（index.js）

### 入口与启动

`apply(ctx, config)`。`inject` 声明六个硬依赖：`tools` / `systemPrompt` / `agents` / `webServer` / `connection` / `workspaceRegistry`。
加载顺序对分组有影响：本插件之外的插件若**早于**本插件 `apply()`，`register` 拦截捕不到它们的工具（靠 `VENDOR_RULES` 兜）。

### 对外接口

| 面 | 用途 |
| --- | --- |
| `tool_discovery` 工具 | `{ query, name, activate, limit }`；`activate:true` 把命中工具加进本会话声明 |
| `GET /tool-discovery/data[?sessionId=|?workspacePath=]` | 面板读：工具全集 + 每工具档位 + 来源分组 + 两层策略原文 + `admission.installed`。**工具全集按视图分作用域**：不带参数（全局面板）= 全局视图 ∪ 所有活 agent；带 `sessionId` / `workspacePath`（工作区面板）= 全局视图 ∪ **同一工作区**的活 agent ∪ 显式那个 agent |
| `POST /tool-discovery/policy` | 面板写：`{ scope: 'global'\|'workspace', workspacePath?, value }`，原子落盘 |
| `systemPrompt` 段落 `tool-discovery:index` | 可发现工具的一行索引（`order = TOOLS_SDK 前 1`） |
| `ctx.tools.guard()` | 只拦屏蔽档 |

两条路由都先过 `ctx.connection.requestRejection(req)`，不可信来源直接 403。

### 策略三层

```
屏蔽  = 全局 blockedTools ∪ 工作区 blocked        （不注入提示词；工作区只能加，不能解）
默认可用 = 会话激活 ∪ 工作区 default ∪ 全局 defaultTools
其余  = 可发现（discoverable）
保留名 RESERVED = { tool_discovery, run_code }    （永不进过滤；run_code 是 PTC 传输层）
```

**钉死（`PINNED`）**：`tool_discovery` 档位被固定为 `default`，**不允许改可见度**。它和 `RESERVED` 是两件事：
`RESERVED` 是「不进索引、恒进准入」（把工具从可发现档挪走），`PINNED` 是「档位表达式本身被改写」，连屏蔽都拦不住。
两道防线缺一不可：

| 防线 | 位置 | 作用 |
| --- | --- | --- |
| 写侧 | `pinReservedTools`（`normalizeGlobal` / `normalizeWorkspace` 里调） | 从 blocked 摘掉、补进 default —— 面板显示 = 生效结果，磁盘不留脏记录 |
| 读侧 | 三处 `bucketOf` 首句 `if (PINNED.has(toolName)) return 'default'` | 就算某条策略路径绕过归一化，档位结论也不变 |

面板侧（`client.js`）有同名常量，该行渲染成 `固定 · 默认` 只读标记，三档开关与整组批量设档都跳过它。
**新增钉死工具必须同步 `index.js` 与 `client.js` 的 `PINNED`**。

**档位来源（`originOf`）**：三处 policy 视图（`policyFor` / `policyForGlobal` / `policyForAgentOrPath`）都提供
`originOf(toolName) → 'pinned' | 'workspace' | 'session' | 'global' | 'none'`，数据面每行带 `origin`。
工作区面板据此挂角标（`本工作区` / `继承全局` / `固定` / `会话`）。

> **硬约束**：`originOf` 的判定顺序必须与 `bucketOf` **逐条对齐**——档位怎么算出来，来源就怎么报。
> 两者错位会出现「面板显示本工作区设置、实际生效的是全局屏蔽」这种误导（探针有用例专门钉这条）。

全局策略两份来源：插件配置（`cordis.patch.yml` 的 `config`）打底，
`$DSH_HOME/tool-discovery/global.json`（面板写入）覆盖它。工作区策略读 `<workspace>/.dsh/tool-policy.json`。
工作区靠会话 `header.cwd` 解析，`workspaceRegistry.list()` 只做校验兜底；没有会话时只看全局层。

### 数据模型（磁盘）

| 文件 | 结构 |
| --- | --- |
| `$DSH_HOME/tool-discovery/global.json` | `{ defaultTools: string[], blockedTools: string[], indexBudgetChars, summaryChars }` |
| `<workspace>/.dsh/tool-policy.json` | `{ default: string[], blocked: string[], indexBudgetChars?, summaryChars? }`（只存增量） |

写入走 `writeJsonAtomic`（临时文件 + `rename`），避免读到半个文件；写后作废 `(mtime,size)` 缓存戳。

### 工具来源自动感知（面板供应商分组）

Host 工具注册表**不记录 owner**（与 dsh-tools-viewer 落地时核实一致）。识别四层，命中即止：

1. MCP 命名规则 `mcp__server__tool` → `MCP · <server>`；
2. `VENDOR_RULES` 约定表（精确名 / 前缀）——**优先于**拦截；
3. `register` 拦截捕获的调用方 `ctx.fiber.name`（兜住约定表没收录的新插件）；
4. `CORE_TOOLS` 兜底 → 其余落「其他」。

> **约定表 id 与拦截路径必须逐字一致**：约定表 id 用真实 bundle id（如 `web-search-free`），
> 拦截捕获的插件名经 `prettifyName`（去 `@scope/`、去 `dsh-` 前缀）归一到同一形态。
> 两路径产出不同 id 会把同一供应商的工具拆成两组——这就是历史 bug
> （旧的 `search` 族把 `web` 与 `web-search-free` 混组，且与 `plugin:*` 异形）。
> 新增插件时在 `VENDOR_RULES` 补一行，并同步 client 半边的 `VENDOR_ORDER`。

### 步级准入闸（installAdmissionGating）

沿原型链找 `tools.resolve` 的定义点并打补丁；返回 `{ installed, setAllowed, setResolver, forget, isRetired, restore }`。

- `setResolver` 惰性现算，而且**每一次 `resolve` 都现算**（不再只在「第一次还没有名单」时算）：
  宿主 `resolve` 先于 `assemble` 跑，声明由这一层定死；名单要是隔夜的就直接漏到模型侧；
- 名单在 `view()` 里现读 `allowed`，不在 `resolve()` 时闭包捕获——`buildRequest` 取 `view()` 的时机晚于注册，
  这期间新注册的工具该当轮可见；
- `ctx.on('tools/change')` 把名单刷新到 `ctx.agents.list()` 的每个活 agent（已 `forget` 的跳过），
  `list()` 抛异常时整条监听失败开放跳过；
- 没有对应 `resolve` 时返回 `installed: false` 的空闸，插件退回瀑布路径；
- `agent/created` 时先装闸（子代理 / teammate 第一步即收窄）；`agent/disposed` 时 `forget` 并**保持不再收窄**（失败开放）；
- 名单每次从策略现算，不做「只增不减」兜底：面板改成屏蔽后下一步即生效，已激活的靠 `activations` 记住。

> **为什么必须每步现算**（2026-11-17 线上事故）：会话 23:28:26 创建并触发 `agent/created`，工作区策略
> 23:28:49 才落盘，第一步 23:29:40 的 `request/header` 只带 12 个全局默认工具——工作区里写着 `default` 的
> 7 个 `gitea_issue_*` 全部缺席，到第二步 `reason=change` 才补进来。同一事故还有第二个表现：
> 某些会话第一步的索引里列着工具、声明里却没有（索引按实时注册表算，声明按旧名单裁）。
> 修法就是上面三条：每步现算 + `view()` 现读 + `tools/change` 补刷。**注意能力边界**：某个插件的
> `apply()` 还没跑完、工具尚未 `register` 时，任何策略都不可能把它列进声明——「默认可用」保证的是
> 「工具存在的那一刻起的第一步就可用」，而不是「插件还没加载就能用」。

### 激活持久化（session projection）

会话级激活挂在一个 **session projection** 上，key `tool-discovery:activation`、`stateVersion: 1`、
host-only（不声明 `wire`，面板不该看到激活历史）：

| 环节 | 做法 |
| --- | --- |
| 注册 | `ctx.inject(['sessionProjections'], …)` —— **可选**依赖，不列进 `export const inject`；服务缺席时 fiber 挂起，`activationHandle` 保持 undefined |
| 状态 | `{ tools: string[] }`（全量名单，不是增量） |
| 落日志 | `tool_discovery` 的 `output.presentationMeta` 把本次激活后的**全量**名单写成 `tool/result.meta = { tag: 'tool-discovery:activation', tools: [...] }` |
| 恢复 | `foldActivationEvent` 只认 `tool/result` 且 meta 带该 tag 的事件，直接采纳全量名单（last-write-wins） |
| 读取 | `activationOf(agent)` = 进程内 `activations` ∪ `handle.stateOf(session)`；任一不可用都退回另一侧（失败开放） |
| 校验 | `stateSchema` 手写最小实现（只提供 `parse`），**故意不引 `zod`**——本仓零依赖，工作区没有 `node_modules`，`import 'zod'` 会在加载期 `ERR_MODULE_NOT_FOUND` |

为什么要绕 `tool/result.meta` 而不自造事件类型：宿主只允许**已登记的事件类型**落日志，
而 meta 是宿主自己随 `tool/result` 一起持久化的字段，天然满足「携带状态的事件必须带改完之后
完整的状态」这条硬规则，不需要改宿主。代价是「激活」与「那次工具调用」在日志里绑定，
所以 `presentationMeta` 永远返回一个合法 JSON 对象：

| 调用类型 | 投影返回值 | 原因 |
| --- | --- | --- |
| 激活 | `{ tag, tools: [...全量名单] }` | fold 采纳，last-write-wins |
| 查询 | `{ tag, tools: [] }`（**空名单，不是 `undefined`**） | 宿主管线对投影做 lossless 快照，`undefined` 不在合法 JSON 里 → 判定 `output.presentationMeta returned non-lossless JSON` → **整次工具调用变成无效输出**（线上 2026-11-14 踩过，所有查询类调用全报错） |

`foldActivationEvent` 见到空名单按「无变化」返回原状态，语义不受影响。

> **硬约束提醒**：不要把它列进 `export const inject`。列进去后宿主一旦没有该服务，
> 整个插件直接不加载——而激活持久化本应是可降级的附属能力。


---

## 浏览器半边（client.js）

### 入口与启动

`window.__ModuleLoader__.load({ id: PACKAGE_NAME, factory })`；`PACKAGE_NAME` 必须与 `package.json.name` 逐字一致。
`inject: ['slots', 'sidebarRightTabs']`。

### 对外接口（注册的槽位）

| 槽位 | key/id | 说明 |
| --- | --- | --- |
| `main` | `tool-discovery-global` | 左侧栏全局面板 |
| `sidebar.panellist` | `tool-discovery-global`（order 30） | 左侧栏图标入口 |
| `sidebar.right.pane.tab` | `tool-discovery-workspace` | 右侧栏页签正文；`sessionId` 由槽位 prop 传入 |
| `sidebarRightTabs.register` | kind `tool-discovery-workspace` | 右侧栏页签 + 指南卡片（order 31） |

### 交互约定

- 每行一个工具，三档切换「默认 / 可发现 / 屏蔽」，草稿在内存，按「保存」落盘；
- 按供应商分组展示，分组头带「全部设为 默认/可发现/屏蔽」快捷开关（随保存落盘）；
- **分组状态提示**：组内工具档位一致时，分组头计数药丸后挂一枚「全部默认可用 / 全部可发现 / 全部屏蔽」药丸（默认可用成功色、屏蔽错误色、**可发现深灰底白字**：`--dsw-alias-brand-primary-invert` 底 + `--dsw-alias-label-primary-foreground` 字，主题反转色对，深色主题自动翻成浅底深字），tooltip 带组大小与档位；混档与空组不挂。**按草稿算**（`draft[name] ?? tool.bucket`），点行内开关或整组批量设档后立刻更新，所见即所得；
- **分组来源提示**：工作区面板分组头再挂一枚 `本工作区 N`（N = 本组 `origin === workspace` 的工具数），与行内来源角标同源；N=0 或全局面板不挂；
- **顶部折叠按钮**：标题栏「全部收起 / 全部展开」一键切换当前可见分组；只要还有一个可见分组展开就显示「全部收起」，全收起后才变「全部展开」。收起时合并进已有 `collapsed`（不冲掉被过滤分组的折叠态），展开时清空。空列表时按钮禁用；
- **档位文案**：三档显示为「默认可用 / 可发现 / 屏蔽」，每档带 tooltip 说明模型侧效果（可发现 = 只在提示词索引留一行；屏蔽 = 不注入提示词）；
- **来源角标**：工作区面板每行右侧挂 `本工作区` / `继承全局` / `固定` / `会话`（读 Host 的 `origin` 字段，`own` 用强调色）；全局面板不挂（那里没有「继承」这回事）；
- **钉死行只读**：`tool_discovery` 那行不渲染三档开关，显示 `固定 · 默认可用`，整组批量设档也跳过它；
- **悬停高亮**：工具行与供应商分组头在鼠标悬停时换带底色的样式（单值 `hover` 状态 + `.12s` 过渡，同一时刻只高亮一个）；
  底色必须用 `--dsw-alias-interactive-bg-hover-accent`（**不要用 `bg-layer-1/2/3`**：浅色主题下那三个 token 全解析成纯白，悬停等于没画，2026-11-14 踩过）；
- **工作区面板只跟当前会话**，无工作区切换下拉；无会话上下文时只读且保存被拒。

---

## 依赖与配置

### cordis.patch.yml（默认配置）

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `defaultTools` | 12 个常用工具（含 `tool_discovery`） | 全局默认档；磁盘 `global.json` 覆盖它 |
| `blockedTools` | `[]` | 全局屏蔽 |
| `indexBudgetChars` | `4000` | 索引段落字符预算（超了先截摘要 → 再截行 → 最后只报数量） |
| `summaryChars` | `80` | 一行摘要字符上限 |
| `workspacePolicyFile` | `.dsh/tool-policy.json` | 工作区策略文件相对路径 |

> 用户当前实测现象（2026-11-12）：会话里 `bash` 未进声明，`tool_discovery` 可见可调。
> 说明步级准入闸在跑，且默认档名单被 `$DSH_HOME/tool-discovery/global.json` 或工作区
> `.dsh/tool-policy.json` 覆盖过（本仓工作区没有 `.dsh/`，故只可能是全局文件）——
> 排查入口见「常见问题 · bash 不可见」。

### 装法

```bash
cd ~/.dsh/profiles/web
# package.json: dependencies 加 "@dongasai/dsh-tool-discovery": "link:<本仓绝对路径>"
#              dsh.profile.bundles 加 "@dongasai/dsh-tool-discovery"
ln -s <本仓绝对路径> node_modules/@dongasai/dsh-tool-discovery
```

本机已按此装好：`~/.dsh/profiles/web/package.json` 里 `link:/data/ai/dsh/dsh_tool_discovery`，且在 bundles 列表中。

---

## 运行与开发

| 改哪里 | 怎么生效 |
| --- | --- |
| `index.js`（Host） | **重启 `dsh web`** |
| `client.js`（浏览器） | 刷新页面 |
| `cordis.patch.yml` 的 `config` | 重启 `dsh web` |
| `global.json` / `.dsh/tool-policy.json` | 立即（下一步生效；面板保存就是走这条） |

---

## 测试策略

```bash
node probe/probe.mjs      # 143 项断言，全绿才可交付
node probe/client.mjs     # 85 项断言：浏览器半边 UI 行为（文案/角标/悬停/只读/分组状态提示/分组来源提示/顶部折叠按钮）+ 悬停底色可见性
node probe/universe.mjs   # 真实工具全集分组模拟，打卡「其他」残留
```

- 探针用**桩 ctx + 真文件系统**（`process.env.DSH_HOME` 指向 `probe/.tmp/home`），每个用例前清空 `probe/.tmp`，
  不留产物；`probe/.tmp/` 已在 `.gitignore` 里。
- `probe.mjs` 覆盖：默认档过滤、索引生成与截断、`tool_discovery` 检索与激活、屏蔽 guard、工作区覆盖、
  全局文件覆盖、两条面板路由、来源自动感知（含「先注册后挂钩」兜底）、步级准入闸
  （0.2.2 路径：放行/挡住/激活后进声明/工作区屏蔽/新 agent 首步收窄/全新会话首次 resolve/dispose 失败开放/老宿主降级）、
  **`tool_discovery` 钉死默认档**（全局 / 工作区 / 插件配置三处 blocked 都压不住、面板数据面与落盘一致、索引不列它）、
  以及激活持久化（projection 注册 / 全量 meta 投影 / fold 恢复 / 重启后自日志还原 / 无服务降级）。
- 桩 ctx 的保真要求：`tools.resolve` 返回的 `toolSet.view(scope)` 必须按 `scope !== agent` 返回空 Map，
  `stepDeclarations` 必须先把组装跑一遍再看 view——照抄宿主的 `resolve → assemble` 顺序，否则测不到真实漏入口。

`probe/client.mjs` 是**浏览器半边的对口探针**：给 `client.js` 造一个最小 React 桩
（只实现 `createElement` / `useState` / `useRef` / `useEffect` / `useCallback` / `useMemo`），
把面板的文案、来源角标、悬停高亮、钉死行只读、分组档位一致提示、分组来源提示、可发现档配色与顶部折叠按钮变成断言。

- 为什么不用真 React：profile 里没有 `react`（`require` 直接 MODULE_NOT_FOUND），
  为 UI 文案断言去装依赖不划算；
- `useState` 的 setter **同步落值**，所以「触发状态变化 → 重新调用组件函数」等价于一次重渲染；
- 桩要收集 `useEffect` 并在首轮渲染后手动执行（首轮 `data` 还是 undefined，面板提前 return，
  注册的 effect 就是 `void load()`）；等 fetch 落地后再渲染第二轮才拿得到真实树；
- 槽位里注册的是 `h(WorkspacePanel, …)` 包装组件，探针先剥一层包装再拿真面板。

---

## 编码规范

- **中文注释 + JSDoc**：每个导出/内部函数带 `@param` / `@returns`；模块头写「为什么这么设计」，不写复述代码的废话。
- ESM、无缩进分号（仓库代码风格是**不写分号**）、单引号、尾逗号。
- 命名：常量全大写 `SNAKE`、函数动词开头；内部状态用 `let`/`const` + 注释说明生命周期。
- **失败开放**是硬约定：任何策略读取/组装/闸门异常都必须 `catch` 后放行，不许抛穿到宿主。
- client 半边禁止 import Harness 包；样式只用 `var(--dsw-alias-*)` 主题 token，主题改名最多退化成外观问题。

---

## AI 使用指引

- **本插件就是「AI 看到哪些工具」的那层策略**：模型侧表现为「只有一部分工具带完整 schema，
  其余在 `<available-tools-index>` 里一行一条」。改动前先确认这是策略问题还是探测/声明链路问题。
- 排查「某工具不可见」的顺序：① `GET /tool-discovery/data?sessionId=<id>` 看该工具 `bucket`
  → ② `default` 说明应可见，问题在闸门/宿主；`discoverable` 说明要在索引里找；
  `blocked` 说明被屏蔽 → ③ 查 `$DSH_HOME/tool-discovery/global.json` 与
  `<workspace>/.dsh/tool-policy.json` → ④ 再查 `dsh-tool-activator` 是否也在包 `resolve`（叠加后是**交集**）。
- 改供应商分组：`index.js` 的 `VENDOR_RULES` 与 `client.js` 的 `VENDOR_ORDER` **必须同步改**，
  改完跑 `node probe/universe.mjs` 看「其他」组是否收敛，并在 `probe/probe.mjs` 补防回归断言。
- 改准入名单语义要同时考虑：全新会话第一步、子代理首步、`dispose` 后失败开放、老宿主降级四条路径。

---

## 常见问题 (FAQ)

### bash 不可见（2026-11-12 用户报告）

现象：本会话里 `tool_discovery` 在声明里、`bash` 不在，system prompt 里有 `bash` 的一行索引与
`<available_tools>` 目录（那目录来自 `dsh-tool-activator`，与本插件的 `<available-tools-index>` 是两个段落）。
最可能的原因，按概率：

1. `$DSH_HOME/tool-discovery/global.json` 的 `defaultTools` 里没有 `bash`
   （面板「保存」会整体重写该文件的 `defaultTools`——**面板只列当前工作区可见的工具**，
   某个工具没被收集进 `universe` 时就不会被写进默认档）；
2. `dsh-tool-activator` 也在包准入闸，且它的 `basicTools` 默认表
   （`read, glob, grep, write, edit, skill, ask_user_question, todo_write`）不含 `bash`；
   两层叠加后模型侧收敛为**交集**，`bash` 因此拿不到 schema（2026-11-13 桩复现，见
   [docs/vs-tool-activator.md](docs/vs-tool-activator.md) §4.2）；
3. 工作区 `.dsh/tool-policy.json` 把 `bash` 放进 `blocked`。

> 修复方向（未在本轮落地，需用户拍板）：① 把 `bash` 写回全局 `defaultTools`；
> ② 或让 activator 侧 `basicTools` 补 `bash`；③ 或二者只留一个闸。

### 插件装了却没效果（0.2.2 之前的根因）

`SystemPrompt.assemble` 在 0.2.2 起由宿主拼 `tools`，瀑布改 `assembly.tools` 被覆盖。
本插件已改为包 `tools.resolve`；若面板 `admission.installed === false`，说明宿主没有 `resolve`，
只剩瀑布路径（老宿主）——检查宿主版本。

### 与 dsh-tool-activator 打架

两者都包 `ToolsService.resolve`。叠加语义是**外层作用于内层结果**：`filter` 模式等于交集，
`defer` 模式等于内层全保留 + 外层按自己的 `basicTools` 打 `deferLoading`——两种模式下
模型真正拿到 schema 的都收敛成**交集**。完整机制、桩复现数据与选型建议见
[docs/vs-tool-activator.md](docs/vs-tool-activator.md)。

**本机现状（2026-11-13）**：profile 里只剩 discovery（本仓），activator 已被摘除；
`cordis.patch.yml` 还留两段 `- id: tool-activator` 孤儿配置（`618-621` 的 `disabled: true`
与 `725-726` 的 `disabled: false`），属清理对象。

**硬约束**：`tool_discovery` 必须始终可见可调。activator 在两种模式下都会让 `tool_discovery` 拿不到
schema（`filter` 直接剔除、`defer` 打标记），所以**不能与 activator 同时启用**。

### 面板某个工具落「其他」组

`VENDOR_RULES` 没收录该工具名/前缀，且 `register` 拦截也没捕到（插件早于本插件加载）。
补一行约定表即可；补完跑 `node probe/universe.mjs` 复核。

---

## 相关文件清单

- `index.js` — Host 半边（1549 行）
- `client.js` — 浏览器半边（674 行）
- `probe/probe.mjs` — 主探针（979 行，143 项断言，17 个用例段）
- `probe/client.mjs` — 浏览器半边探针（React 桩，514 行 / 85 项断言）
- `probe/universe.mjs` — 真实工具全集分组模拟（86 行）
- `probe/universe-tools.json` — 工具名快照（109 个名字）
- `cordis.patch.yml` — bundle patch 与默认配置（38 行）
- `package.json` — bundle 元数据（34 行）
- `README.md` — 面向用户的手册（202 行）
- `LICENSE` — MIT
- `icon.svg` — 面板图标
- `.mcp.json` — 项目 MCP 声明（qbittorrent，与本插件无关）
