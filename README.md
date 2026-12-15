# 工具发现（@dongasai/dsh-tool-discovery）

把「模型默认能看到并直接调用哪些工具」变成一份**可管理的策略**，其余工具退化成提示词里的一行索引，由模型用 `tool_discovery` 按需发现、激活。

- **三档**：默认（完整 schema）/ 可发现（只有一行索引）/ 屏蔽（不可见、不可调用）。
- **两层策略**：全局管理面板管所有工作区的底；工作区管理面板按目录覆盖，且只能加屏蔽、不能解全局屏蔽。
- **渐进发现**：可发现工具在系统提示词里只占「名字 — 一句话」，激活后才进模型声明，和 skill 的渐进披露同一套路数。

与 `dsh-tool-activator` 的区别：activator 是「先声明（延迟加载）、后激活」，配置是 profile 全局一份；本插件先把可用工具管起来（三档 + 工作区覆盖），再让模型按意图检索。

## 装法

作为本地 bundle 装进 profile（把 `<本仓库绝对路径>` 换成你本机的 clone 路径）：

```bash
cd ~/.dsh/profiles/web
# package.json: dependencies 加 "@dongasai/dsh-tool-discovery": "link:<本仓库绝对路径>"
#              dsh.profile.bundles 加 "@dongasai/dsh-tool-discovery"
ln -s <本仓库绝对路径> node_modules/@dongasai/dsh-tool-discovery
```

Host 半边（`index.js`）改完要重启 `dsh web`；浏览器半边（`client.js`）刷新页面即新。

## 两个管理面板

打开右侧栏的「更多」→ 指南卡片：

| 面板 | 页签 | 管什么 | 写到哪 |
| --- | --- | --- | --- |
| 工具·全局 | `tool-discovery-global` | 默认档名单、全局屏蔽、索引预算、**关闭自动发现（全局底）** | `$DSH_HOME/tool-discovery/global.json` |
| 工具发现·工作区 | `tool-discovery-workspace` | 当前会话所在工作区的追加默认 / 追加屏蔽、**关闭自动发现（本工作区）** | `<workspace>/.dsh/tool-policy.json` |

面板每行一个工具，点「默认 / 可发现 / 屏蔽」改档，按「保存」落盘。工具表由 Host 半边按 全局 → 工作区 → 会话激活 合成后给出，所以看到的就是生效结果。

「工具发现·工作区」页签正文由右侧栏槽位传入当前会话 id（`sidebar.right.pane.tab` 的 `sessionId` prop），**只管理当前会话所在工作区**，不提供工作区切换下拉；没有会话上下文时只读显示全局合成结果且保存被拒。

## 关闭自动发现（总开关）

面板顶部有一个 **「关闭自动发现」** 开关，**全局面板与工作区面板各一个**，工作区优先
（工作区没写过就跟随全局）。

**关闭的语义是「本插件整体退出」，等价于没装这个插件**——不是「换一套规则继续裁」。
因此关掉之后，除了本插件自己的入口工具，什么都不再被本插件处理：

| 关掉之后 | 会发生什么 |
| --- | --- |
| 所有已注册工具 | **原样直通**，完整 schema 进声明（本插件不再收窄任何工具） |
| 你此前屏蔽过的工具 | **同样直通**——插件退出了就无权继续裁上下文（工作区的屏蔽名单在关闭期间一并不生效） |
| 可发现索引 | **整段不生成**，而且连工具表都不再枚举：不再对上下文内容做任何发现处理 |
| `tool_discovery` | **唯一的例外，工具本身消失**：不进声明、`guard` 同步拒绝执行。它是本插件的入口，还留着就谈不上退出 |
| 档位列表 | 面板不再显示三档开关，每行只挂一枚「未参与」；分组头的「全部X」提示与整组设档按钮整排不出现；计数行也不再报三档 |
| 保存 | 照常可用，但**只回写磁盘上的原始名单**——关闭期间界面上没有档位可言，绝不拿它反推名单 |

**为什么连屏蔽也放开**：屏蔽名单本身也是本插件的策略。只关掉「可发现」而保留屏蔽，
等于插件仍在处理上下文，只是换了一种处理方式；而「卸载」的语义是插件根本不在场。
代价是关闭期间上下文可能明显变长（原本特意屏蔽的工具都回到了声明里），这是这个语义的必然结果。

关掉是「真的关掉」：磁盘上可能还写着 `tool_discovery` 在默认名单里（关掉之前就是这么用的），
但开关一关它照样消失，重新打开后自动恢复。存档字段：

- 全局：`$DSH_HOME/tool-discovery/global.json` 的 `autoDiscover`（默认 `true`，也可由 `cordis.patch.yml` 配）
- 工作区：`<workspace>/.dsh/tool-policy.json` 的 `autoDiscover`（不写 = 跟随全局）

只改名单、不传 `autoDiscover` 的保存不会重置这个开关（Host 侧沿用磁盘上的原值）。

## 配置（`cordis.patch.yml`）

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `defaultTools` | 12 个常用工具 | 全局默认档；磁盘上的 `global.json` 会覆盖它 |
| `blockedTools` | `[]` | 全局屏蔽 |
| `autoDiscover` | `true` | 自动发现总开关的全局底；工作区文件里的 `autoDiscover` 覆盖它 |
| `indexBudgetChars` | `12000` | 可发现工具目录（插件上下文消息）的字符预算（默认足够列出全量；超了先截摘要，再截行，最后只报数量） |
| `summaryChars` | `80` | 一行摘要的字符上限 |
| `workspacePolicyFile` | `.dsh/tool-policy.json` | 工作区策略文件的相对路径 |

## 策略三层

1. **屏蔽**：全局 ∪ 工作区，工作区只能加；
2. **默认**：会话激活 ∪ 工作区 `default` ∪ 全局 `defaultTools`；
3. **其余**：一律 `discoverable`。

工作区靠会话 `header.cwd` 识别；没有工作区（比如没有会话）时只看全局层。

### 三档的语义

| 档位（面板文案） | 内部 id | 模型侧表现 |
| --- | --- | --- |
| **默认可用** | `default` | 完整定义进声明，模型可直接调用 |
| **可发现** | `discoverable` | 不进声明，只在插件上下文消息的「可发现工具目录」里列出（名字 + 一句话摘要）；调 `tool_discovery` 激活后才可用 |
| **屏蔽** | `blocked` | **不注入目录**——声明与上下文里都没有它，模型看不到也调不到（再叠 guard 拒绝执行） |

面板上的三档开关都带 tooltip，鼠标悬停即可看到上表那句话。

### 档位来源角标（工作区面板）

工作区面板每行右侧多一枚角标，说明**这一档是谁定的**：

| 角标 | 含义 |
| --- | --- |
| `本工作区` | 这一档由当前工作区的 `.dsh/tool-policy.json` 单独设定（用自己的强调色边框） |
| `继承全局` | 这一档跟着全局策略走，当前工作区没动过它（包括「全局也没写、落在默认可发现」的兜底） |
| `会话` | 本会话里被 `tool_discovery` 激活，临时提到默认可用（只有带会话上下文时出现） |

角标由 Host 的 `originOf()` 给出，**判定顺序与 `bucketOf()` 逐条对齐**——档位怎么算出来，
来源就怎么报，不会出现「显示成本工作区设置、实际生效的是全局」这种错位。

### 插件入口工具（`NEVER_DISCOVERABLE`）

`tool_discovery` 自己是本插件的入口，它的档位规则和别人**不一样**：**可以是默认可用，也可以是屏蔽，
但不能是可发现**。原因很直接——它一旦不进声明，模型就没有任何入口去激活别的工具，
「可发现」对它等于调不到的死档。

因此：

- 面板上它只渲染 **默认可用 / 屏蔽** 两枚按钮，旁边挂一枚 `入口` 说明；「可发现」开关不出现，
  整组批量设档时也会跳过它（不会把它拖进可发现档）；
- **屏蔽是真的生效**：它从声明里消失、`tool_discovery` 的 guard 拒绝执行、可发现索引也不再输出
  （索引里的工具只能靠它激活，而它已经调不到了，再列一遍只会误导模型）；
- 想恢复时在面板上点回「默认可用」即可，不需要改文件；
- 从没被任何一层策略写过的场合，读侧兜底把它算成默认可用（来源角标如实报 `继承全局`）。

新增同类入口工具时**必须同步两处**：`index.js` 的 `NEVER_DISCOVERABLE` 与 `client.js` 的 `NEVER_DISCOVERABLE`。

## tool_discovery

| 参数 | 说明 |
| --- | --- |
| `query` | 名字片段或自然语言意图（「发信」「定时提醒」） |
| `name` | 精确名，优先于 `query` |
| `activate` | `true` 时把命中工具加载进本会话 |
| `limit` | 返回条数，默认 10、上限 20 |

匹配顺序：精确名 ＞ 前缀 ＞ 名字包含 ＞ 摘要包含 ＞ 说明包含。屏蔽工具永远不出现。

## 面板交互

| 行为 | 说明 |
| --- | --- |
| 悬停高亮 | 鼠标移到任一工具行或供应商分组头时，该行换底色（`.12s` 过渡，同一时刻只高亮一个）。底色用 `--dsw-alias-interactive-bg-hover-accent`（半透明叠加），浅色与深色主题下都看得见 |
| 三档切换 | 每行右侧三枚药丸按钮，悬停有 tooltip 说明该档在模型侧的效果 |
| 来源角标 | 工作区面板每行右侧显示这一档的来源（`本工作区` / `继承全局` / `会话`），「本工作区」用强调色边框；分组头也挂一枚 `本工作区 N`（N = 本组当前工作区单独设档的工具数），全局面板不挂 |
| 只看本工作区 | 工作区面板只列**这个工作区真会看到**的工具：别的工作区会话作用域上挂的项目 MCP（例如某个项目 `.mcp.json` 里的 `mcp__xxx__*`）不会窜进来。全局面板仍按设计列所有活会话的并集 |
| 入口工具 | `tool_discovery` 那行只渲染「默认可用 / 屏蔽」两枚按钮 + 一枚 `入口` 说明；不提供「可发现」档，整组设为可发现时会跳过它 |
| 关闭自动发现 | 标题栏下常驻一个开关：开启时说明「可发现工具在插件上下文消息的目录里列出」；关闭后标题挂 `自动发现已关闭` 角标、下方出现提示条。**数据面确认已关闭**（保存成功或磁盘上本来就关着）时，行内三档开关、分组头的「全部X」提示与整组设档按钮**整排不再渲染**，每行只挂一枚「未参与」，计数行也不再报三档——由 `AUTO_DISCOVER_HINT` 解释原因。只拨开关还没保存时列表照旧可编辑（草稿切开关与名单同一份保存）。入口工具那行保留 `自动发现已关闭` 来源角标（错误色虚线），说明它是随插件退出摘掉的 |
| 分组折叠 | 点分组头折叠/展开该供应商；分组头右侧有「全部设为 …」快捷开关；**顶部「全部收起 / 全部展开」按钮**一键切换当前可见分组（全展开时显示「全部收起」，全收起后变「全部展开」） |
| 分组状态提示 | 组内工具**档位一致**时，分组头挂一枚「全部默认可用 / 全部可发现 / 全部屏蔽」药丸（默认可用偏绿、屏蔽偏红、**可发现深灰底白字**——用主题反转色对，深色主题自动反转）；混档不挂。按草稿算，点开关或整组设档后立刻更新 |
| 按名过滤 | 顶部输入框按工具名实时过滤（区分大小写无关的子串匹配） |
| 注入消耗 | 可发现工具目录作为插件上下文消息进入模型历史（放在 system prompt 之后），每轮随历史重发；面板给一行**粗估**：`可发现工具目录 1.2 KB · ≈400 tokens/轮（已按 indexBudgetChars 截断，只列 12/64 个）；插件上下文消息，放在 system prompt 之后，随会话历史每轮重发。GUI 展开的条目与模型读到的正文同源（12 个）`。口径是中文 1.5 字/token、其余 4 字符/token，只作量级参考；关闭自动发现时如实说「不注入目录」 |

## 供应商分组

面板按工具的**供应商**分组展示。Host 的工具注册表**不记录 owner**（与 dsh-tools-viewer 落地时核实一致），识别分三层，命中即止：

1. **MCP 命名规则**：`mcp__server__tool` → `MCP · <server>`，按服务器分开；
2. **供应商命名约定表**（Host 半边 `VENDOR_RULES`）：每行是一个**真实 bundle id**——内核 / 工具发现（本插件自己的 `tool_discovery`）/ 官方 web（`@deepseek-ai/dsh-web` 的 `web_search`/`web_fetch`）/ 联网搜索（免费）（`dsh-free-search` bundle id `web-search-free`）/ gitea-task-issues / sidebar-terminal / cron / debug-web / setting-pro / qbittorrent（`@wuzhican/dsh-qbittorrent` 的 `qb_*`）/ MCP 资源 / cordis / teams / subagent / schedule / goal——先精确名、再前缀；
3. **register 拦截**：本插件加载之后注册的工具按注册方 fiber 名归组（兜住约定表没收录的新插件）；
4. 其余落「其他」。

**约定表 id 与拦截路径必须逐字一致**：约定表的 id 就是真实 bundle id（`web-search-free`），拦截捕获的插件名经 `prettifyName` 归一后也取同一形态——两条路径落到同一个供应商键，否则同一个供应商的工具会被拆到两组（这正是历史 bug：旧的 `search` 族把 `web` 与 `web-search-free` 两个不同供应商的工具混在一组，且与拦截的 `plugin:*` id 异形）。

**为什么约定表优先于拦截**：各插件 `apply()` 的相对顺序由模块导入竞速决定、不可靠——gitea-task-issues 若早于本插件加载，拦截就拿不到它的注册，`gitea_*` 会掉进「其他」。约定表保证已知工具的分组稳定，拦截只负责新插件。新增插件工具时在 `VENDOR_RULES` 补一行（client 半边的 `VENDOR_ORDER` 同步）。

分组头右侧有「全部设为 默认/可发现/屏蔽」快捷开关，对整组工具批量设档（随保存落盘）。

## 实现要点

| 环节 | 用的官方面 |
| --- | --- |
| 视图过滤 | **按 agent 收窄**：新宿主（0.3.0+）用 `agent.ctx.tools.restrict({ allow })`；0.2.2–0.2.x 用 `ToolsService.resolve` 收窄 `toolSet.view(agent)`；更老的宿主退回 `system-prompt/assemble` 瀑布 |
| 目录注入 | 不修改 system prompt：`agent/pre-step` 返回一条 `user/message`（宿主 `createUserMessage`），`source = { kind: 'tool-discovery', form: 'catalog', entries: [{ name, description }], digest, update? }`，正文含 `<available_tools>` 工具名+摘要列表，放在 system prompt 之后；GUI「上下文注入」显示为 `tool-discovery` 并可展开条目列表 |
| 目录去重/更新 | 对完整可发现集合算 sha256 digest，与**会话历史的 visible surface** 及本步已有消息比较：未变不重投；工具晚注册/策略改档下一步发 `update: true` 取代版；恢复会话同 digest 不重投；压缩移出可见面则重投；可发现列表清空（插件开启态）发空目录撤回；**关闭自动发现 / 入口被屏蔽时什么都不发且不枚举工具表** |
| 执行拒绝 | `ctx.tools.guard()`，只拦屏蔽档（总开关关闭时 `tool_discovery` 与其余非默认可用工具都在这一档） |
| 关闭自动发现 | 策略视图上的 `autoDiscover`（工作区覆盖全局）；关闭时 `bucketOf` **先于屏蔽名单**判定：除入口工具外一律 `default`（直通），不再注入可发现工具目录且不枚举工具表 |
| 工具表 | 新宿主：`ctx.tools.getAll()` ∪ `ctx.tools.getAll(agent)`；老宿主：`ctx.tools.schemas(agent)` |
| 工作区 | `ctx.workspaceRegistry.list()` + `session.header.cwd` |
| 面板数据 | `ctx.webServer.register` 两条路由；老宿主先过 `ctx.connection.requestRejection`，新宿主由路由默认 `auth: 'required'` 准入 |

### 为什么是「步级准入」而不是瀑布过滤

宿主 **0.2.2** 起 `SystemPrompt.assemble` 的返回值由宿主自己拼 tools：

```js
const tools = orderTools(collected, this.toolOrder, knownNames)
const assembly = { sections, contexts, variables }        // 不含 tools
const transformed = await this.ctx.waterfall(..., 'system-prompt/assemble', assembly, ...)
return { ...transformed, tools }                          // ← 瀑布改的 tools 被覆盖
```

0.2.0-rc.2 是 `return transformed`，所以在瀑布里改 `assembly.tools` 曾经有效。
0.2.2 之后那条路被收回：**索引段落、guard 照常，但「隐藏工具」整个失效**——这正是
「插件装了却没效果、模型还是能看到全部工具」的根因。

可用的替代面是 agent-loop 的 preStep 顺序：

```
tools.resolve({ agent, ... })  →  systemPrompt.assemble({ ..., toolSet })
```

声明最终来自 `toolSet.view(agent)`（`dsh-tools` 的 tool provider 调
`this.definitions(scope, toolSet)`）。0.2.x 路径下本插件包住 `ToolsService.resolve`，
按 agent 收窄它返回的 view。要点：

- **只收窄准入，不动注册表**：`ctx.tools.schemas()`、面板、其他读者看到的仍是完整工具面；
- **失败开放**：没登记过的 agent 一律不收窄；`dispose` 之后不再收窄；
- **惰性现算**：宿主 resolve 先于 assemble 跑，第一次准入时名单还没算过，
  闸门内置 resolver 现场按策略算一份（否则全新会话的第一步会漏出全部工具）；
- **降级可见**：宿主没有 `resolve` 时 `admission.installed === false`，
  面板数据里带这个字段，过滤退回老的瀑布路径。

三处**失败开放**：组装瀑布、guard、索引段落出错时都保持原样，宁可多给工具也不让一轮请求失败。

### 0.3.0：工具执行器改成根注册表

DSH **0.2.3-alpha.2** 起 `ToolsService.resolve()`、`schemas()`、`ResolvedToolSet` 被整体移除
（见宿主 `docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots`）。模型声明改为 agent-loop 在每步
开始时 `ToolStep.capture(ctx.tools, agent)`，也就是**只读 `getAll(agent)`**，没有任何可包的
`resolve` 了。新宿主因此改走另一条官方机制：

```js
agent.ctx.tools.restrict({ allow: [...默认档, 'tool_discovery'] })   // 隐藏其余继承工具
```

要点：

- **限制只作用于该 agent 继承来的工具**；agent 自己作用域注册的项目 MCP 不受 allow/deny 过滤，
  这是宿主语义（它本来也进不了本插件的可发现档）。
- **allow 必须点名已存在的继承工具**，名字取自 `ctx.tools.names(agent).restrictable`（含 agent preset / 祖先作用域注册的 read/write/bash）；只用无作用域 `getAll()` 会在预设工具上不全，会把它们一起藏掉，宿主没有 `names()` 时失败开放、不装限制。
  `run_code` 是 PTC 入口，`restrict()` 禁止点名，始终排除。
- **限制变化会同步发 `tools/change`**，监听器回头又调 `syncAdmission`；闸门在 `restrict()` 返回前
  先登记 `pendingKey`，同一份名单的重入直接返回，避免递归。
- **目录注入不受限制影响**：`getAll(agent)` 已被 allow 过滤，可发现档会被藏掉，所以
  目录/检索/面板都改用「无作用域 `getAll()` ∪ `getAll(agent)`」的全集。
- **`requestRejection` 也一并移除**：0.3.0 的 `connection` 没有这个方法，手工再拦一次会让
  两条面板路由全部 403；新宿主不再调用它（路由 `auth` 默认 `required` 已做准入）。

## 已知边界

- **激活持久化（v0.2 已做）**：激活集合挂在 session projection（key `tool-discovery:activation`），
  状态 `{ tools: string[] }` 随会话日志 fold，重启宿主 / 恢复会话后激活不丢。落日志的载体是
  `tool_discovery` 自己的 `tool/result.meta`（`presentationMeta` 投影），带的是**全量**名单
  （宿主硬规则：携带状态的事件必须带改完之后完整的状态）。
  宿主没有 `sessionProjections` 的老环境自动退化成进程内 Map，行为与 v0.1 一致。
- **PTC 模式**：模型只看到 `run_code`，索引与激活语义未适配；目前只保证 native 模式。
- **中途激活改请求头**：激活后下一轮才进声明；没做 `defer_loading` + `tool_addition`，所以会重算一次请求头。
- **与 activator 打架**：两者都改工具声明，同时开启会互相削弱，建议二选一。
  新宿主上本插件用 `restrict()`，activator 若仍用旧宿主 API 则根本装不上；两者都升级后
  叠加语义是「限制取交集」，同样建议二选一。
  **实测（2026-11-13，宿主 0.2.2-rc.1，对照 activator 0.7.0 源码复刻的桩）**：activator 也包了
  `ToolsService.resolve`。两层叠加**不是「先装的赢」，而是「外层作用于内层结果」**——
  `filter` 模式下等于交集，`defer` 模式下等于内层全保留 + 外层按自己的 `basicTools` 打
  `deferLoading`。两种模式最终都让「模型真正拿到 schema 的工具」收缩成两边名单的交集。
  activator 的默认 `basicTools` 不含 `bash` 与 `tool_discovery`，所以两者共存时这两个工具都会失去
  schema（`tool_discovery` 失声明 = 本插件不可用）。详见 [`docs/vs-tool-activator.md`](docs/vs-tool-activator.md)。
- **工作区面板只跟当前会话走**：不再有工作区下拉；目标工作区由会话 cwd 解析（`workspaceRegistry` 只做校验兜底）。没有会话上下文时面板只读且保存被拒。
- **工作区面板的工具表按工作区收敛**：项目 MCP 是**会话作用域**挂载的（`@dongasai/dsh-project-mcp` 按会话 cwd 找 `.mcp.json`），所以 A 项目会话里的 `mcp__xxx__*` 不会出现在 B 工作区的面板里——那工具在 B 会话里本来就不存在，改档位只会写进一个永不生效的名单。全局面板（不带会话上下文）仍并所有活会话，这样 agent preset 挂在会话作用域上的工具也编辑得到。
- **准入名单在新宿主上是「换限制」而不是「每步钩子」**：`restrict` 在模型步骤开始前就被捕获，
  所以面板保存策略、`tool_discovery` 激活、`tools/change` 都会立刻换掉限制（下一步生效）；
  外部手改策略文件没有事件，会晚一步（下一次组装之后）生效。
- **不修改 system prompt**：可发现工具目录本身走 DSH 的上下文注入体系——`agent/pre-step` 返回 `form: 'catalog'` 的插件消息，由宿主落为 `user/message` 会话事件并放在 system prompt 之后；模型在消息正文读到工具名+摘要，GUI 在「上下文注入」列表看到 `tool-discovery` 并展开结构化条目（`source.entries`）。没有 system prompt 段落，也没有「清单只在 source、模型看不到」的假注入。
- **由宿主 `createUserMessage` 构造**：本插件是 `link:` 安装时从模块路径解析不到 `@deepseek-ai/dsh-llm`，会改从宿主进程入口 / profile 依赖树解析；三条锚点全落空时只 warn 一次、不投消息（其余策略不受影响），**不会**手搓一个「同形状」对象。
- **改 Host 半边要重启 `dsh web`**：模块已被进程缓存，改 `index.js` / `cordis.patch.yml` 后刷新页面没用；只改 `client.js` 才是刷新页面即生效。

## 探针

```bash
node probe/probe.mjs      # Host 半边：252 项断言
node probe/modern.mjs     # 新宿主（0.3.0+）路径：29 项断言（restrict / getAll / 目录注入 / 面板 / 关闭）
node probe/client.mjs     # 浏览器半边：144 项断言（UI 文案 / 角标 / 悬停 / 入口工具两档 / 分组状态提示 / 分组来源提示 / 顶部折叠按钮）
node probe/universe.mjs   # 供应商分组模拟
```

桩 ctx + 真文件系统，覆盖：默认档过滤、可发现工具目录的 pre-step 注入/去重/更新/撤回与预算截断、`tool_discovery` 检索与激活、屏蔽 guard、工作区覆盖、全局文件覆盖、两条面板路由、工具来源自动感知（含「先注册后挂钩」的兜底用例），步级准入闸（0.2.2 路径：放行/挡住/激活后进声明/工作区屏蔽/新 agent 首步收窄/全新会话首次 resolve/dispose 失败开放/老宿主降级）、**入口工具语义**（全局/工作区/插件配置三处 blocked 都真的把它们从声明里摘掉、面板数据面与落盘一致、永不出现在可发现目录与可发现档）、**档位来源角标**（继承全局 / 本工作区 / 会话，origin 与 bucket 逐条自洽）、以及激活持久化（projection 注册 / 全量 meta 投影 / fold 恢复 / 重启后自日志还原 / 无服务降级）。当前 252 项断言。
