# AGENTS.md — 工具发现（@dongasai/dsh-tool-discovery）

## 变更记录 (Changelog)

| 时间 | 变更 | 说明 |
| --- | --- | --- |
| 2026-12-15T17:30:00+08:00 | 固化 DSH 版本范围（engines.dsh） | 用户指出包没有声明 DSH 兼容版本，DSH 升级会静默失配。`package.json` 新增 `engines.dsh = ">=0.2.2-rc.1 <=0.3.0-rc.2"`，上界钉在当前实测的 0.3.0-rc.2（宿主判定用 `semver.satisfies(..., { includePrerelease: true })`，不在范围内直接 `incompatible-version` 拒绝加载，不再静默降级）；版本 0.3.4 → **0.3.5**，并作为 Trusted Publishing 的首次 CI 发布。README 宿主版本差异表同步说明。 |
| 2026-12-15T14:45:00+08:00 | 供应商约定表补 `sg-mem-client` | **用户报告**：面板把 `memory_edit` 归到「其他」。**根因**：`@dongasai/dsh-sg-mem-client`（行 id `decision`）的 16 个工具（`memory_*` 12 个 + `ask` + `skill_list/read/search`）注册得比本插件早，`hookRegisterSource` 没捕到，而约定表也没有对应行，于是落到 `sourceOf` 最后一层「其他」。**修法**：`VENDOR_RULES` 新增 `{ vendor: 'sg-mem-client', label: '简单记忆', prefixes: ['memory_'], names: ['ask', 'skill_list', 'skill_read', 'skill_search'] }`，client 的 `VENDOR_ORDER` 同步加在 `setting-pro` 之后。**回归防线**：`probe.mjs` 用例 10 新增 4 条（248 → **252**：memory_edit 归组 + label、memory_ 前缀族同组、ask、skill_*）；`universe.mjs`「其他」无残留。 |
| 2026-12-15T14:10:00+08:00 | 适配 DSH 0.3.0 根注册表（本插件此前在新宿主上整体失效） | **用户报告**：新会话没有注入消息、模型仍看到全部工具。**根因**：宿主 0.3.0-rc.2 已执行 `v0.2.3-alpha.2` 的「工具执行器改为根注册表」破坏性变更——`ToolsService.resolve()` / `schemas()` / `ResolvedToolSet` 全部移除，`connection.requestRejection()` 也被路由 `auth` 取代。插件仍在调 `ctx.tools.schemas(agent)`：`buildCatalogMessage` 抛异常被 catch 吞掉 → 永不注入；`syncAdmission` 抛异常 → 闸门永不装；面板 `rejectUntrusted` 因方法缺失 catch 后一律 403。**修法**：① 用 `typeof ctx.tools.getAll === 'function'` 分代；② 新宿主新增 `installRestrictionAdmission`：per-agent `agent.ctx.tools.restrict({ allow })`，allow 只提交已存在的继承工具且排除 `run_code`，用 `pendingKey` 防 `restrict → tools/change → syncAdmission` 重入；③ 新宿主查工具表改用「无作用域 `getAll()` ∪ `getAll(agent)`」（后者被 allow 过滤，单用会让目录越用越空）；④ 面板保存策略后立刻 `refreshLiveAgents()`；⑤ `requestRejection` 不存在时不再手工拦（路由默认 `auth: required`）；⑥ 老宿主路径（`resolve` 钩子 / `schemas` / 瀑布）原样保留。**回归防线**：新增 `probe/modern.mjs`（新宿主桩，**29** 项：限制安装 / 目录注入 / 无变化不重投 / 激活变宽 / 屏蔽 guard / 面板 200 / 关闭自动发现），`probe.mjs` 248 项与 `client.mjs` 144 项保持全绿 |
| 2026-12-15T09:30:00+08:00 | 注入改为 pre-step catalog 上下文消息（不修改 system prompt） | **用户拍板**：system prompt 不可修改，改用 DSH 注入体系——在 system prompt 之后作为插件上下文消息注入，清晰明了。**改动**：① 删除 `ctx.systemPrompt.section('tool-discovery:index')` 与 `systemPrompt` 依赖，不再往 system prompt 写 `<available-tools-index>`；② 新增 `agent/pre-step` 监听，用宿主 `createUserMessage` 构造 `source = { kind: 'tool-discovery', form: 'catalog', entries: [{name, description}], digest, update? }` 的 user/message（正文含 `<available_tools>` + 每个工具名与一句话摘要，与 `entries` 逐条同源），放在 system prompt 之后，GUI 显示「上下文注入 · tool-discovery」；③ 按完整可发现集合的 sha256 digest 对比会话历史（visible surface）去重，无变化不重投；工具晚注册/策略改档下一步发 `update: true` 取代版；恢复会话同 digest 不重投；压缩移出可见面则重投；④ 可发现列表清空（开启态）时发空目录作废旧清单；**关闭自动发现 / 入口被屏蔽时什么都不发**（连 schemas 都不调用、不发撤回）；⑤ 删除旧标记链路：`INJECTION_VERSION` / `INJECTION_TEXT` / `announceIndex` / `offerIndexAnnouncement` / `injectedVersionOf` / `source.discoverable` / `agent/created` 补投触发，仅保留宿主 `createUserMessage` 三锚点解析；⑥ `source.kind` 从 `plugin:tool-discovery` 改为宿主风格的 `tool-discovery`，旧 `plugin:tool-discovery` 消息被忽略、补发 catalog；⑦ 默认 `indexBudgetChars` 4000 → 12000（全量列出为默认，超预算仍按摘要→名字→数量降级）；面板消耗字段改为 `catalog`（`totalApproxTokens` 即目录消息粗估），client 文案同步。**回归防线**：`probe.mjs` 227 → **248** 项（用例 2/4/7/8/15/18/19 改写/重写）；`client.mjs` 144 项文案断言同步；`universe.mjs` 通过 |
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
| 2026-12-04T18:20:00+08:00 | 「钉死」改为「入口工具可屏蔽」 | **用户要求**：`tool_discovery` 允许被设为「屏蔽」（此前被 `PINNED` 强行改回默认可用，面板点了保存、实际被 Host 摘掉）。经确认放开范围：**允许 `default` 与 `blocked`，永不允许 `discoverable`**——它一旦不进声明，模型就没有任何入口去激活别的工具。**改动**：① 常量 `PINNED` → `NEVER_DISCOVERABLE`（语义从「钉死默认档」改为「不允许落到可发现」），三处 `bucketOf` 改成 **blocked 优先**的判定顺序，`originOf` 同步对齐并删掉 `'pinned'` 来源（面板不再有「固定」角标）；② 写侧 `pinReservedTools` → `normalizeEntryTools`：屏蔽优先（在 blocked 里就从 default 摘掉），不再无条件补进 default，磁盘不留自相矛盾记录；③ `syncAdmission` 的 `RESERVED` 循环跳过「被屏蔽的入口工具」（否则屏蔽是假的），`run_code` 仍恒进；④ `buildIndex` 在入口工具被屏蔽时整段返回空串（索引里的工具只能靠它激活，它调不到了再列只会误导）；⑤ `client.js` 该行从「只读 `固定 · 默认可用`」改为「默认可用 / 屏蔽」两枚按钮 + 一枚 `入口` 说明，不提供「可发现」档，整组设为可发现时跳过。**回归防线**：`probe/probe.mjs` 用例段 15 整段重写（147 项），钉住「全局 / 工作区 / 插件配置三处 blocked 都真的让它从声明里消失」「guard 同步拒绝」「面板数据面 bucket=blocked 且 origin=workspace」「落盘保留屏蔽、不同时留默认」「从没有任何策略写过时兜底成默认可用」六条；`probe/client.mjs` 改 83 项，「入口工具可以设为屏蔽」「不提供可发现档」「入口说明 tooltip」「不再有固定角标」四条 |
| 2026-12-05T01:15:00+08:00 | 新增「关闭自动发现」项目级总开关 | **用户要求**：项目级开关「关闭自动发现」，关掉后**整套按需发现停用、不再对上下文内容做发现处理、`tool_discovery` 工具消失**。**改动**：① 策略层新增 `autoDiscover`（全局底在 `cordis.patch.yml` 的 `config.autoDiscover`，磁盘 `global.json` 覆盖；工作区 `.dsh/tool-policy.json` 的 `autoDiscover` 覆盖全局，不写 = 跟随）；② 三处策略视图合并成纯函数 `makePolicyView`（消除三份 `bucketOf`/`originOf` 副本，判定顺序永远只有一套）；③ `autoDiscover === false` 时 `bucketOf` 把**入口工具与其余非默认可用工具一律判成 `blocked`**（入口工具先于默认名单判定：磁盘上可能还写着它默认可用，关掉后必须消失），`originOf` 新增来源 `auto-discover`；④ `buildIndex` 在关闭时直接返回空串——索引整段不生成，即「不再对上下文内容做发现处理」；⑤ guard 自动跟上（它只问 `bucketOf`）；⑥ 数据面新增 `autoDiscover: { enabled, origin, global, workspace }`，工作区层原值 `workspace.autoDiscover`；⑦ 写入路由在请求**没带** `autoDiscover` 时沿用磁盘原值——只改名单不会把开关静默重置；⑧ `client.js` 两个面板各一个开关（草稿与档位名单同一份保存），关闭态标题挂角标 + 提示条 + 档位/整组开关锁住（**锁跟数据面（磁盘生效值）走，不跟草稿**：只拨开关未保存时列表仍可编辑，避免用户在「看起来已关」的界面里改一批注定被开关语义盖掉的档位），行内来源角标多一种 `自动发现已关闭`（错误色虚线，与真屏蔽区分）；⑨ **关闭态保存不得拿合成档位推导 blocked**——那时所有非默认可用工具都显示成屏蔽，拿它回写会把每个可发现工具永久写进屏蔽名单（工作区屏蔽只能加不能解），所以关闭态一律回写磁盘原始名单。**回归防线**：`probe/probe.mjs` 147 → 176 项（新增用例段 18）：声明里 `tool_discovery` 与可发现工具都消失、默认可用档不受影响、索引整段为空、guard 三处一致、数据面开关状态/来源/行档位、跟随全局、工作区覆盖全局关闭、插件配置关闭、写入路由带/不带 `autoDiscover` 两种落盘、全局落盘不把屏蔽后的入口写回默认。`probe/client.mjs` 83 → 113 项（新增用例段 9）：开关文案与说明、点击后角标/提示条、**草稿态关闭时档位仍可编辑（磁盘未保存）、保存后按数据面锁住**、锁住时点档位不改草稿、保存体带 `autoDiscover:false`、数据面已关闭时的来源文案与角标、关闭态保存不吃合成档位。九条变异验证全部被抓住（索引不清空 / 关闭时桶不清 / 保存不沿用磁盘开关 / 面板保存不带开关 / guard 不拦 / 档位不锁 / 保存吃合成档位 / 工作区不覆盖全局） |
| 2026-12-05T03:20:00+08:00 | 发版 v0.3.0 | `package.json` 版本 `0.2.0` → `0.3.0`（`0.2.0` 已在 npm 占用并保留给「入口工具可屏蔽 + 关闭自动发现」之前的形态）。附注 tag `v0.3.0`，内容跨 2026-12-04 ~ 12-05 两次改动：入口工具可屏蔽（`NEVER_DISCOVERABLE`）、关闭自动发现总开关（`autoDiscover`）。顺带把「相关文件清单」里过时的行数口径（约 1630 / 约 800 / 约 1140 / 约 660 / 38 / 34 / 207）全部换成实测值（1618 / 811 / 1123 / 647 / 41 / 42 / 231） |
| 2026-12-07T21:50:00+08:00 | 修正「关闭自动发现」语义为「插件整体退出」 | **用户报告**：面板提示条写着「下面列表里原本『可发现』的工具按『屏蔽』显示」，用户指出这不对——「应该是不对 dsh 的上下文进行处理，相当于插件被卸载，而不是换一种方式处理」。**原实现错在哪**：2026-12-05 首版把关闭实现成「除默认可用外一律判 blocked」，那是**比开着更狠的一套裁剪规则**，仍然是「插件在积极处理上下文」，只是换了处理方式，与「卸载」语义正好相反。**新语义（2026-12-07 用户确认「全部放行」）**：关闭 = 本插件整体退出，等价于没装它。① `bucketOf` 的关闭分支**提前到 `blocked` 判定之前**，除入口工具外一律 `default`（原样直通，完整 schema 进声明）——**连用户此前写进屏蔽名单的名字也直通**，因为屏蔽名单本身也是本插件的策略，插件不在场就无权继续裁；② 唯一例外是 `tool_discovery` 自己判 `blocked`（它还留在声明里，模型就还会调它、插件就得继续维护索引与激活，那就不叫退出）；③ `originOf` 关闭态下一律 `none`，入口工具报 `auto-discover`；④ 面板关闭态**不再渲染三档开关**（不是 `disabled`——插件不参与，没有档可设），行与分组头各挂一枚 `未参与`，分组头的「全部X」状态药丸与整组设档按钮整排消失，计数行不再报三档，直通行的来源角标也不再挂（此时说「继承全局」是错的）；⑤ 关闭态保存只能回写磁盘原始名单（界面已无档位可言，反推必致不可逆污染）。**回归防线**：`probe.mjs` 176 → 182 项（用例段 18 整段改写，钉住「原本可发现的直通进声明」「连屏蔽名单也直通」「guard 只拦入口工具」「数据面直通行 origin=none」「counts.discoverable=0」以及**关闭态 buildIndex 根本不调 `ctx.tools.schemas()`** 这条硬证据）；`client.mjs` 113 → 126 项（钉住「关闭态不渲染三档」「不挂状态药丸」「不挂整组按钮」「计数行不报三档」「直通行不挂来源角标」，以及**提示条里讲列表形态的那句必须跟数据面（rowsLocked）对齐而非草稿**）。**九条变异验证全部被抓住**：关闭态非入口判 blocked（旧语义）／屏蔽先于关闭分支／去掉 buildIndex 提前返回（靠新加的 schemas 计数断言抓到，旧断言是假绿的）／syncAdmission 硬塞入口／关闭态仍画三档／仍挂药丸／计数行仍报三档／直通行仍挂角标／整组按钮仍渲染 |
| 2026-12-07T22:30:00+08:00 | 发版 v0.3.1 | `package.json` 版本 `0.3.0` → `0.3.1`：v0.3.0 已推 tag 但**关闭态语义随即被推翻**（见上一行），npm 上也没有 0.3.0 的包（发布一直卡在账号 2FA），所以直接把修正后的语义作为 `0.3.1` 交付。内容只有这一件事：关闭自动发现 = 插件整体退出。附注 tag `v0.3.1` |
| 2026-12-07T23:05:00+08:00 | 修「tool_discovery 被归进内核组」 | **用户报告**：面板里 `tool_discovery` 分组显示成「内核」，用户指出「这是本插件的工具，跟内核有什么关系」。**根因**：`VENDOR_RULES`（约定表）里没有它的名字，它只能落到第 4 层 `CORE_TOOLS` 兜底，而那一层的语义是「宿主内核工具」——本插件的入口工具混进去属分类错误；`universe.mjs` 直接复现（内核组 25 项里含 `tool_discovery`）。**修法**：① `VENDOR_RULES` 新增一行 `{ vendor: 'tool-discovery', label: '工具发现', names: ['tool_discovery'] }`，约定表（第 2 层）优先于兜底，拦截路径捕到 `@dongasai/dsh-tool-discovery` 经 `prettifyName` 归一后同样是 `tool-discovery`，三条路径收敛到同一 id；② 从 `CORE_TOOLS` 摘掉它并留注释说明为什么不能放回来；③ `client.js` 的 `VENDOR_ORDER` 同步插入（排在 `core` 之后）。**回归防线**：`probe.mjs` 182 → **185** 项（用例段 10 新增三条：id 是 `tool-discovery`、label 是「工具发现」、id 不等于 `core`）；`client.mjs` 126 → **132** 项（fixture 把 `tool_discovery` 挪到自己的供应商、内核组补一个 `bash` 保住「两项」语义、行数 4→5、组数 3→4，新增「tool_discovery 归工具发现组」「内核组仍存在」两条）。**四条变异验证全部被抓住**：删约定表那行（掉「其他」）／塞回 `CORE_TOOLS`（回「内核」）／客户端 fixture 仍报 `core`（组数断言炸） |
| 2026-12-13T21:20:00+08:00 | 修「上下文注入标记始终不出现」 | **用户报告**：新会话里 GUI 仍只有索引段、没有 `上下文注入plugin:tool-discovery`。**根因（运行日志实证）**：`source` 里引用了未定义常量 `PACKAGE_NAME`，`ReferenceError` 被 `catch` 吞掉 → 每次都在 `agent.inject` 之前失败；同时「投递占位即消费」（先 `add` 再 await）让失败永久不再重试，临时调试日志还硬编码了绝对路径。**修法（整段重写）**：① 常量改为 `INJECTION_PLUGIN = 'tool-discovery'` + `INJECTION_KIND = plugin:<它>`，与 GUI 展示的裸 kind、cordis 插件 id 三者对齐；② `createUserMessage` 解析改三锚点（模块自身 → `process.argv[1]` 宿主依赖树 → `$DSH_HOME/profiles/node_modules`），**全部失败返回 null 并 warn 一次，不投**——删掉「手搓同形状对象」的兜底（消息不变量归宿主，搓出来不如不做）；③ 触发点收敛成 `agent/created`（赶在第一步之前入队，与 OpenViking 启动画像同款）+ `buildIndex` 首次产出非空索引兜底（创建时工具没注册齐的情况），共用一个幂等入口；④ 去重改读**会话历史**（`session.ownEvents()` 里 `user/message.source.kind`）与待投队列，恢复会话 / 重启不再重复投；⑤ 失败只 warn 一次、**不占位**，下一步可重试；⑥ 删掉全部临时调试日志。**回归防线**：`probe.mjs` 185 → **204** 项（新增用例段 19，共 19 项），并造了一棵假宿主依赖树（`process.argv[1]` 指进去、构造器打 `probe-host-` 前缀）让解析链真的跑一遍、用子进程钉住「解析失败只 warn 一次且不投」；五条变异验证全部被抓住（恢复 `PACKAGE_NAME` / 去掉 `agent/created` 触发 / 失败即占位 / 去掉历史去重 / kind 写错） |
| 2026-12-13T22:20:00+08:00 | 注入正文改为「索引本体」 | **用户反馈**：第一条标记只有一句「已为本会话注入可发现工具索引…」，`可被发现的工具也没有`——GUI 里点开看不到到底哪些工具可发现。**修法**：① `buildIndex` 拆成 `computeIndexText`（纯计算）+ `buildIndex`（算完顺带补投标记）；② `announceIndex(agent, text)` 的正文改成 `导语 + 索引原文`，与 system prompt 段落**逐字同源**；③ `agent/created` 用现算索引判断（空索引不投）；④ 删掉不再需要的 `countDiscoverableTools`。**有意接受**「同一份清单出现两次」：段落每步现算、抗压缩，消息是 GUI 可见的会话快照；为省 token 去掉段落会让压缩后模型看不见索引。**回归防线**：`probe.mjs` 204 → **209** 项（断言正文含每个可发现工具名、不含默认档工具、与段落逐字同源；兜底补投的那条也带完整清单；历史里是旧版一句话正文时补投带清单的新正文）；变异验证：正文退回一句话 → 断言炸；把去重退回「有标记就跳过」→ 升级补投断言炸。

| 2026-12-13T23:20:00+08:00 | 注入改为「每会话一次 + 完整清单」 | **用户反馈两条**：①「这个注入,每次用户消息都注入? 这对么?」——工具陆续注册让现算正文每步都变，按正文内容去重就变成反复补投；②「为什么不全部列出?」——标记沿用了段落的 `indexBudgetChars` 截断（尾行「还有 N 个未列出」）。**修法**：① 去重改按 `source.injectionVersion`（`INJECTION_VERSION = 1`），每会话只投一次；只有标记格式变了才 +1，老会话补投一次；② 标记正文改用 `computeIndexText(agent, { full: true })`，**全部列出、不截断**；③ 段落保持预算截断，尾行明确指向「完整清单见本会话的 plugin:tool-discovery 注入条目」；④ 正文行格式抽成 `formatRow`，段落与标记共用。**回归防线**：`probe.mjs` 209 → **214** 项（标记带 `injectionVersion`、工具后注册不补投、预算极紧时段落截断而标记完整且无「还有 N 个」、段落尾行指向注入条目）；三条变异验证全部被抓住（去掉版本去重 / 完整清单也吃预算 / 去掉尾行提示）。
| 2026-12-13T23:40:00+08:00 | 面板加「注入消耗」粗估提示 | **用户要求**：`工具发现·工作区` 要给出注入的大致消耗情况。**改动**：① 索引渲染拆成 `discoverableRows` + `renderIndex`（段落与标记共用），`computeIndexText` 只做取数；② 新增 `estimateTokens`（CJK 1.5 字/token、其余 4 字符/token，仅提示用）与 `describeInjectionCost(policy, tools)`，数据面多 `injection`：完整清单/段落的 `chars`、`approxTokens`、实际列出的 `tools` 行数、`truncated`、`totalApproxTokens`；③ 面板在开关行下常驻一行：`完整清单 9.8 KB · ≈3.0k tokens；提示词段落 1.2 KB · ≈400 tokens（已按 indexBudgetChars 截断，段落只列 12/64 个）；合计 ≈3.4k tokens/轮`，tooltip 讲口径；老 Host 无该字段时不渲染，关闭态说「不注入索引」。**回归防线**：`probe.mjs` 214 → **224** 项（数据面带消耗、合计=两段之和、预算紧时段落截断而完整清单列出全部、关闭态消耗为 0）；`client.mjs` 132 → **142** 项（消耗行文案/粗估标记/截断说明、全局面板同样有、老 Host 不渲染、关闭态如实说）。三条变异验证全部被抓住（完整清单退化成段落 / 老 Host 硬渲染 / token 粗估恒 0）。
| 2026-12-14T00:20:00+08:00 | 注入清单挪出模型上下文（v2） | **用户疑问**：「每次消息都注入,而且每次都那么长的内容,会不会占用较多的上下文空间?」实测那条 v1 注入消息 **7749 字符 / ≈2171 tokens / 96 行**，而它作为会话消息**每轮随历史重发**——GUI 可见性功能变成了每轮 2k tokens 的固定开销。**修法**：① 正文改成一句固定说明 `INJECTION_TEXT`（约 90 字）；② 完整清单移到 `source.discoverable`（工具名顿号连接），GUI 展开可见，**不进模型**（已核实 pi-ai / deepseek 适配器只读 role/content）；③ `INJECTION_VERSION` 1 → 2，老会话补投一条 v2；④ 面板消耗口径改为「提示词段落 + 注入正文」，`guiList` 单列且不计入；⑤ 删掉只为拼正文而生的 `computeIndexText(..., { full: true })` 使用点（`renderIndex` 的 full 分支保留给面板成本估算）。**回归防线**：`probe.mjs` 224 → **227** 项（正文 < 200 字且不含清单行、`source.discoverable` 只含可发现档、预算再紧正文仍短、v1 历史补投 v2、合计 = 段落 + 正文且不含清单）；`client.mjs` 142 → **144** 项（消耗行改成「段落 + 正文 + 清单只在 source」）。两条变异验证被抓住（清单塞回正文 / 把 source 清单算进合计）。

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

## 发布（npm）

发布分两步：首次手动，之后交给 GitHub Actions。

- **已完成**：`0.3.4` 于 2026-12-15 手动发布（`npm publish`，无 provenance）；Trusted Publisher 已登记（github / `publish.yml` / `dongasai/dsh_tool_discovery` / permissions `publish, stage publish`，id `bea49d6d-dc77-4d23-a491-d05d2becca8b`）。
- **以后发版**：改 `package.json` 版本 → commit → 打同名 tag（`vX.Y.Z`）→ push。
  [.github/workflows/publish.yml](.github/workflows/publish.yml) 会校验 tag 与版本一致、
  跑完全部探针、再用 OIDC `npm publish --provenance`。不需要 `NPM_TOKEN`，也不需要每次输 OTP。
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
