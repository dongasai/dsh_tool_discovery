# AGENTS.md — 工具发现（@dongasai/dsh-tool-discovery）

> 本文件只记录**当前有效**的约束与说明；变更历史看 `git log`，不要在这里追加 changelog。

---

## 项目愿景

把「模型默认能看到并直接调用哪些工具」变成一份**可管理的策略**。宿主原本把全部工具塞进模型声明，
本插件把工具面收成三档：默认可用（完整 schema 进声明）/ 可发现（只在插件上下文消息的可发现目录留一行）/ 屏蔽（不注入目录），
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

> **硬约束**：只要还要用「按需发现」这套机制，`tool_discovery` 就必须可见可调。activator 在 `filter` 与
> `defer` 两种模式下都会让 `tool_discovery` 拿不到 schema，因此**不能与 activator 同时启用**。
> 本插件自己允许把 `tool_discovery` 设成「屏蔽」——那是用户明确表态「不要按需发现了」，
> 属于**有意关闭**，不是被别的插件挤掉；两种情况在面板上都看得出来（前者角标正常、后者
> `admission.installed` / 档位会异常）。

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
        |-- 策略三层 + pre-step 目录注入 + guard               |-- 右侧栏页签 tool-discovery-workspace
        |-- tool_discovery 注册与激活                          |-- 左侧栏面板 tool-discovery-global
        |-- 准入闸（restrict / resolve 两代）                 |-- fetch /tool-discovery/data
        +-- 面板路由 GET /tool-discovery/data                +-- fetch /tool-discovery/policy
            POST /tool-discovery/policy
                                   |
                             probe/ 探针（桩 ctx + 真文件系统）
```

**关键设计约束（读代码核实，2026-11-12）**

1. **视图过滤分两代，先探测再分支**。新宿主（0.3.0+，`tools.getAll` 存在）没有 `resolve`/`schemas`，
   模型声明直接来自 `ToolStep.capture(ctx.tools, agent)`，只能用 per-agent
   `agent.ctx.tools.restrict({ allow })` 收窄（`installRestrictionAdmission`）。
   0.2.2–0.2.x 用 `installAdmissionGating` 包住 `ToolsService.resolve`（声明来自 `toolSet.view(agent)`）。
   更老的宿主（≤0.2.1）退回 `system-prompt/assemble` 瀑布，面板用 `admission.installed:false` 报降级。
2. **只收窄准入，不动注册表**。新宿主用无作用域 `ctx.tools.getAll()`、老宿主用 `ctx.tools.schemas()`
   读全集；面板与目录不能被 allow 过滤后的 `getAll(agent)` 反噬。
3. **失败开放**。组装瀑布、guard、目录注入、闸门任一处算不出来都保持原样——宁可多给工具也不让一轮请求失败。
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
| `index.js` | JS (ESM) | Host 半边：三档策略、pre-step 目录注入、guard、`tool_discovery`、准入闸（新宿主 `restrict` / 老宿主 `resolve`）、两条面板路由 | `export function apply(ctx, config)` | `probe/probe.mjs` + `probe/modern.mjs` 覆盖 | `cordis.patch.yml` 的 `config` |
| `client.js` | JS（IIFE + `__ModuleLoader__.load`） | 浏览器半边：右侧栏工作区页签 + 左侧栏全局面板，按供应商分组展示与改档 | `factory(require)` 返回 `{ name, inject, apply }` | `probe/client.mjs`（React 桩） | 无 |
| `probe/` | JS (ESM) | 探针：旧宿主桩（probe）+ 新宿主桩（modern）+ 真文件系统跑全部闸与路由；另有真实工具全集分组模拟与客户端 React 桩 | `probe/probe.mjs`、`probe/modern.mjs`、`probe/client.mjs`、`probe/universe.mjs` | 自身即测试 | `probe/universe-tools.json` 快照 |
| `cordis.patch.yml` | YAML | bundle patch：insert 插件行 + 默认配置 | — | — | 自身 |
| `package.json` | JSON | bundle 元数据：`files`、`dsh.bundle.patch`、`dsh.client`（`platform: web`、`inject: @deepseek-ai/dsh-client-ui-sidebar-right`） | — | — | 自身 |
| `.mcp.json` | JSON | 项目级 MCP 服务器（仅 `qbittorrent`，由 `@dongasai/dsh-project-mcp` bundle 读取；**与本插件功能无关**） | — | — | 自身 |

---

## Host 半边（index.js）

### 入口与启动

`apply(ctx, config)`。`inject` 声明五个硬依赖：`tools` / `agents` / `webServer` / `connection` / `workspaceRegistry`（不再依赖 `systemPrompt`）。
加载顺序对分组有影响：本插件之外的插件若**早于**本插件 `apply()`，`register` 拦截捕不到它们的工具（靠 `VENDOR_RULES` 兜）。

### 对外接口

| 面 | 用途 |
| --- | --- |
| `tool_discovery` 工具 | `{ query, name, activate, limit }`；`activate:true` 把命中工具加进本会话声明 |
| `GET /tool-discovery/data[?sessionId=|?workspacePath=]` | 面板读：工具全集 + 每工具档位 + 来源分组 + 两层策略原文 + **`injection`（注入消耗粗估）** + `admission.installed`。**工具全集按视图分作用域**：不带参数（全局面板）= 全局视图 ∪ 所有活 agent；带 `sessionId` / `workspacePath`（工作区面板）= 全局视图 ∪ **同一工作区**的活 agent ∪ 显式那个 agent |
| `POST /tool-discovery/policy` | 面板写：`{ scope: 'global'\|'workspace', workspacePath?, value }`，原子落盘 |
| `agent/pre-step` 目录注入 | 在 system prompt 之后返回 `form: 'catalog'` 的插件上下文消息（`source.kind = tool-discovery`，正文 + `entries` 同源）；不修改 system prompt |
| `ctx.tools.guard()` | 只拦屏蔽档 |

老宿主先过 `ctx.connection.requestRejection(req)`；新宿主没有这个方法，路由默认
`auth: 'required'` 已完成准入，插件不再手工拦（否则两条路由全部 403）。

### 策略三层

```
屏蔽  = 全局 blockedTools ∪ 工作区 blocked        （不注入目录/声明；工作区只能加，不能解）
默认可用 = 会话激活 ∪ 工作区 default ∪ 全局 defaultTools
其余  = 可发现（discoverable）
保留名 RESERVED = { tool_discovery, run_code }    （永不进过滤；run_code 是 PTC 传输层）

总开关 autoDiscover = 工作区 .dsh/tool-policy.json 的 autoDiscover ?? 全局（config → global.json）
  = false 时：插件整体退出（等价于没装它）——不再注入可发现目录且不枚举工具表；
  除入口工具外**一律直通为 default**（含屏蔽名单里的名字）；入口工具判 blocked（随插件退出摘掉）
```

> **关闭态判定顺序是 `autoDiscover` 先于 `blocked`**（2026-12-07 改）：屏蔽名单也是本插件的策略，
> 插件退出了它就不生效。曾经写成「关闭 = 非默认可用一律按屏蔽」（2026-12-05 首版），
> 那是「换一种方式继续处理」，与「卸载」语义相反，已被推翻。

**总开关（`autoDiscover`，2026-12-05，语义 2026-12-07 修正）**：三处策略视图已合并成纯函数
`makePolicyView`，判定顺序只有一份。

关闭 = **本插件整体退出，等价于没装这个插件**，不是「换一套规则继续裁」：

| 关闭时 | 结果 |
| --- | --- |
| 所有已注册工具 | `bucketOf` 一律 `default`（原样直通，完整 schema 进声明） |
| 用户此前屏蔽的名字 | 同样直通——`autoDiscover` 分支**先于** `blocked` 判定，屏蔽名单在关闭期间失效 |
| `tool_discovery` | 唯一的例外，判 `blocked`（还留着就谈不上退出），`originOf` 报 `auto-discover` |
| 其余工具来源 | `originOf` 一律 `none`（没有哪一层在管它，就是直通；面板不挂「继承全局」角标） |
| 目录注入 | 关闭分支直接返回：不注入目录、**连 `ctx.tools.schemas()` 都不调** |

为什么入口工具必须跟着消失：只要它还在声明里，模型就可能继续调它，插件就必须继续维护索引与
激活状态——那就不叫退出；反过来，真卸载插件时它本来也不存在。guard 只问 `bucketOf`，因此自动跟上。

写入路由在请求没带 `autoDiscover` 时沿用磁盘原值（改名单不重置开关）；面板在关闭态保存时
**只能回写磁盘上的原始名单**——那时界面上根本没有档位可言，拿任何界面结果反推名单都会造成
不可逆污染（工作区 `blocked` 只能加不能解）。

**入口工具（`NEVER_DISCOVERABLE`）**：`tool_discovery` 是本插件入口，档位只允许 `default` 或 `blocked`，
**不允许落到 `discoverable`**——它一旦不进声明，模型就没有任何入口去激活别的工具，「可发现」对它等于死档。
**但屏蔽是允许的**（2026-12-04 用户拍板改掉原来的「钉死」语义：用户明确不想要按需发现入口时应当能关掉）。

它和 `RESERVED` 是两件事：`RESERVED` 是「不进可发现目录」（目录对它没意义，`run_code` 同理），
`NEVER_DISCOVERABLE` 是「兜底档位被改写」。两个常量都只含 `tool_discovery` 与（仅 RESERVED）`run_code`。

| 防线 | 位置 | 作用 |
| --- | --- | --- |
| 读侧 | `bucketOf`：**先判 `autoDiscover === false`**（关闭态整体退出），再判 blocked，再判 activated/defaults，最后 `NEVER_DISCOVERABLE` 兜底成 `default` | 关闭态真的退出（屏蔽名单一并失效）；屏蔽真的生效；没被任何层写过时也不会掉进可发现 |
| 写侧 | `normalizeEntryTools`（`normalizeGlobal` / `normalizeWorkspace` 里调） | 屏蔽优先：屏蔽名单里有它就把它从默认名单摘掉，磁盘不留「两边都写」的自相矛盾记录 |
| 准入 | `syncAdmission` 的 `RESERVED` 循环 | `NEVER_DISCOVERABLE` 命中且当前是屏蔽 → 跳过，不硬塞进声明（否则「屏蔽」是假的）；`run_code` 不受影响，恒进 |
| 目录 | `buildCatalogMessage` 开头 | `tool_discovery` 被屏蔽时什么都不注入（连空目录/撤回也不发）——目录里的工具只能靠它激活，它调不到了，列出来只会误导 |

面板侧（`client.js`）有同名常量：该行只渲染「默认可用 / 屏蔽」两枚按钮 + 一枚 `入口` 说明，
不提供「可发现」，整组设为可发现时跳过它。
**新增同类入口工具必须同步 `index.js` 与 `client.js` 的 `NEVER_DISCOVERABLE`**。

**档位来源（`originOf`）**：三处 policy 视图（`policyFor` / `policyForGlobal` / `policyForAgentOrPath`）都提供
`originOf(toolName) → 'workspace' | 'session' | 'global' | 'none'`，数据面每行带 `origin`。
工作区面板据此挂角标（`本工作区` / `继承全局` / `会话`）。
> `'pinned'` 已随「钉死」语义一起移除：入口工具没被任何层写过时，来源如实报 `none`，
> 不再编一个不存在的「固定」出来。

> **硬约束**：`originOf` 的判定顺序必须与 `bucketOf` **逐条对齐**——档位怎么算出来，来源就怎么报。
> 两者错位会出现「面板显示本工作区设置、实际生效的是全局屏蔽」这种误导（探针有用例专门钉这条）。

全局策略两份来源：插件配置（`cordis.patch.yml` 的 `config`）打底，
`$DSH_HOME/tool-discovery/global.json`（面板写入）覆盖它。工作区策略读 `<workspace>/.dsh/tool-policy.json`。
工作区靠会话 `header.cwd` 解析，`workspaceRegistry.list()` 只做校验兜底；没有会话时只看全局层。
DSH 0.4.0 起 Host 的 `Workspace` 不再带 `path`：登记表条目的主目录要从它拥有的默认 environment 取
（`ctx.workspaceRegistry.environments.mainDirectory(item.defaultEnvironmentId)`）；插件里统一走
`workspaceItemPath()`，0.3.x 仍优先读 `item.path`。

### 数据模型（磁盘）

| 文件 | 结构 |
| --- | --- |
| `$DSH_HOME/tool-discovery/global.json` | `{ defaultTools: string[], blockedTools: string[], autoDiscover: boolean, indexBudgetChars, summaryChars }` |
| `<workspace>/.dsh/tool-policy.json` | `{ default: string[], blocked: string[], autoDiscover?: boolean, indexBudgetChars?, summaryChars? }`（只存增量；`autoDiscover` 不写 = 跟随全局） |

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

新宿主走 `installRestrictionAdmission(ctx)`：`setAllowed(agent, names)` 把名单落成
`agent.ctx.tools.restrict({ allow })`（只留该 agent 继承且真实存在的工具，排除 `run_code`），
并先用 `pendingKey` 登记目标名单——`restrict()` 内部同步发 `tools/change`，会重入 `syncAdmission`，
没有这道保护就是无限递归。返回同形状的 `{ installed, setAllowed, setResolver, forget, isRetired, restore }`。

老宿主仍走 `installAdmissionGating`：沿原型链找 `tools.resolve` 的定义点并打补丁。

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


### 可发现工具目录的上下文注入（pre-step，不修改 system prompt）

**2026-12-15 用户拍板**：system prompt 不能修改；改用 DSH 自己的注入体系——在 system prompt 之后
以插件上下文消息的方式注入，既清晰明了又不破坏 system prompt。

| 环节 | 做法 |
| --- | --- |
| 触发通道 | `ctx.on('agent/pre-step', async ({ agent, signal }, next) => ...)`：先 `const decision = await next()`，`decision.kind !== 'enter'` 原样返回；否则计算目录并按需追加到 `decision.messages`（宿主在 `firstAttempt` 把它作 `user/message` append 到会话日志，位置在 system prompt 之后） |
| 消息构造 | 宿主 `createUserMessage`（`@deepseek-ai/dsh-llm`），`source = { kind: 'tool-discovery', form: 'catalog', entries: [{ name, description }], digest, update?: true }`；`kind` 用宿主风格裸名（与 `skill-catalog` / `runtime-context` 一致），GUI「上下文注入」行显示为 `tool-discovery`，展开按 `entries` 渲染「工具名 + 说明」列表 |
| 正文 | `<system-reminder>` 包裹，内含 `<available_tools>` 与每行 `- 工具名 — 一句话摘要`，再给出用 `tool_discovery`（`query` / `name`，确认后 `activate:true`）的指引。正文与 `source.entries` 同源（预算截断时 entries 只记实际列出的条目）。**不再出现** `<available-tools-index>` 或「system prompt 段落」 |
| 去重 | 对**完整可发现集合**（`discoverableRows` 的 `name`+`summary`，按名字升序）算 sha256 `digest`。查会话历史 visible surface 里最后一份本插件 catalog 的 digest（也查本步 `decision.messages` 防重试重复）：相同 → 不追加；不同 → 追加。恢复会话/重启读日志即可，不重投；压缩把旧目录移出 visible surface（`surface.nodes`）后下一步重投 |
| 更新版 | 历史上已发布过目录且 digest 变了 → `update: true`，正文写「可发现工具清单已变化；这份清单取代本会话中所有更早的可发现工具清单」 |
| 列表清空 | 插件开启态下可发现列表变空且历史上发布过目录 → 发布 `entries: []` 的空目录，正文声明之前清单作废 |
| **关闭自动发现 / 入口被屏蔽** | **什么都不发**（用户 2026-12-15 拍板）：直接返回，不枚举工具表，也不发空目录/撤回消息；历史里的旧目录保留（旧 v2 消息同样保留，由新的 catalog 消息取代） |
| 预算 | `indexBudgetChars` 默认 `12000`（2026-12-15 从 4000 调大，默认全量列出）；超预算仍按「摘要 → 只留名字 → 只报数量」降级 |
| 宿主构造器解析 | 本插件常是 `link:` 安装：① `import('@deepseek-ai/dsh-llm')` → ② `createRequire(process.argv[1])` 的宿主依赖树 → ③ `$DSH_HOME/profiles/node_modules`；全失败只 warn 一次、不注入（不手搓消息对象） |
| 失败处理 | pre-step 计算/构造任一异常都原样返回 `decision`；`signal.throwIfAborted()` 照常传播 |

> **不再做**：不注册 `systemPrompt.section`（不往 system prompt 写索引段落）、不用 `agent.inject`
> 投假标记消息、不把清单藏在 `source` 里只给 GUI 看。`export const inject` 里也不再声明 `systemPrompt`。
> `system-prompt/assemble` 的瀑布仍保留（只用于刷新准入与老宿主工具声明过滤，不改提示词文本）。

### 注入消耗粗估（面板提示）

面板要能回答「这份可发现目录大概占多少上下文」。`describeInjectionCost(policy, tools)` 用**面板同一份工具表**
渲染目录消息正文（`renderCatalog`），把字符数与粗估 token 放进数据面：

```json
"injection": {
  "available": true, "tools": 64, "budgetChars": 12000, "truncated": false,
  "catalog": { "chars": 7800, "approxTokens": 1950, "tools": 64 },
  "totalApproxTokens": 1950
}
```

- **进模型的这一份就是目录上下文消息**：放在 system prompt 之后，作为会话历史里的 `user/message`
  每轮随历史重发；`totalApproxTokens` 即该消息正文的粗估。不再有 `section` / `message` / `guiList` 字段。
- `catalog.tools` 是实际列出的条目数，`truncated` 在 `omitted > 0` 时为真。
- `estimateTokens` 是**粗估**（CJK 1.5 字/token、其余 4 字符/token），只用于提示，不进任何判定；
  面板文案必须带「（粗估）」与「≈」。
- 关闭自动发现 / 入口被屏蔽 / 没有可发现工具时 `available: false`（字符与 token 都是 0），
  面板如实说「当前没有可发现工具，上下文里不注入目录」。
- **历史教训（2026-12-14）**：曾把 96 行完整清单放进注入消息正文，实测 7749 字 / ≈2171 tokens，
  而这条消息每轮都随历史重发（用户质疑成本）；后来把清单挪出正文、只留在 `source`，结果模型看不到
  工具作用（用户 2026-12-15 追问「agent 怎么知道每个工具的作用」）。最终定为：清单正文进目录消息，
  受 `summaryChars` 与 `indexBudgetChars` 控制。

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
- **「关闭自动发现」总开关**：两个面板标题栏下各一个（全局 = 底，工作区 = 覆盖）。关闭 = **本插件整体退出**（等价于没装它），不是换一套规则继续裁。关闭后标题挂 `自动发现已关闭` 角标、下方出现提示条；**数据面确认已关闭**（保存成功或本来就在磁盘上关着）时：行内三档开关、分组头的「全部X」状态药丸与整组设档按钮**整排不再渲染**（不是 `disabled`——插件不参与，没有档可设），每行与每个分组头各挂一枚 `未参与`（tooltip `AUTO_OFF_BADGE_HINT` 讲清原因），计数行不再报三档。只拨开关还没保存时列表照旧可编辑（草稿切开关与档位名单同一份保存）。入口工具那行保留 `自动发现已关闭` 来源角标（错误色虚线），说明它是随插件退出摘掉的；直通的行（`origin = none`）**不挂角标**（此时说「继承全局」是错的）；
- 按供应商分组展示，分组头带「全部设为 默认/可发现/屏蔽」快捷开关（随保存落盘）；
- **分组状态提示**：组内工具档位一致时，分组头计数药丸后挂一枚「全部默认可用 / 全部可发现 / 全部屏蔽」药丸（默认可用成功色、屏蔽错误色、**可发现深灰底白字**：`--dsw-alias-brand-primary-invert` 底 + `--dsw-alias-label-primary-foreground` 字，主题反转色对，深色主题自动翻成浅底深字），tooltip 带组大小与档位；混档与空组不挂。**按草稿算**（`draft[name] ?? tool.bucket`），点行内开关或整组批量设档后立刻更新，所见即所得；
- **分组来源提示**：工作区面板分组头再挂一枚 `本工作区 N`（N = 本组 `origin === workspace` 的工具数），与行内来源角标同源；N=0 或全局面板不挂；
- **顶部折叠按钮**：标题栏「全部收起 / 全部展开」一键切换当前可见分组；只要还有一个可见分组展开就显示「全部收起」，全收起后才变「全部展开」。收起时合并进已有 `collapsed`（不冲掉被过滤分组的折叠态），展开时清空。空列表时按钮禁用；
- **档位文案**：三档显示为「默认可用 / 可发现 / 屏蔽」，每档带 tooltip 说明模型侧效果（可发现 = 只在插件上下文消息的可发现工具目录里列出名字+说明；屏蔽 = 不注入目录）；
- **来源角标**：工作区面板每行右侧挂 `本工作区` / `继承全局` / `会话`（读 Host 的 `origin` 字段，`own` 用强调色）；全局面板不挂（那里没有「继承」这回事）；
- **入口工具两档可选**：`tool_discovery` 那行只渲染「默认可用 / 屏蔽」两枚按钮 + 一枚 `入口` 说明（tooltip 讲清为什么不能可发现）；不渲染「可发现」档，整组设为可发现时跳过它；
- **悬停高亮**：工具行与供应商分组头在鼠标悬停时换带底色的样式（单值 `hover` 状态 + `.12s` 过渡，同一时刻只高亮一个）；
  底色必须用 `--dsw-alias-interactive-bg-hover-accent`（**不要用 `bg-layer-1/2/3`**：浅色主题下那三个 token 全解析成纯白，悬停等于没画，2026-11-14 踩过）；
- **工作区面板只跟当前会话**，无工作区切换下拉；无会话上下文时只读且保存被拒。
- **注入消耗提示**：开关那行下面常驻一行粗估（可发现工具目录上下文消息多少字符/token/轮，是否被 `indexBudgetChars` 截断；
  并说明它作为插件上下文消息放在 system prompt 之后、随历史每轮重发，GUI 条目与模型正文同源），tooltip 讲清口径；
  老 Host 没有 `injection` 字段时不渲染（旧字段 `section`/`message`/`guiList` 已移除）。

---

## 依赖与配置

### cordis.patch.yml（默认配置）

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `defaultTools` | 12 个常用工具（含 `tool_discovery`） | 全局默认档；磁盘 `global.json` 覆盖它 |
| `blockedTools` | `[]` | 全局屏蔽 |
| `indexBudgetChars` | `12000` | 可发现工具目录上下文消息的字符预算（默认全量；超了先截摘要 → 再截行 → 最后只报数量） |
| `autoDiscover` | `true` | 自动发现总开关的全局底；工作区文件里的 `autoDiscover` 覆盖它 |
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

## 发布（npm + GitHub Release）

发布分两步：首次手动，之后交给 GitHub Actions。

- **已完成**：`0.3.4` 于 2026-12-15 手动发布（`npm publish`，无 provenance）；Trusted Publisher 已登记（github / `publish.yml` / `dongasai/dsh_tool_discovery` / permissions `publish, stage publish`，id `bea49d6d-dc77-4d23-a491-d05d2becca8b`）。
- **以后发版**：改 `package.json` 版本 → commit → 打同名 tag（`vX.Y.Z`）→ push。
  [.github/workflows/publish.yml](.github/workflows/publish.yml) 会校验 tag 与版本一致、
  跑完全部探针、用 OIDC `npm publish --provenance`，再创建 GitHub Release。不需要 `NPM_TOKEN`，也不需要每次输 OTP。
- 首次登记用的命令（留档）：
  `npm trust github @dongasai/dsh-tool-discovery --file publish.yml --repo dongasai/dsh_tool_discovery --allow-publish`；
  查状态 `npm trust list @dongasai/dsh-tool-discovery`。

工作流只在 `v*` tag 上触发；手动 `workflow_dispatch` 不发版（避免误发 main 上的开发版本）。

---

## 测试策略

```bash
node probe/probe.mjs      # 252 项断言，全绿才可交付
node probe/modern.mjs     # 29 项断言：新宿主（0.3.0+）restrict / getAll / 目录注入 / 面板 / 关闭自动发现
node probe/client.mjs     # 144 项断言：浏览器半边 UI 行为（文案/角标/悬停/入口工具两档/分组状态提示/分组来源提示/顶部折叠按钮/关闭自动发现开关）+ 悬停底色可见性
node probe/universe.mjs   # 真实工具全集分组模拟，打卡「其他」残留
```

- 探针用**桩 ctx + 真文件系统**（`process.env.DSH_HOME` 指向 `probe/.tmp/home`），每个用例前清空 `probe/.tmp`，
  不留产物；`probe/.tmp/` 已在 `.gitignore` 里。
- `probe.mjs` 覆盖：默认档过滤、可发现工具目录的 pre-step 注入/去重/更新与预算截断、`tool_discovery` 检索与激活、屏蔽 guard、工作区覆盖、
  全局文件覆盖、两条面板路由、来源自动感知（含「先注册后挂钩」兜底）、步级准入闸
  （0.2.2 路径：放行/挡住/激活后进声明/工作区屏蔽/新 agent 首步收窄/全新会话首次 resolve/dispose 失败开放/老宿主降级）、
  **入口工具语义**（全局 / 工作区 / 插件配置三处 blocked 都真的把它从声明里摘掉、guard 同步拒绝、面板数据面与落盘一致、永不出现在可发现目录与可发现档）、
  以及激活持久化（projection 注册 / 全量 meta 投影 / fold 恢复 / 重启后自日志还原 / 无服务降级）。
- 桩 ctx 的保真要求：`tools.resolve` 返回的 `toolSet.view(scope)` 必须按 `scope !== agent` 返回空 Map，
  `stepDeclarations` 必须先把组装跑一遍再看 view——照抄宿主的 `resolve → assemble` 顺序，否则测不到真实漏入口。
- `probe/modern.mjs` 是**新宿主对口探针**（29 项）：桩提供 `ctx.tools.getAll()` 与
  `agent.ctx.tools.restrict()`，且 `restrict()` 内部同步发 `tools/change`（照抄宿主顺序，钉住重入保护）。
  覆盖限制安装 / 目录注入 / 同 digest 不重投 / 激活后 allow 变宽 / 屏蔽 guard / 面板 200 /
  关闭自动发现后不注入且入口消失。它把 `process.argv[1]` 指到 `.tmp/modern/fake-host/index.js`，
  让 `createRequire` 那条宿主构造器解析链真的跑一遍。

`probe/client.mjs` 是**浏览器半边的对口探针**：给 `client.js` 造一个最小 React 桩
（只实现 `createElement` / `useState` / `useRef` / `useEffect` / `useCallback` / `useMemo`），
把面板的文案、来源角标、悬停高亮、入口工具两档（无「可发现」）、分组档位一致提示、分组来源提示、可发现档配色与顶部折叠按钮变成断言。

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
  其余在插件上下文消息的 `<available_tools>` 目录里一行一条（名字 + 摘要）」。改动前先确认这是策略问题还是探测/声明链路问题。
- 排查「某工具不可见」的顺序：① `GET /tool-discovery/data?sessionId=<id>` 看该工具 `bucket`
  → ② `default` 说明应可见，问题在闸门/宿主；`discoverable` 说明要在注入的可发现工具目录里找；
  `blocked` 说明被屏蔽 → ③ 查 `$DSH_HOME/tool-discovery/global.json` 与
  `<workspace>/.dsh/tool-policy.json` → ④ 再查 `dsh-tool-activator` 是否也在包 `resolve`（叠加后是**交集**）。
- 改供应商分组：`index.js` 的 `VENDOR_RULES` 与 `client.js` 的 `VENDOR_ORDER` **必须同步改**，
  改完跑 `node probe/universe.mjs` 看「其他」组是否收敛，并在 `probe/probe.mjs` 补防回归断言。
- 改准入名单语义要同时考虑：全新会话第一步、子代理首步、`dispose` 后失败开放、老宿主降级四条路径。

---

## 常见问题 (FAQ)

### bash 不可见（2026-11-12 用户报告）

现象：本会话里 `tool_discovery` 在声明里、`bash` 不在，system prompt 里有 `bash` 的一行索引与
`<available_tools>` 目录（那来自 `dsh-tool-activator`，与本插件注入的 `<available_tools>` 目录消息同名但不是同一来源，按 source.kind 区分）。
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

- `index.js` — Host 半边（2021 行；策略视图收敛为 `makePolicyView`，含「关闭自动发现」总开关与「上下文注入」标记）
- `client.js` — 浏览器半边（874 行；含「关闭自动发现」开关）
- `probe/probe.mjs` — 主探针（252 项断言，19 个用例段）
- `probe/client.mjs` — 浏览器半边探针（React 桩，743 行 / 144 项断言）
- `probe/universe.mjs` — 真实工具全集分组模拟（86 行）
- `probe/universe-tools.json` — 工具名快照（109 个名字）
- `cordis.patch.yml` — bundle patch 与默认配置（41 行）
- `package.json` — bundle 元数据（42 行）
- `README.md` — 面向用户的手册（243 行）
- `LICENSE` — MIT
- `icon.svg` — 面板图标
- `.mcp.json` — 项目 MCP 声明（qbittorrent，与本插件无关）
