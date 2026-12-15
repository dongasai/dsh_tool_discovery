# 工具发现（@dongasai/dsh-tool-discovery）

DSH 默认把**所有已注册工具**的完整 schema 交给模型。工具一多，声明就膨胀，模型也容易在不熟悉的工具上乱试。本插件把「模型默认能看到并直接调用哪些工具」变成一份可管理的策略：

- **默认可用**：完整定义进声明，模型可直接调用。
- **可发现**：不进声明，只在插件上下文消息的「可发现工具目录」里占一行（名字 + 一句话）；模型用 `tool_discovery` 检索并激活后才进声明。
- **屏蔽**：声明与目录里都没有，执行时还有 guard 兜底拒绝。

策略有两层：全局面板管所有工作区的底，工作区面板按项目覆盖。与用终端改配置、或让 agent 自己判断该用哪个工具相比，差别在于**谁在改**、**归因在哪**、**有没有密钥**：这里没有密钥，策略就是两份 JSON 文件，面板只负责把它们写对。

| 文档 | 只写 | 不写 |
| --- | --- | --- |
| README（本文） | 怎么装、怎么用、界面、协议、排错、验证、边界 | 设计取舍、给 agent 的约束 |
| [AGENTS.md](AGENTS.md) | 给 agent 的维护约束、命令、改动连带项 | 用户用法 |
| [probe/AGENTS.md](probe/AGENTS.md) | 测试层约定、桩的保真要求、用例分布 | 用户用法 |

> 本仓库暂无独立的 `IMPLEMENTATION.md`；设计取舍写在源码注释与 [docs/vs-tool-activator.md](docs/vs-tool-activator.md) 里，历史变更看 GitHub 的提交记录。

## 功能

**页面能力**

- 左侧栏「工具自动发现」面板：管理所有工作区继承的默认可用名单、全局屏蔽、目录预算，以及「关闭自动发现」总开关。
- 右侧栏「工具发现·工作区」页签：只管理当前会话所在工作区的覆盖，每行标出档位来源（本工作区 / 继承全局）。
- 按供应商分组，支持按工具名过滤、整组设档、全部收起 / 展开、刷新与保存。

**模型能力**

- 每步注入一份可发现工具目录（`<available_tools>`：名字 — 一句话），放在 system prompt 之后，不修改 system prompt。
- `tool_discovery` 支持按名字片段或自然语言意图检索，`activate:true` 后把工具加载进当前会话声明。
- 激活状态随会话持久化，重启宿主后仍有效。

**不提供什么**

- 已发布到 npm：`dsh plugin --profile web add @dongasai/dsh-tool-discovery@0.3.5`。
- 没有删除工具、改工具 schema 的能力；只决定「模型能不能看到 / 调用」。
- 不修改 system prompt，也不额外占用 `runtime-context` 行。

## 快速开始

### 1. 装插件

本包已发布到 npm（[`@dongasai/dsh-tool-discovery`](https://www.npmjs.com/package/@dongasai/dsh-tool-discovery)），也支持本地路径与 git 源。三种方式任选一种。

#### 方式一：Web 界面（推荐）

DSH Web → 左侧栏**插件** → **添加插件** → 填入本仓库绝对路径或下面的 git 地址 → **安装** → 装完点**立即启用**。

仓库地址：https://github.com/dongasai/dsh_tool_discovery

- 「添加插件」接受包名、Git 地址、压缩包、**本地绝对路径**。
- 装完不点**立即启用**，就只是「装着但没启用」。
- 侧栏「插件」页才能装和开关；**设置 → 内置插件**里的清单是只读的。

#### 方式二：命令行 · npm 或 git 源

```bash
dsh plugin --profile web add @dongasai/dsh-tool-discovery@0.3.5
# 或 git 源，钉到同一个发布 tag
dsh plugin --profile web add github:dongasai/dsh_tool_discovery#v0.3.5
# 或
dsh plugin --profile web add git+https://github.com/dongasai/dsh_tool_discovery.git#v0.3.5
```

装进来的是**副本**，之后改本仓库代码不影响已装副本（想边改边用走方式三）。

#### 方式三：命令行 · 本地目录（link，开发）

```bash
dsh plugin --profile web add link:<本仓库绝对路径>
```

装成 `link:` 依赖，代码改动立刻就是「已装的那份」。

#### 四条通用坑

1. `--profile` 必填，不写会报 `required option '--profile <name> not specified'`。
2. 只加依赖、不把 `@dongasai/dsh-tool-discovery` 放进 profile 的 `dsh.profile.bundles`，等于「装了不挂载」。
3. git spec 必须带 `github:` 或 `git+` 前缀；`git@github.com:...` 这种 scp 写法会被 pnpm 当路径，装出死链。
4. 钉版本的 tag 必须真实存在；本仓库当前 tag 是 `v0.3.5`，对应 `package.json` 的 `0.3.5`。

### 2. 首次配置

装好启用后，默认策略已经可用：12 个基础工具默认可用，其余全部可发现。

| 情况 | 界面显示 | 你要做什么 |
| --- | --- | --- |
| 刚装好，还没配 | 全局面板里 12 个「默认可用」，其余「可发现」 | 直接打开项目会话试；需要调再打开面板 |
| 想所有项目统一 | 全局面板「工具自动发现」 | 改全局默认 / 屏蔽，保存 |
| 某个项目单独收紧 | 右侧栏「工具发现·工作区」 | 该工作区里追加屏蔽；工作区只能加，不能解全局屏蔽 |
| 想彻底不用本插件 | 面板顶部拨「关闭自动发现」 | 保存；下一轮请求起所有工具原样进声明 |

默认值：`indexBudgetChars` 12000、`summaryChars` 80、`autoDiscover` 开启。全局策略落在 `$DSH_HOME/tool-discovery/global.json`（默认 `~/.dsh/tool-discovery/global.json`），工作区策略落在 `<工作区>/.dsh/tool-policy.json`。

### 3. 确认它真的在工作

命令行看一眼合成后的 profile 树（不启动服务）：

```bash
dsh --profile web --dump-config | grep -A1 tool-discovery
```

期望看到：

```yaml
- id: tool-discovery
  name: '@dongasai/dsh-tool-discovery'
```

运行中的实例要**重启**才会加载插件行。重启后打开任意会话：

1. 右侧栏页签出现「工具发现·工作区」，左侧栏出现「工具自动发现」图标。
2. 会话里出现一条「上下文注入 · tool-discovery」，展开是工具名 + 一句话。
3. 模型侧的声明只剩默认档；让模型调用 `tool_discovery` 搜一个可发现工具，能返回匹配项。

## 界面长什么样

### 全局面板（左侧栏）

入口：左侧栏「工具自动发现」图标（`sidebar.panellist`，id `tool-discovery-global`，order 30）；点开后主区内容注册在 `main` 槽位，key 同为 `tool-discovery-global`。

| 区域 | 内容 | 默认 / 行为 |
| --- | --- | --- |
| 标题栏 | 标题、档位计数（`共 N · 默认可用 X · 可发现 Y · 屏蔽 Z`） | 计数按**草稿**算，改档立刻变 |
| 标题栏按钮 | 全部收起 / 全部展开、刷新、保存 | 保存中按钮显示「保存中…」 |
| 总开关行 | 「关闭自动发现」+ 当前状态 | 点击只改草稿；保存后下一轮生效 |
| 注入消耗 | `可发现工具目录 1.2 KB · ≈400 tokens/轮`（粗估） | 超预算时补「已按 indexBudgetChars 截断，只列 12/64 个」 |
| 过滤框 | `按工具名过滤…` | 大小写不敏感；清空即恢复全部 |
| 供应商分组头 | 供应商名、数量、整组状态药丸、`全部设为默认可用/可发现/屏蔽` | 整组同一档时才挂「全部X」药丸；点分组头折叠 |
| 工具行 | 工具名、一句话摘要、三档开关 | `tool_discovery` 只渲染「默认可用 / 屏蔽」两档，并挂「入口」说明 |

**空态与失败**：数据没回来时显示「正在读取工具表…」或「没有读到工具表。」；请求失败时在同一位置显示错误文本（`role="alert"`）。保存成功提示「已保存（<路径>）。下一轮请求生效。」。

**关闭自动发现后的形态**：标题旁挂「自动发现已关闭」，三档开关整排消失，每行改挂「未参与」，整组设档按钮不渲染，列表仅作参考、不可编辑。

### 工作区页签（右侧栏）

入口：右侧栏页签「工具发现·工作区」（`tool-discovery-workspace`，`priority: 'builtin'`），正文绑定 `sidebar.right.pane.tab` 传入的 `sessionId`，不提供工作区切换。

| 区域 | 与全局面板的差异 |
| --- | --- |
| 标题 | 「工具发现·工作区」 |
| 目标行 | 显示当前会话解析出的工作区路径；会话没有 `cwd` 时显示「（未选择）」并拒绝保存 |
| 说明 | 只管理当前工作区；工作区只能追加屏蔽，不能解全局屏蔽 |
| 行角标 | 每行挂来源：`本工作区` / `继承全局` / `会话` / `自动发现已关闭` |
| 分组头 | 额外挂「本工作区 N」药丸，表示本组有几个工具的档位由当前工作区单独设定 |

工作区页签的保存目标是 `<工作区>/.dsh/tool-policy.json`；没有工作区目录时会报「当前会话没有工作区目录，无法保存工作区策略。」。

### 看不见的行为

- 面板每次打开都会 `GET /tool-discovery/data`；不轮询、不自动刷新，点「刷新」才重拉。
- 改档只改本地草稿；不点保存不会写盘，也不会影响模型。
- 整组设档对 `tool_discovery` 自动跳过「可发现」；入口工具永远只有两档。
- 保存时写的是当前草稿里**全部**默认可用与屏蔽名单，不是增量 diff。

## 三档策略与目录注入

### 档位判定

判定顺序（高 → 低）：

| 优先级 | 规则 | 结果 |
| --- | --- | --- |
| 1 | 全局 `blockedTools` ∪ 工作区 `blocked` | 屏蔽 |
| 2 | 会话激活 ∪ 工作区 `default` ∪ 全局 `defaultTools` | 默认可用 |
| 3 | 其余 | 可发现 |

两条硬规则：

- `tool_discovery` 是入口，**永远不能是「可发现」**（否则模型没有入口去激活别的工具）；它可以是默认可用或屏蔽。
- `run_code` 是 PTC 传输层，恒不进目录，也不会被当作可发现档。

### 关闭自动发现 = 插件退出

拨到关闭并保存后，语义是「这个插件没装」：`bucketOf` 在屏蔽判定之前直通，所有已注册工具（**包括此前屏蔽过的**）都按默认可用完整进声明；唯一消失的是 `tool_discovery` 自己；上下文里不再注入目录。工作区开关覆盖全局开关。

### 可发现目录

每个模型步骤开始时，`agent/pre-step` 会按当前可发现集合算一份目录：

- 仅当集合变化（sha256 digest 不同）才注入；变化后的消息带 `update: true`，表示取代本会话更早的目录。
- 目录清空（例如全部激活）且此前发布过，会发一条空目录作废旧清单。
- 正文受 `indexBudgetChars` 约束，按「摘要 → 只剩名字 → 只报数量」降级，不静默截断。
- `source = { kind: 'tool-discovery', form: 'catalog', entries: [{ name, description }], digest, update? }`；正文与 `entries` 同源，GUI 展开看到的就是模型读到的那份。
- 关闭自动发现或入口工具被屏蔽时，什么都不注入，也不枚举工具表。

正文形态：

```text
<system-reminder>
以下工具未默认加载，模型看不到它们的完整定义。需要时先调 tool_discovery（query 或 name），确认后带 activate:true 再调一次，工具就会出现在你的声明里。

<available_tools>
- web_search — 检索公开网页，返回标题与链接。
- memory_edit — 对一条记忆做精确字符串替换。
</available_tools>
</system-reminder>
```

### 宿主版本差异

| 宿主 | 收窄方式 | 说明 |
| --- | --- | --- |
| 0.3.0-rc.2 | `agent.ctx.tools.restrict({ allow })` | 名字取自 `ctx.tools.names(agent).restrictable`（含 preset / 祖先作用域）；宿主缺这份 API 时失败开放，不装限制 |
| 0.2.2 – 0.2.x | 包 `ToolsService.resolve` 收窄 `toolSet.view(agent)` | 老路径，保留兼容 |
| ≤ 0.2.1 | `system-prompt/assemble` 瀑布过滤 | 代码保留的降级路径；**不在本版本的支持范围内**（见下） |

本包在 `package.json` 的 `engines.dsh` 里把 DSH 版本固化为 `>=0.2.2-rc.1 <=0.3.0-rc.2`。DSH 启动时用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 判定，不在范围内会直接拒绝加载（`incompatible-version`），不会带着不兼容的 API 静默运行。DSH 升级到 0.3.0-rc.3 或 0.3.0 正式版后，需要先更新这里的范围再升级 DSH。

## 结构

| 文件 | 作用 |
| --- | --- |
| [index.js](index.js) | Host 半边：三档策略、目录注入、准入、屏蔽 guard、`tool_discovery`、两条面板路由 |
| [client.js](client.js) | 浏览器半边：左侧栏全局面板、右侧栏工作区页签（手写 bundle，由 Host 直接读盘发出） |
| [cordis.patch.yml](cordis.patch.yml) | bundle 装配行：插入 `tool-discovery` 插件与默认配置 |
| [probe/probe.mjs](probe/probe.mjs) | 主机桩探针：旧宿主 API 路径 |
| [probe/modern.mjs](probe/modern.mjs) | 主机桩探针：0.3.0 `restrict` / `getAll` 路径 |
| [probe/client.mjs](probe/client.mjs) | 浏览器半边探针（最小 React 桩） |
| [probe/universe.mjs](probe/universe.mjs) | 真实工具名快照的供应商分组模拟 |
| [AGENTS.md](AGENTS.md) / [probe/AGENTS.md](probe/AGENTS.md) | 维护约束与测试层约定 |

Host `inject`：`tools`、`agents`、`webServer`、`connection`、`workspaceRegistry`。

可选服务：`sessionProjections` 通过 `ctx.inject` 挂载。宿主没有它（老宿主 / 探针桩）时，激活状态退化成进程内 `Map`，重启即丢；有它时随会话日志 fold 恢复。

扩展点占用：

| 扩展点 | 注册物 | 条件 |
| --- | --- | --- |
| `agent/pre-step` | 可发现目录注入（waterfall） | 自动发现开启且入口未被屏蔽 |
| `agent/created` | 按策略装准入限制 | 恒占用 |
| `tools/change` | 刷新所有活 agent 的准入名单 | 恒占用 |
| `agent/disposed` | 清理限制与会话状态 | 恒占用 |
| `system-prompt/assemble` | 老宿主（<0.2.2）的瀑布过滤 | 仅宿主无 `tools.resolve` 且无 `getAll` |
| `tools.guard` | 拒绝屏蔽档执行 | 恒占用 |
| `tools.register` | `tool_discovery` 工具 | 恒占用 |
| `webServer.register` | `GET /tool-discovery/data`、`POST /tool-discovery/policy` | 恒占用 |
| `main`（客户端槽位） | key `tool-discovery-global` | 恒占用 |
| `sidebar.panellist` | id `tool-discovery-global`、order 30 | 恒占用 |
| `sidebarRightTabs.register` | id/kind `tool-discovery-workspace`、`priority: 'builtin'`、guide order 31 | 恒占用 |
| `sidebar.right.pane.tab` | key `tool-discovery-workspace` | 恒占用 |

**不占**：system prompt 段落、`runtime-context` 行、任何工具执行包装层。以上的槽位注册都是无条件占用，没有 `patterns` 条件或动态撤占。

## 线上协议

两条路由都由 Host 的 `webServer.register` 以 `kind: 'exact'` 注册。请求体是 JSON（`content-type: application/json`），响应统一 `content-type: application/json; charset=utf-8`、`cache-control: no-store`。

### GET /tool-discovery/data

查询参数（都可选）：

| 参数 | 含义 |
| --- | --- |
| `sessionId` | 工作区视图：按该会话解析工作区，只并同一工作区的活 agent |
| `workspacePath` | 显式指定工作区路径，与 `sessionId` 二选一或并用 |

不带任何参数 = 全局面板：全局策略 + 所有活 agent 的工具并集。

成功响应（截断示例）：

```json
{
  "ok": true,
  "sessionId": null,
  "workspacePath": null,
  "workspaces": [{ "id": "...", "path": "/path/to/ws", "title": "ws" }],
  "sessions": [{ "id": "...", "cwd": "/path/to/ws" }],
  "autoDiscover": { "enabled": true, "origin": "global", "global": true, "workspace": null },
  "global": { "defaultTools": ["read"], "blockedTools": [], "autoDiscover": true, "indexBudgetChars": 12000, "summaryChars": 80 },
  "workspace": { "default": [], "blocked": [], "autoDiscover": null, "indexBudgetChars": null },
  "counts": { "total": 120, "default": 12, "discoverable": 108, "blocked": 0 },
  "injection": {
    "available": true,
    "tools": 108,
    "budgetChars": 12000,
    "truncated": false,
    "catalog": { "chars": 4200, "approxTokens": 1200, "tools": 108 },
    "totalApproxTokens": 1200
  },
  "admission": { "installed": true },
  "tools": [{
    "name": "web_search",
    "bucket": "discoverable",
    "origin": "none",
    "summary": "检索公开网页，返回标题与链接。",
    "source": { "id": "web", "kind": "local", "label": "官方 web" }
  }]
}
```

失败：`405 { "ok": false, "error": "method-not-allowed" }`；老宿主不可信来源 `403`（空体）；收集异常 `500 { "ok": false, "error": "collect-failed", "message": "..." }`。

### POST /tool-discovery/policy

请求体：

```json
{
  "scope": "workspace",
  "workspacePath": "/path/to/ws",
  "value": {
    "default": ["read", "bash"],
    "blocked": ["danger_tool"]
  }
}
```

- `scope` 只能是 `global` 或 `workspace`；`workspace` 必须带 `workspacePath`。
- 全局写 `$DSH_HOME/tool-discovery/global.json`，工作区写 `<workspacePath>/.dsh/tool-policy.json`。
- `value` 里不带 `autoDiscover` 表示「不动开关」，沿用磁盘原值。
- 写盘是「临时文件 + rename」的原子写。

成功：

```json
{ "ok": true, "scope": "workspace", "path": "/path/to/ws/.dsh/tool-policy.json" }
```

本地错误码：

| HTTP | `error` | 含义 |
| --- | --- | --- |
| 400 | `bad-scope` | `scope` 不是 `global` / `workspace` |
| 400 | `missing-workspace` | 工作区写入缺 `workspacePath` |
| 400 | `write-failed` | 读请求体或落盘失败，`message` 带原因 |
| 405 | `method-not-allowed` | 方法不对 |
| 500 | `collect-failed` | 仅 `GET /data` 的收集异常 |

没有 op 白名单，也没有任意 URL 透传：两条路由只做上面两件事。没有上游服务，因此没有「上游状态码 → 本地 code」的映射表。

## 安全模型

1. **路由准入**：0.3.0+ 依赖 `webServer` 路由默认的 `auth: 'required'`；0.2.x 额外手工调用 `ctx.connection.requestRejection(req)`。未认证请求到不了 handler。
2. **写路径固定**：只会写全局策略文件与 `<workspacePath>/.dsh/tool-policy.json` 两个位置，不接受任意路径。
3. **执行兜底**：屏蔽档不仅从声明里消失，`tools.guard` 还会拒绝执行；模型即使拿到旧声明也调不动。
4. **无密钥**：插件不读、不存任何凭据；策略文件是明文 JSON。

**这不是什么**：不是权限隔离。能打开 GUI、能改本机文件的用户，本来就能直接编辑这两份 JSON 或换一个插件；本插件管的是「模型看到什么」，不是「谁能操作宿主」。

## 与 Agent 的关系

给模型的工具只有一个：

| 参数 | 类型 | 含义 |
| --- | --- | --- |
| `query` | string | 名字片段或自然语言意图，如 `mail`、`管理定时提醒` |
| `name` | string | 精确工具名，优先于 `query` |
| `activate` | boolean | 命中的工具（或唯一的那个）加载进本会话声明 |
| `limit` | number | 最多返回几个匹配，默认 10，夹在 1–20 |

隔离规则：

- 激活集合按**会话**记，不同会话互不影响；随会话投影持久化。
- 屏蔽工具既不出现在目录里，也不会被 `tool_discovery` 返回。
- PTC 根注册表下模型只看到 `run_code`，目录与激活不适用（未适配）。
- `agent` 自己作用域里注册的工具（例如项目 MCP）不受 `restrict` 的 allow/deny 过滤，这是宿主语义。

界面与模型的差异：界面能看到三档全部工具并改档；模型只看得到默认档的完整定义，以及可发现档的「名字 + 一句话」。界面改档后，下一轮请求才生效。

## 排错

先看面板里的错误文本（`role="alert"` 的那行），再看「上下文注入」里有没有 `tool-discovery`，最后才翻宿主日志。

| 症状 | 原因 | 处置 |
| --- | --- | --- |
| 装完面板不出现 | 没点「立即启用」，或没重启宿主，或页面没刷新 | 启用 → 重启 `dsh web` → 刷新页面 |
| 面板报 `JSON.parse: unexpected end of data` | 0.3.0 上跑 0.3.2 及更早版本：`requestRejection` 已移除，路由 403 空体被当 JSON 解析 | 升级到 0.3.5+ 并重启 |
| 会话里没有「上下文注入 · tool-discovery」 | 旧版插件在 0.3.0 上调已移除的 `ctx.tools.schemas()`，异常被失败开放吞掉 | 升级到 0.3.5+；面板 `admission.installed` 应为 `true` |
| 模型仍能看到全部工具 | 准入没装上（老宿主降级），或自动发现被关 | 看数据面 `admission.installed`；检查总开关 |
| 工具整组显示在「其他」 | 插件比本插件加载早，register 拦截没捕到，且约定表缺这一家 | 在 `VENDOR_RULES` 补一行并重启（已覆盖常见插件） |
| 改了档位、保存后没变化 | 策略下一轮请求才生效；外部手改策略文件没有事件，会晚一步 | 等下一轮 / 重新发一条消息；外部改完可点刷新 |
| 工作区面板保存报「当前会话没有工作区目录」 | 会话没有 `cwd`，或工作区未登记 | 从项目目录打开会话后再试 |
| 工作区里把全局默认工具设成「可发现」不生效 | 生效名单是并集，工作区只能加、不能把全局默认降级 | 到全局面板改，或屏蔽它 |
| `tool_discovery` 搜不到某工具 | 它是默认档（本来就在声明里）或屏蔽档（永不出现在目录） | 到面板确认档位 |
| 关闭自动后发现所有工具都回来了 | 预期语义：插件整体退出，连屏蔽名单都直通 | 需要屏蔽就保持开启 |
| 和 `dsh-tool-activator` 同装后工具变少 | 两层闸叠加取交集 | 二选一；详见 [docs/vs-tool-activator.md](docs/vs-tool-activator.md) |
| 注入消耗很大 | 可发现工具多、摘要长，目录随历史每轮重发 | 调小 `indexBudgetChars` / 减少可发现工具 |
| PTC 会话里没有目录与激活 | PTC 根只暴露 `run_code` | 未适配；用 native 根 |
| 改了 `index.js` 但没变化 | Host 半边模块已被进程缓存 | 重启 `dsh web`；只改 `client.js` 才是刷新页面生效 |

## 怎么验证

### 命令行

| 命令 | 期望 |
| --- | --- |
| `node --check index.js && node --check client.js` | 无输出退出码 0 |
| `node probe/probe.mjs` | 末尾 `probe: 252 项全部通过` |
| `node probe/modern.mjs` | 末尾 `modern probe: 29 项全部通过` |
| `node probe/client.mjs` | 末尾 `client probe: 144 项全部通过` |
| `node probe/universe.mjs` | 末尾「其他」组：无残留 ✓ |
| `dsh --profile web --dump-config` | 合成后的 profile 树里含 `tool-discovery` 行（见「3. 确认它真的在工作」） |

探针覆盖：

| 文件 | 断言数 | 覆盖点 |
| --- | --- | --- |
| `probe/probe.mjs` | 252 | 三档策略、目录注入/去重/更新/撤回、预算截断、激活与持久化、屏蔽 guard、两条路由、供应商分组、旧宿主 `resolve` 闸 |
| `probe/modern.mjs` | 29 | 0.3.0 的 `restrict` / `getAll` / `names`、重入保护、面板 200、失败开放 |
| `probe/client.mjs` | 144 | 面板文案、三档开关、来源角标、悬停、分组状态、折叠、关闭态 |
| `probe/universe.mjs` | — | 真实工具名快照的供应商分组，检查「其他」残留 |

HTTP 面三条只读检查（在浏览器控制台或带会话 Cookie 的客户端里做，shell 直接 curl 会被 DSH 的准入拦成 401/403）：

1. `GET /tool-discovery/data` 返回 `200` 且 `ok: true`。
2. 不带凭据请求同一路由返回 `401` 或 `403`。
3. `PUT /tool-discovery/data` 返回 `405 { "error": "method-not-allowed" }`。

### 浏览器清单

1. 左侧栏能看到「工具自动发现」图标，点开有工具表。
2. 右侧栏有「工具发现·工作区」页签，标题与说明正确。
3. 标题栏计数与列表行数一致（三档相加 = 总数）。
4. 过滤框输入 `web`，列表只剩名字含 `web` 的行；清空恢复。
5. 点某行「可发现」，计数立刻变，但**没保存前**模型侧不变。
6. 点「保存」，出现「已保存（…）。下一轮请求生效。」；刷新后档位保持。
7. 分组头「全部设为屏蔽」后，整组行都变屏蔽，且该组不再挂「全部X」药丸。
8. `tool_discovery` 那一行只有两档，并挂「入口」。
9. 工作区面板每行有来源角标；改一行后角标变「本工作区」。
10. 分组头出现「本工作区 N」且 N 与行角标数一致。
11. 切到暗色主题，分组头、悬停底色、三档选中态仍可分辨。
12. 点「全部收起」后所有分组只剩头；按钮变「全部展开」。
13. 拨「关闭自动发现」但**不保存**：列表仍可编辑，提示条说明保存后变化。
14. 保存关闭后：三档开关消失、每行「未参与」、整组按钮消失。
15. 关闭后新的一步不再注入目录（历史里已有的旧目录仍留在会话里）。
16. 重新打开开关并保存，旧目录仍然有效；目录内容没变时不会重复注入。
17. 断开网络后点刷新，面板显示错误文本而不是白屏。
18. 打开一个没有 `cwd` 的会话，工作区面板显示「（未选择）」且保存报错。

环境干扰：`@xgone/dsh-remote` 会给路由再套一层会话门禁，shell 里 `curl` 看到的 401/403 未必来自本插件；浏览器里带 Cookie 的请求才是准的。

## 已知边界

- **agent 作用域注册的工具无法被收窄**。项目 MCP 挂在会话自己的作用域上，宿主的 `restrict` 明确不过滤本作用域注册。代价：这类工具即使设成「可发现」，仍会整份进声明。
- **外部手改策略文件晚一步生效**。面板保存会主动刷新活 agent，外部编辑没有事件，只能等下一次组装。代价：脚本批量改完要再发一条消息或重启。
- **工作区只能加、不能解**。生效默认与屏蔽都是并集。代价：全局默认的工具在工作区里降不成可发现，只能屏蔽。
- **激活不可撤销**。`tool_discovery` 只负责激活，没有 deactivate。代价：想收回只能把它设为屏蔽，或换新会话。
- **注入目录随历史每轮重发**。它是会话消息，不是一次性标记。代价：默认 12000 字符的预算会长期占上下文；工具多时按摘要 → 名字 → 数量降级。
- **PTC 模式未适配**。PTC 根只暴露 `run_code`，没有可枚举的工具面。代价：PTC 会话里目录与激活不工作。
- **与 activator 叠加是交集**。两者都改模型可见面。代价：同装时部分工具两边都看不到；建议二选一。
- **供应商靠约定表 + 注册拦截，拦截会错过**。boot 顺序无保证，拦截只覆盖本插件加载之后注册的工具。代价：新插件工具会短暂落到「其他」，需要在 `VENDOR_RULES` 补一行并重启。
- **只保证「模型看见什么」，不保证「模型不越权」**。屏蔽靠声明 + guard 两层，但同进程代码仍可直接调用工具。代价：它不是安全边界。

## 相关文件

| 文件 | 关系 | 什么时候打开 |
| --- | --- | --- |
| [index.js](index.js) | Host 半边源码 | 改策略、注入、准入、路由时 |
| [client.js](client.js) | 浏览器半边源码 | 改面板文案、控件、分组时 |
| [cordis.patch.yml](cordis.patch.yml) | bundle 装配行与默认配置 | 改默认名单、预算、工作区文件名时 |
| [AGENTS.md](AGENTS.md) | 维护约束 | 改代码前确认硬规则与连带项 |
| [probe/AGENTS.md](probe/AGENTS.md) | 测试层约定 | 加断言、改桩、理解用例分布 |
| [probe/probe.mjs](probe/probe.mjs) / [probe/modern.mjs](probe/modern.mjs) / [probe/client.mjs](probe/client.mjs) | 可执行探针 | 提交前跑一遍 |
| [docs/vs-tool-activator.md](docs/vs-tool-activator.md) | 与 activator 的机制对比 | 考虑同时安装或排查冲突时 |
| [package.json](package.json) | 版本、bundle / client 声明、发布文件清单 | 发版、改装配声明时 |
| [.github/workflows/publish.yml](.github/workflows/publish.yml) | 推 `v*` tag 自动发布 npm + 创建 GitHub Release（Trusted Publishing / OIDC） | 发版、排查 CI 发布失败时 |
