# dsh-tool-discovery ⇄ dsh-tool-activator 比对

> 核对时间：2026-11-13T12:28:01+08:00
> 比对基线：本仓 `@dongasai/dsh-tool-discovery@0.1.0`（工作树，含未提交改动）×
> `dsh-tool-activator@0.7.0`（npm 最新，2026-11-11 发布）
> 宿主：`@deepseek-ai/dsh@0.2.2-rc.1`
> 方法：两边源码逐段读（activator 侧解包 npm tarball 读 `dist/index.js`；本仓读 `index.js`），
> 机制结论都带行号/代码位置，不靠记忆。

---

## 一句话结论

| 维度 | 结论 |
| --- | --- |
| 解决的问题 | **同一个**：默认只给少数工具完整 schema，其余按需加载 |
| 解决路径 | **相反**：activator 是「单一目录 + 单一激活入口」；discovery（本仓）是「分层策略 + 检索式发现」 |
| 可共存？ | **不能**：两者都 patch `ToolsService.resolve`，叠加后模型侧收敛为**交集**（`filter` 等价交集、`defer` 等价内层全留 + 外层打 defer） |
| 本机现状 | activator **已被移除**（npm 包不在 profile、`bundles` 无它、`pnpm-lock` 无它）；`cordis.patch.yml` 里还留着两段孤儿配置（`tool-activator` / `disabled: true` 与 `disabled: false` 各一行） |

---

## 1. 定位与设计哲学

| | discovery（本仓） | activator |
| --- | --- | --- |
| 一句话 | 把「模型看到哪些工具」变成**可管理策略** | 把「初始工具上下文」压到最小，靠模型自己按需**索取** |
| 谁决定工具面 | **人**（面板改档，落盘） | **模型**（自己调 `activate_tools`） |
| 触发方式 | 模型检索（`tool_discovery`）→ 激活 | 模型点名（`activate_tools`）→ 激活 |
| 候选列表形态 | 提示词段落 `<available-tools-index>`，**逐工具**一行摘要 | 运行时 context `<available_tools>`，**逐 identifier**（工具/分组/MCP server）+ 一句描述 |
| 配置粒度 | 全局 + 工作区两层，**可落盘可继承** | profile 全局一份（`.volatile()`，热生效） |
| 管理界面 | 自建面板（左栏全局 + 右栏工作区页签） | 官方插件管理页的 config form（`plugins.bundle.config` 槽位） |
| 作者/来源 | 本仓自研 | 第三方 `@hairyf`（npm 包 `dsh-tool-activator`，MIT，仓库 `Tranquillitatis-Lab/dsh-tool-activator`） |

**哲学差异一句话**：

- activator 假设「模型知道该要什么」，缺的是上下文体积 → 只给目录、要了就给全量；
- discovery（本仓）假设「人和模型各管一半」——人先定基调（哪些工具常驻、哪些必须屏蔽），
  模型做细粒度检索（「定时提醒」这种自然语言意图也能搜到）。

---

## 2. 三档 vs 两档

| 档位 | discovery（本仓） | activator |
| --- | --- | --- |
| **常驻（完整 schema）** | `default`：会话激活 ∪ 工作区 default ∪ 全局 defaultTools（默认 12 个） | `basicTools`（默认 8 个）+ 已激活条目 + `activate_tools`；**`run_code` 恒常驻** |
| **索引可见（无 schema）** | `discoverable`：所有非默认非屏蔽工具，各一行摘要 | `<available_tools>` 目录里的全部条目（每工具或每组一条） |
| **完全不可见** | `blocked`：不进声明、不进索引、`tool_discovery` 不返回、**guard 拒绝执行** | 无此档。被隐藏的工具仍在 admission 里（`defer` 模式）或从声明里摘除（`filter` 模式），但**执行侧另有 guard**：未激活即拒绝调用 |

**两个关键不对称**

1. discovery（本仓）有**真屏蔽档**（永久不可见、不可调、面板可配）；activator 没有「永久禁止」概念，
   最多是把工具从 `basicTools` 挪到按需区，模型随时可以激活回来。
2. activator 有 **`run_code` 恒常驻** 的硬编码（PTC 传输层）；discovery（本仓）的 `RESERVED = { tool_discovery, run_code }`
   只是「不被过滤」——语义相近，但 discovery（本仓）多保留一个自己的 `tool_discovery`。
   两者的差别在「屏蔽」上：`tool_discovery` 被明确标成 `NEVER_DISCOVERABLE`（档位只能是
   `default` 或 `blocked`），用户把「按需发现」这套机制整个关掉时，它会连同索引一起
   从声明里消失；`run_code` 虽然也进 `RESERVED`，但准入名单**无条件**保留它（屏蔽它等于把
   PTC 链路自己剪断，不属于可配置项）。

---

## 3. 机制对照（逐层）

### 3.1 视图过滤：两边都走步级准入

| | discovery（本仓） | activator |
| --- | --- | --- |
| 手段 | `installAdmissionGating(ctx)` 包 `ToolsService.resolve`（`index.js:884-945`） | 同（`dist/index.js:4300`，`createToolHiding` 在 `4374`） |
| 收窄对象 | `toolSet.view(scope)` → 只留 `allowed` 集合 | 同，但多一个 `mode` 开关（见下） |
| 注册表 | 不动（`ctx.tools.schemas()` 完整） | 不动（源码注释明写 "narrow the step admission, never the registry"） |
| 老宿主 (≤0.2.1) | `admission.installed === false` → 退瀑布 `system-prompt/assemble` 过滤 | `ctx.systemPrompt.assemble({})` 探针 → `declarationsOwned` 决定走瀑布还是闸门（`5193`） |
| 惰性现算 | `setResolver` 现场算名额（防全新会话第一步漏出） | 同（`if (agent !== void 0 && !allowed.has(agent) && resolver !== void 0) await resolver(agent)`） |
| 失败开放 | `dispose`/异常 → 不收窄 | `agent/disposed` → `hiding.forget` |

**结论：这一层两边实现几乎同构**，这也正是两者不能共存的原因——同一原型方法被 patch 两次，
后装的 `original.call` 拿到的是前装的 hooked 函数，最终只有最外层（最早装）的 `allowed` 生效。

### 3.2 activator 独有的 `filter` / `defer` 双模式

这是 0.7.0 相对 0.5.0 的核心增量（`deferredToolSchemas` 在 `4686`，`setMode`/`setImmediate` 在 `4300+`）：

```
mode = filter：view() 只放行 allowed 里的工具          → 声明集合随激活变化 → 换请求头
mode = defer ：view() 保留全部工具，但未常驻的打上 deferLoading:true
                → 声明集合恒定（字节稳定）→ 前缀缓存不失效
                → 激活只在会话尾部追加一条 developer message（content: tool-addition）
```

生效条件：`llm.resolveModelInfo(provider, model).toolUpdate !== void 0`（`supportsToolAdditions`，`5244`），
即**只有声明支持「对话中途改工具」的路由**才用 `defer`；不支持的路由退回 `filter`。

`docs/verification.md` 里有真实端点实测：固定 8.9K 前缀，相同请求二次命中 `8960`；
仅追加一个工具声明掉到 `128`；声明不变 + 尾部 `tool_addition` 仍 `8960`。

**discovery（本仓）没有这一层**：每次名单变化就重算声明（README「已知边界」已自认：
「中途激活改请求头，没做 `defer_loading` + `tool_addition`」）。
代价是一次 header 重算；收益是实现简单、语义直白（激活 = 进声明，不留延迟态）。

### 3.3 持久化

| | discovery（本仓） | activator |
| --- | --- | --- |
| 激活集合 | session projection，key `tool-discovery:activation`、`stateVersion: 1`、**host-only**（无 `wire`）；另有进程内 `activations: Map<sessionId, Set>` 负责「本步即刻生效」，读时取并集 | `sessionProjections.register({ key: 'tool-activator:activation', stateVersion: 1 })`（`5170`），从会话日志 fold 恢复 |
| 落日志载体 | **复用** `tool_discovery` 自己的 `tool/result.meta`：`output.presentationMeta` 把本次激活后的**全量**名单写成 `{ tag: 'tool-discovery:activation', tools: [...] }` | 自建激活信封（`activationEnvelope` / `activationCommit`），随 `tool/result` 一起落（`producer: 'dsh-tool-activator'`） |
| fold 语义 | `foldActivationEvent` 只认带 tag 的 `tool/result`，直接采纳全量名单（last-write-wins） | `foldActivationEvent` 要处理 `tool/call`、`approval/asked`、`approval/decided`、`tool/result`、`tool/ptc-dispatch` 五类事件，还带 pending 收据与二次校验 |
| 服务依赖 | **可选**：`ctx.inject(['sessionProjections'], …)`，不列进 `export const inject`；缺席时退化成纯内存 | **硬依赖**：列在 `export const inject` 里，缺了整插件不加载 |
| stateSchema | 手写最小 `parse`（只提供 registry 需要的那一个方法），**不引 `zod`**（本仓零依赖） | 真 zod（`z.object` 多个 schema） |
| 策略本体 | 磁盘：`$DSH_HOME/tool-discovery/global.json` + `<ws>/.dsh/tool-policy.json`（跨进程、跨会话、跨工作区继承） | 只存在于 profile 配置（`cordis.patch.yml` 的 `- id: tool-activator`） |
| 恢复后 | 激活跟着会话日志回来（2026-11-14 起） | 激活跟着会话日志回来 |

**两边都做到了「激活持久化」，但代价不同**：activator 为此付了一个**硬依赖** + 多事件类型的
fold 状态机 + 审批收据校验；discovery（本仓）用「复用 `tool/result.meta`」把代价压到
「一次 `presentationMeta` 投影 + 一个单事件 fold」，并保持服务可选（缺了也能跑，只是不持久化）。

> 历史：discovery（本仓）v0.1 曾是「激活只在内存」，这是当时最明显的功能缺口；
> 2026-11-14 已补齐（探针 92 项，含「新进程靠日志 fold 还原」用例）。

### 3.4 执行闸（guard）

| | discovery（本仓） | activator |
| --- | --- | --- |
| 拦什么 | **只拦 `blocked`**（`index.js:376-385`） | 拦「已安装但未激活」（`5139`） |
| 拒绝文案 | `工具 X 在当前工作区被屏蔽（dsh-tool-discovery）。` | `Tool "X" is installed but not activated in this session. Call activate_tools ...` |
| 语义 | 永久禁止 | 临时未授权，激活后放行 |

**互补而非重复**：两边 guard 可以并存（`ctx.tools.guard` 是列表，多个 guard 各自独立判定），
只有 `resolve` 的 patch 会打架。

### 3.5 提示词注入方式

| | discovery（本仓） | activator |
| --- | --- | --- |
| 载体 | `ctx.systemPrompt.section({ name: 'tool-discovery:index', order: TOOLS_SDK - 1 })` | `ctx.systemPrompt.variable('tool_activator_context')` + `ctx.systemPrompt.context({ name: 'tool-activator:context', order: 200 })`（`5179-5183`） |
| 内容 | `<available-tools-index>` + 一行规则的头部 + 每条 `- name — 摘要` + 收起提示 | `# Tools Activator` + 4~5 条使用规则 + `<available_tools>` 目录 + `<activated_tool>` 分组 + `tools:sdk` 等说明节 + 技能指令 |
| 也改别的段落？ | 否，只加自己的段落 | **是**：把 `tools:sdk` 重渲染成「已启用子集」、把 `tool:bash`/`tool:read` 等依赖节按启用状态**摘除**（`4655` `filterPromptAssembly`） |
| 前缀缓存考量 | 无（索引段落本身就是系统提示词的一部分） | 有：说明节与 SDK 都塞进 context，系统提示词尽量保持字节稳定（0.5.0 曾改走消息流，0.7.0 回到 context 段 + `defer` 声明） |

**两边都给目录，但目录的「粒度」不同——这是关键差异**

| | discovery（本仓） | activator |
| --- | --- | --- |
| 标签 | `<available-tools-index>` | `<available_tools>` |
| 一条对应什么 | **一个工具** | **一个 identifier**（工具名 / 显式分组 / `mcp.server`） |
| 有没有「组」概念 | ❌ 只有逐工具 | ✅ `groups[]` 显式分组 + `autoGroupMcp` 把 `mcp__server__tool` 归成 `mcp.server`；一次激活拿整组 |
| 激活参数 | 工具名（`tool_discovery` 的 `name`） | identifier（`activate_tools` 的 `identifiers[]`） |
| 已加载的工具还列吗 | ❌ 从索引里消失 | ✅ 另列一段 `<activated_tool identifier="...">`，只写工具名与描述 |
| 需要转义吗 | 否（纯文本） | 是（XML，`escapeXml` 转 `& < > " '`） |

两边渲染出来的实际样子（按各自源码模板复刻）：

```
# discovery（本仓）的 systemPrompt.section（order = TOOLS_SDK - 1）
<available-tools-index>
下面这些工具没有默认加载，模型看不到它们的完整定义。需要时先调 tool_discovery（query 或 name），
确认后带 activate:true 再调一次，工具就会出现在你的声明里。
- advanced_search — 带可选时间过滤的网页搜索。
- bash — Execute a bash command (`bash -c`) and return its stdout/stderr. …
- cron — 定时任务：按 rrule 在指定时点把提示词投递给目标会话。
（还有 N 个未列出，用 tool_discovery 按关键词检索。）
</available-tools-index>
```

```
# activator 的 systemPrompt.context（order = 200，模板 {{tool_activator_context}}）
# Tools Activator

Only basic and already activated tools have full schemas. The <available_tools> catalog lists
additional tools without their schemas. When the user requests a task, choose only the relevant
identifiers and call activate_tools once with all needed identifiers and a concise reason before
using those tools.

（…另 4 条规则…）

<available_tools description="These tools are installed but not yet enabled. Use activate_tools to enable them when needed.">
  <tool identifier="cron" name="cron">cron: 定时任务…</tool>
  <tool identifier="mcp.openviking" name="openviking">…</tool>
  <tool identifier="web_search" name="web_search">…</tool>
</available_tools>

<activated_tool identifier="gitea">
gitea_issue_list: 列 issue…
</activated_tool>
```

**注意 activator 那条 `name="openviking"` 与 `identifier="mcp.openviking"` 的差别**：
`name` 是给人看的组名（这里取了 MCP server 名），`identifier` 才是激活时要填的字符串。
`autoGroupMcp: false` 时同一个 MCP 服务会拆成 N 条 `<tool identifier="mcp__server__tool" …>`。

**为什么模型会看到两份清单**：两者各自注册自己的段落/context，互不覆盖。同时开启时
`<available-tools-index>`（逐工具、纯文本）与 `<available_tools>`（按 identifier、XML）
会同时出现在系统提示词里，各带一套「去调我这个工具」的指令——
模型可能用 `tool_discovery` 激活，也可能用 `activate_tools` 激活，结果由准入闸的交集决定
（见 §4.2），极易出现「提示词说已激活但 schema 没进来」的错配。

### 3.6 检索 vs 点名

| | discovery（本仓） `tool_discovery` | activator `activate_tools` |
| --- | --- | --- |
| 参数 | `query`（名字片段或自然语言意图）/ `name`（精确）/ `activate` / `limit` | `identifiers: string[]`（必填）/ `reason`（必填，说明为什么需要） |
| 两步？ | **是**：先查（不带 `activate`）拿到候选，再一次 `activate: true` 加载 | 否：一次调用直接激活 |
| 匹配能力 | 精确名 ＞ 前缀 ＞ 名字包含 ＞ 摘要包含 ＞ 说明包含，带评分排序（`index.js:1061` `rank`） | 无模糊匹配：只认目录里的 identifier，查不到 → `Not found` |
| 中文意图 | 支持（摘要与说明都参与匹配，探针有用例「发信」命中 `mcp__mail__send`） | 不支持（identifier 是工具名/MCP 服务名/组名） |
| 分组 | 无（按名字逐个激活） | 有：`groups[]` 显式分组 + `autoGroupMcp` 把 `mcp__server__tool` 归成 `mcp.server` |
| 技能回退 | 无 | 有：identifier 查不到当技能名试一次，再失败才 `notFound`（`4816`） |
| 审批 | 无 | 有：`requireApproval` 且 `sandboxPolicy.mode !== 'danger-full-access'` 才弹窗；缺审批服务直接拒绝（`5304`） |
| 回执 | `Successfully activated tools: X` / `Not found: ...` | `Successfully activated tools: ...` / `Already active: ...` / `Not found: ...` / `Failed to activate tools: ...` + `state.activatedTools[].apiCount` |

**风格差异**：discovery（本仓）的 `tool_discovery` 更像「搜索框」，activator 的 `activate_tools` 更像「工单」——
必须一次说全 + 必须写理由，换来一次往返。

### 3.7 面板/管理面

| | discovery（本仓） | activator |
| --- | --- | --- |
| 载体 | 自建 React 面板，两处：左栏 `main` + 右栏 `sidebar.right.pane.tab` | 官方插件管理页内嵌 config form（slot `plugins.bundle.config`） |
| 数据源 | 自建 HTTP 路由 `GET /tool-discovery/data`（`ctx.webServer.register`） | 官方 Remote `toolActivator/catalog`（`ctx.provide` + `typertRemote`，`4764`） |
| 写入 | `POST /tool-discovery/policy` 原子落盘 JSON | `configScope.mutate([{ op:'set', path:[k], value }], revision)` 写 profile 配置 |
| 展示 | 按**供应商**分组（内核/web/web-search-free/gitea/…/MCP/GUI 自动拦截），组头带整组批量开关 | 按**默认激活 / 按需激活**两区 + 分组编辑器（identifier/name/description/tools/sections） |
| 工作区感知 | **有**：面板标题写当前会话 cwd，策略按工作区覆盖 | **无**：profile 全局一份，不看 cwd |
| 权限 | 自建路由过 `ctx.connection.requestRejection` 信任围栏 | 走官方 configScope（受 `mode !== 'host'` 限制，见 3.9） |

### 3.8 工具来源/供应商分组

| | discovery（本仓） | activator |
| --- | --- | --- |
| 有吗 | **有**，是本仓主要的差异化卖点之一 | 无（只按 `groups` 显式分组 + MCP 自动归组） |
| 实现 | `VENDOR_RULES` 约定表（真实 bundle id）→ `register` 拦截捕获 `ctx.fiber.name` → `CORE_TOOLS` 兜底 | — |
| 目的 | 面板按厂商分组批量改档（一次把「整个 qbittorrent 插件」设成屏蔽） | — |

### 3.9 activator 独有的运营坑（discovery（本仓）没有的）

| 坑 | 说明 |
| --- | --- |
| 「当前配置不可写，无法保存」 | 用局域网 IP / 域名打开页面时，官方 ui-settings 把持久化定成 `memory`；activator 写前自检 `mode !== 'host'` 直接拒（`client.js` 里 `i.status!=='ready'\|\|!i.writable` 判据更窄，但 `mode` 才是真凶）。**升级不解决**。绕行：`127.0.0.1` 访问 / `/api/settings/mutate` / 直接改 `cordis.patch.yml` |
| 依赖三个官方客户端包 | `dsh.client.inject: [dsh-api-remotes, dsh-client-ui-renderer, dsh-client-ui-plugin-manager]`，核心升级易断 |
| 分组配置只能手改 | `sectionTools` 不在表单里；`groups[].sections` 在表单里 |
| 激活 ≠ 授权 | 只改可见性；沙箱、审批、provider、作用域照旧 |
| 目录外的名字只会 `Not found` | 工具改名/下线不自动纠正 |

discovery（本仓）侧对应坑是另一个：面板「保存」会**整体重写** `defaultTools`，
面板只列当前工作区**可见**的工具——某个工具没被收集进 universe 就不会被写进默认档，
这正是 2026-11-12「bash 不可见」的头号嫌疑。

### 3.10 版本演进（activator 侧）

| 版本 | 日期 | 关键变化 |
| --- | --- | --- |
| 0.4.1 | 2026-10-21 | `deferLoading` + `tool_addition`，前缀缓存不失效 |
| 0.4.2 / 0.4.3 | 2026-11-01 / 11-02 | 小修 |
| 0.5.0 | 2026-11-08 | `group_tools`、分组编辑器、目录改走**消息流**（`agent/pre-step` 追加 user 消息）、`deactivate_tools` 相关（后被回退） |
| 0.6.0 | 2026-11-11 | 回退 #8/#10：删 `group_tools`/`deactivate_tools`/被动释放/分组编辑器改版/`<removed_tools>`；**目录注入回到 `systemPrompt.context`（`5093`），不再走 `agent/pre-step` 消息流**；保留 0.2.2 适配 |
| **0.7.0** | 2026-11-11 | `AdmissionMode`：`defer` 模式保声明集合恒定（`deferLoading` 留在 admission 里而非删掉）；公告改在 `step/start` 之后写 |

> 0.5.0 的 `group_tools` 在 0.6.0 已被回退，**0.7.0 里 `grep -c group_tools` = 0**。
> 本仓旧笔记（`/data/ai/dsh/note/other_plugins/dsh-tool-activator.md`、OpenViking 实体）
> 记录的「0.5.0 带 group_tools」是对当时快照的准确描述，但**不能当作现状**。

---

## 4. 共存分析：为什么必须二选一

### 4.1 冲突点只有一个

两边**只有 `ToolsService.resolve` 的 patch 冲突**；其余各处（`systemPrompt` 段落/context、
`guard` 列表、注册的工具、面板载体）都天然可并存。

### 4.2 串行叠加的实际行为

设 `original` 是宿主真身，A 先装、B 后装：

```
宿主调用 resolve
  └─ B.hooked(context)                     ← 后装者先被调用
       ├─ original = A.hooked              ← B 的 original 其实是 A
       │    └─ A.hooked(context)
       │         └─ original.call(this)    ← 宿主真身，返回全量 toolSet
       │         └─ 用 A.allowed 收窄       ← 结果集 A
       └─ 用 B.allowed 再收窄结果集 A      ← 结果集 = A ∩ B
```

**结论：不是「先装的赢」，也不是简单覆盖，而是「外层作用于内层结果」**——
`filter` 模式下等价于**交集**；`defer` 模式下等价于**内层结果全保留 + 外层按自己的
`immediate` 名单打 `deferLoading`**。两种模式最终都让「模型真正拿到 schema 的工具」
收缩到**两者名单的交集**。

按两边源码逐字复刻的桩（`/tmp/twogate4.mjs`，本轮实际运行过）实测：

| 组合 | `view()` 里的工具数 | `bash` 在 view 里 | 模型真正拿到 schema 的工具 |
| --- | --- | --- | --- |
| ④ 只有 discovery（本仓）（默认 12 档） | 12 | ✅ | **12 个（含 `bash`）** |
| ⑤ 只有 activator `filter`（基础 8） | 8 | ❌ | 8 个（无 `bash`） |
| ⑥ 只有 activator `defer`（基础 8） | 14（全量，带 defer 标记） | ✅（defer 态） | 8 个（无 `bash`） |
| ① discovery（本仓）先 + activator 后 `filter` | 8 | ❌ | 8 个（无 `bash`） |
| ② discovery（本仓）先 + activator 后 `defer` | 12 | ✅（defer 态） | **8 个（无 `bash`）** |

三条要点：

1. **只要 activator 在场，`bash` 就拿不到 schema**——它的 `DEFAULT_POLICY.basicTools` 只有
   `read, glob, grep, write, edit, skill, ask_user_question, todo_write`（`dist/index.js:7-20`），
   没有 `bash`。这就是 2026-11-12「bash 不可见」的**真实机制**。
2. **`defer` 模式不救场**：它在 `view()` 保留全量，但对非 `immediate` 工具打 `deferLoading:true`，
   模型照样拿不到 schema；且 `immediate` 是 activator 自己的名单，所以 **discovery（本仓）默认档里的
   `present` / `read_image` / `tool_discovery` 会被一并 defer 掉**（即 `view()` 里在，schema 里不在）。
3. **`tool_discovery` 在 activator 在场时必然不可见**：`filter` 模式直接不在 `allowed`；
   `defer` 模式被标 `deferLoading`。这直接违反本会话的硬约束「`tool_discovery` 必须可见」——
   这条约束本身就是「不能同时装 activator」的决定性理由。

`README.md:133` 与 `AGENTS.md` 里写的「先装的赢」**是错的表述**，真实语义是
「外层作用于内层结果，模型侧收敛为交集」。

### 4.3 若要并存

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| A. discovery（本仓）只做索引不作过滤 | 关掉 `installAdmissionGating`，只保留索引段落 + `tool_discovery` + 面板 + guard | 屏蔽档失效（只剩 guard 拒执行）；`tool_discovery activate` 改不了声明 → 激活失效 |
| B. activator 只做索引不作过滤 | 让它 `disabled`，只用它的 `activate_tools` | 目录与声明强耦合，拆不开；`tool_discovery` 会被 defer 掉 |
| C. 让其中一个管「声明」，另一个管「执行」 | activator 管声明、discovery（本仓）只留 block guard + 面板 | 需改 discovery（本仓）代码剥离 gating；两者 guard 语义重叠 |
| D. 把 activator 的 `basicTools` 与 discovery（本仓）的 `defaultTools` 配成同一份名单 | 交集就等于单闸 | 两份策略要手动同步；`defer` 模式下 `tool_discovery` 仍需额外进 `immediate`——**不可靠** |

**当前建议**：**二选一**。本机已经实际做了这件事——activator 包不在 profile 里了（见 §5）。

---

## 5. 本机现状实测（2026-11-13 12:16–12:28）

| 检查项 | 结果 |
| --- | --- |
| `~/.dsh/profiles/web/node_modules/dsh-tool-activator/` | **不存在**（`ls` 报 No such file） |
| `node_modules/.pnpm` 里 | 无 activator |
| `package.json` 的 `dependencies` / `dsh.profile.bundles` | **两者都没有** `dsh-tool-activator`（`grep -n activator package.json` 空） |
| `pnpm-lock.yaml` | `grep -c tool-activator` = **0** |
| `cordis.patch.yml` | **仍有两段孤儿配置**：`618-621` 行 `- id: tool-activator / disabled: true / config: requireApproval: false`；`725-726` 行 `- id: tool-activator / disabled: false` |
| `package.json` / `pnpm-lock.yaml` mtime | 2026-11-13 12:16:05（本轮会话期间） |
| 本插件 | `node_modules/@dongasai/dsh-tool-discovery` → `link:/data/ai/dsh/dsh_tool_discovery`（符号链接在） |
| 本插件在 profile | `dependencies` ✅、`dsh.profile.bundles` ✅（第 24 项，32 个 bundle 之一） |
| 结论 | **discovery（本仓）已装且启用；activator 已从磁盘彻底移除**，只剩 `cordis.patch.yml` 两段孤儿配置 |

> 与 11-12 备份 `package.json.bak-20261112-pre-ovfork` 对比：备份里 bundles 同时含
> `@dongasai/dsh-tool-discovery` 与 `dsh-tool-activator`；当前只剩 discovery（本仓）。
> 即 **2026-11-13 12:16 那次 `pnpm` 操作把 activator 从 profile 里摘掉了**（与本轮会话同一时段）。

> 说明：`disabled: false` 那行是「启用」覆盖，但因为包已卸载，Loader 找不到 `name: dsh-tool-activator`，
> 这行现在是**死配置**，只会在启动日志里刷一条找不到 seed 的告警（或静默跳过，取决于 Loader 版本）。
> `disabled: true` 那行在 `618` 更早，会被 `725` 覆盖——两段共存且矛盾，属于清理对象。

**这意味着**：上一轮会话里模型看到的 `<available_tools>` 目录来自**旧进程**（那时 activator 还在），
不是当前磁盘状态。当前磁盘上 activator 已经没了。

**运行态实测**（经 GUI 页面直调 `GET /tool-discovery/data`，2026-11-13 12:32）：

```json
{
  "admission": { "installed": true },
  "counts": { "total": 172, "default": 12, "discoverable": 160, "blocked": 0 },
  "global": { "defaultTools": ["read","write","edit","glob","grep","bash","todo_write",
              "ask_user_question","skill","present","read_image","tool_discovery"], "blockedTools": [] },
  "workspace": { "default": [], "blocked": [] },
  "bash.bucket": "default",
  "tool_discovery.bucket": "default"
}
```

即：**discovery（本仓）正在运行、准入闸已装、`bash` 与 `tool_discovery` 都在默认档（应可见）**，
策略文件两层都是空增量 → 用的是 `cordis.patch.yml` 的出厂 12 个。
`~/.dsh/tool-discovery/global.json` 与 `.dsh/tool-policy.json` 都**不存在**，所以没有覆盖。

> 那为什么上一轮 `bash` 不可见？因为**那一轮跑在旧进程上**（activator 还在，交集把 `bash` 剔了）。
> 现在磁盘与进程都是 discovery（本仓）单闸，不存在交集问题。若重启后仍看不到 `bash`，
> 才需要按根 `AGENTS.md` FAQ 继续查（这时头号嫌疑会变成 activator 的残留配置被 Loader 复活）。

---

## 6. 选型建议

### 该用哪个

| 你的诉求 | 推荐 |
| --- | --- |
| 只想「省上下文」，不想维护策略文件 | **activator**（开箱即用，模型自己按需索取） |
| 想「按工作区/项目区分工具面」，且要人能拍板 | **discovery（本仓）**（三层策略 + 工作区继承 + 面板） |
| 想「某些工具永久禁止模型调用」 | **discovery（本仓）**（唯一有 `blocked` 档 + guard 的） |
| 想「前缀缓存不失效（省钱）」 | **activator**（`defer` + `tool_addition`，前提路由支持 `toolUpdate`） |
| 想「自然语言意图检索」（中文「定时提醒」） | **discovery（本仓）**（`tool_discovery` 有 fuzzy 匹配） |
| 团队多人/多项目共享一个 profile | **discovery（本仓）**（策略文件可入库、可 diff） |
| 要配置热生效、不重启 | **activator**（`.volatile()` schema） |

### 如果只能留一个

本机当前事实是**只剩 discovery（本仓）在跑**（activator 已于 2026-11-13 12:16 从 profile 摘除）。
若想换回 activator，需要：

1. `pnpm add dsh-tool-activator@0.7.0`，加回 `dsh.profile.bundles`；
2. 清理 `cordis.patch.yml` 里 `618-621` 那段 `disabled: true`（保留 `725` 的 `disabled: false`），否则两段矛盾；
3. 把 `basicTools` 补上 `bash`（默认 8 个里没有它）；
4. 从 bundles 摘掉 `@dongasai/dsh-tool-discovery`（否则交集，工具面按 §4.2 缩水）；
5. 重启 `dsh web`。

若想留在 discovery（本仓）（当前状态），建议做的收尾：

1. 删掉 `cordis.patch.yml` 里两段 `tool-activator` 孤儿配置（现在是死配置，会在启动时刷告警）；
2. `tool_discovery` 必须保持可见这条约束已经满足（运行态实测它在 `default` 档，见 §5）；
3. 若要防「策略文件被面板整体重写」导致工具掉出默认档，可在面板保存前先合并现有
   `defaultTools`，而不是无条件重写（这是 2026-11-12「bash 不可见」的另一条潜在路径，
   虽然那次真凶是交集）。

---

## 7. 更正与落地状态

本轮比对发现 **1 处实质错误**（机制表述），**已在 2026-11-13 当轮改完**：

| 位置 | 原表述 | 改后 |
| --- | --- | --- |
| `README.md:133` | 「串行叠加时先装的赢——本插件先装就会被 activator 的 gate 覆盖」 | ✅ 已改：外层作用于内层结果；`filter` 等价交集、`defer` 等价内层全留 + 外层打 defer |
| `AGENTS.md:28` / `:301`（原「与 activator 打架」FAQ） | 「串行叠加时**先装的赢**」 | ✅ 已改：交集语义 + 补 `tool_discovery` 硬约束 |
| `AGENTS.md:267`（排查顺序 ④） | 「串行叠加、先装的赢」 | ✅ 已改为「叠加后是**交集**」 |
| `AGENTS.md` FAQ「bash 不可见」第 2 条 | 「外层闸先收窄 → 内层本插件的 `bash` 放行也白搭」 | ✅ 已改为「两层叠加后模型侧收敛为交集」 |
| `probe/AGENTS.md` FAQ | 「先装的赢」 | ✅ 已改 |

另外已落地：根 `AGENTS.md` 新增硬约束条目——「`tool_discovery` 必须可见」意味着
**不能同时装 `dsh-tool-activator`**（它在 `filter` 与 `defer` 两种模式下都会让 `tool_discovery` 拿不到 schema）。

其余核对过的说法都成立：宿主 0.2.2 的 `assemble` 覆盖 `tools`（`dsh-system-prompt/lib/index.js:395-413`）、
discovery（本仓）的 `RESERVED`、activator 的 `defer` 模式、**两边**的 `sessionProjections` 持久化等。

---

## 8. 附：机制速查表

| 能力 | discovery（本仓） | activator 0.7.0 |
| --- | --- | --- |
| 常驻工具数（默认） | 12 | 8 + `activate_tools` + `run_code` |
| 真屏蔽档 | ✅ `blocked` | ❌ |
| 索引载体 | `systemPrompt.section` | `systemPrompt.context` + `variable` |
| 索引标签 | `<available-tools-index>` | `<available_tools>` / `<activated_tool>` |
| 目录粒度 | 逐工具（1 条 = 1 个工具名） | 逐 identifier（1 条 = 工具 / 显式分组 / `mcp.server`） |
| 已加载项是否留目录 | ❌ 消失 | ✅ 另列 `<activated_tool>` |
| 检索工具 | `tool_discovery`（fuzzy，两步） | `activate_tools`（精确，一步，要 `reason`） |
| 声明保头 | ❌ 每次重算 | ✅ `defer` + `tool_addition`（需 `toolUpdate`） |
| 激活持久化 | ✅ `sessionProjections`（host-only）+ 内存双读 | ✅ `sessionProjections`（硬依赖） |
| 策略持久化 | ✅ 磁盘 JSON（两层） | ✅ profile 配置 |
| 工作区感知 | ✅ | ❌ |
| 供应商分组 | ✅ 自动 + 约定表 | ❌ |
| 执行闸 | block 永久拒 | 未激活临时拒 |
| 管理界面 | 自建面板（HTTP 路由） | 官方 config form（Remote） |
| 配置热生效 | ❌ 需重启 | ✅ `.volatile()` |
| 依赖官方客户端包 | ❌ 无（自包含 IIFE） | ✅ 3 个 |
| 行数（Host） | 1214（`index.js`） | 5516（`dist/index.js`） |
| 测试 | `probe/probe.mjs` 80 断言（自研桩） | vitest 13 文件 327 用例（上游，未在 GUI E2E 验证） |
| 版本 | 0.1.0（私有） | 0.7.0（npm 公开） |
