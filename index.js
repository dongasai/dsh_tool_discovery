/**
 * @module @dongasai/dsh-tool-discovery
 *
 * **工具发现 —— Host 半边**：把模型直接看到的工具面收缩成「默认可用」一档，
 * 其余工具只在系统提示词里留一行索引（名字 + 一句话），由 `tool_discovery` 查到、
 * 激活后才进模型声明；另有一档「屏蔽」既不列索引也拒绝执行。
 *
 * ## 三档
 *
 * - `default`：完整 schema 进模型声明，可直接调用。
 * - `discoverable`：不进声明，只有一行索引；`tool_discovery` 命中后可激活。
 * - `blocked`：不进声明、不进索引、`tool_discovery` 不返回，执行被 guard 拒绝。
 *
 * `tool_discovery` 自己例外一档：它**可以是默认可用或屏蔽，但不能是可发现**——
 * 它一旦不进声明，模型就没有任何入口去激活别的工具，可发现档对它等于调不到的死档。
 * 见 {@link NEVER_DISCOVERABLE}。
 *
 * ## 策略三层（高 → 低）
 *
 * 1. 屏蔽：全局 `blockedTools` ∪ 工作区 `blocked`（工作区只能加不能解）。
 * 2. 默认：会话激活 ∪ 工作区 `default` ∪ 全局 `defaultTools`。
 * 3. 其余：一律 `discoverable`。
 *
 * 全局策略有两份来源：插件配置（`cordis.patch.yml` 的 `config`）与
 * `$DSH_HOME/tool-discovery/global.json`（面板写入，覆盖配置）；工作区策略读
 * `<workspace>/<workspacePolicyFile>`。
 *
 * ## 三条实现约束
 *
 * 1. **视图过滤走 `system-prompt/assemble` 瀑布**：只删「模型能看到什么」，
 *    不动注册表；这样激活只需把名字从隐藏集里拿掉。
 * 2. **屏蔽必须再叠 guard**：瀑布改不了执行解析，否则模型照样能调。
 * 3. **策略读取是同步的**：guard 是同步函数，所以策略文件按 (mtime,size) 缓存后
 *    用 `readFileSync` 读——一次 statSyscall 换一致性，代价可忽略。
 *
 * ## 激活持久化
 *
 * 会话级激活集合挂在一个 **session projection**（key `tool-discovery:activation`）上，
 * 状态只有 `{ tools: string[] }`，随会话日志 fold 回来，所以重启宿主 / 恢复会话后
 * 激活不丢。
 *
 * 落日志的载体是 `tool_discovery` 自己的 `tool/result.meta`（`presentationMeta` 投影）——
 * 宿主有硬规则「携带状态的事件必须带**改完之后完整**的状态，不能是增量」，
 * 所以 meta 里写的是本次激活后的**全量**名单，而非「又加了哪个」。
 *
 * 投影服务是**可选**依赖：宿主没有 `sessionProjections`（老宿主）时退化成进程内 Map，
 * 与 v0.1 行为一致；有则两者取并集（内存负责本步即时生效，投影负责跨进程恢复）。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

/** Cordis 插件名（Loader 诊断用）。 */
export const name = 'tool-discovery'

/** 硬依赖：工具表、agent 目录、路由载体、信任围栏、工作区登记。 */
export const inject = [
  'tools',
  'agents',
  'webServer',
  'connection',
  'workspaceRegistry',
]

// `sessionProjections` **故意不列进硬依赖**：它在真宿主里几乎总是存在，但老宿主与
// 探针桩可能没有；列进来会让整插件在缺席时干脆不加载，而激活持久化本就应当是可降级的。
// 所以走 `ctx.inject(['sessionProjections'], ...)` 做可选挂载（见 apply 开头）。

/** 本插件自己注册的发现工具名。 */
const TOOL_DISCOVERY = 'tool_discovery'

/** 恒不进可发现索引的保留工具名（`run_code` 是 PTC 传输层，进索引也没法激活）。 */
const RESERVED = new Set([TOOL_DISCOVERY, 'run_code'])

/**
 * **永远不会落到「可发现」档**的工具：只允许 `default` 或 `blocked`。
 *
 * 目前只有 `tool_discovery` 自己——它是本插件的入口，一旦不进声明，模型就没有任何
 * 入口去激活别的工具，「可发现」对它等于调不到的死档。所以它的可发现档被改写为
 * 默认可用，但**屏蔽是允许的**：用户明确不想让模型发现新工具时，应当能关掉它。
 *
 * 两道防线（都靠这个常量，不是靠调用方自觉）：
 *
 * 1. **读侧**：三处 `bucketOf` 的兜底分支判它，命中就返回 `default`——即便某条策略
 *    路径绕过了归一化，它也不会掉进可发现档。
 * 2. **写侧**：`normalizeEntryTools` 在归一化策略时保证磁盘不自相矛盾（屏蔽名单里
 *    有它就把它从默认名单摘掉，屏蔽优先）。
 *
 * 与 {@link RESERVED} 的区别：RESERVED 是「不进索引」（可发现档对它没意义）；
 * NEVER_DISCOVERABLE 是「兜底档位被改写」，仍然可以被屏蔽。
 */
const NEVER_DISCOVERABLE = new Set([TOOL_DISCOVERY])

/**
 * 插件上下文消息的 `source.kind`：与宿主内置的 `skill-catalog` / `runtime-context`
 * 同款裸命名（宿主 GUI 的「上下文注入」行直接展示这个 kind）。
 */
const CATALOG_KIND = 'tool-discovery'

/** 激活集合的 session projection 键。 */
const ACTIVATION_KEY = 'tool-discovery:activation'

/** 激活集合 projection 的状态版本：状态字段或 fold 语义变了就 +1。 */
const ACTIVATION_STATE_VERSION = 1

/**
 * `tool/result.meta` 里标识「这条结果带着激活后的全量名单」的标签。
 * 用它而不是自造事件类型：meta 由宿主随 `tool/result` 一起落日志，
 * 满足「携带状态的事件必须带改完之后完整状态」的硬规则。
 */
const ACTIVATION_META_TAG = 'tool-discovery:activation'

/** 全局策略文件名（落在 `$DSH_HOME/tool-discovery/` 下）。 */
const GLOBAL_FILE = 'global.json'

/** 数据路由前缀。 */
const ROUTE_PREFIX = '/tool-discovery'

/** 默认配置；`cordis.patch.yml` 的同名字段逐个覆盖。 */
const DEFAULT_CONFIG = {
  defaultTools: [
    'read', 'write', 'edit', 'glob', 'grep', 'bash',
    'todo_write', 'ask_user_question', 'skill', 'present', 'read_image', TOOL_DISCOVERY,
  ],
  blockedTools: [],
  // 自动发现总开关的**全局底**：工作区 `.dsh/tool-policy.json` 的 `autoDiscover`
  // 覆盖它。关掉后整套按需发现停用（详见 {@link makePolicyView} 里的语义注释）。
  autoDiscover: true,
  // 上下文里可发现工具目录的字符预算。默认放宽到能容纳当前全量工具 + 一句话摘要；
  // 超出仍按「摘要 → 只留名字 → 只报数量」降级（仍受用户配置控制）。
  indexBudgetChars: 12000,
  summaryChars: 80,
  workspacePolicyFile: '.dsh/tool-policy.json',
}

/**
 * 插件正文：pre-step 目录注入、assemble 瀑布、屏蔽 guard、`tool_discovery` 与两条面板路由。
 * @param ctx - Host 上下文。
 * @param config - `cordis.patch.yml` 里的插件配置。
 */
export function apply(ctx, config = {}) {
  const base = normalizeConfig(config)

  /**
   * 宿主工具表 API 代际。
   *
   * DSH 0.2.3-alpha.2 起 `ctx.tools.resolve()` / `schemas()` 被移除（工具执行器改为
   * 根注册表），工具面收窄改为 per-agent 的 `agent.ctx.tools.restrict()`，枚举改为
   * `ctx.tools.getAll()`。新宿主走 {@link installRestrictionAdmission}，老宿主保留
   * 原来那套 `resolve()` 钩子（见 {@link installAdmissionGating}）。
   */
  const modernTools = typeof ctx.tools.getAll === 'function'

  /** 会话级激活集合：`sessionId → Set<toolName>`（进程内，负责「本步即刻生效」）。 */
  const activations = new Map()

  /**
   * 激活 projection 的 registration handle（宿主有 `sessionProjections` 时才存在）。
   * @type {{ stateOf(session: object): { tools?: string[] } } | undefined}
   */
  let activationHandle

  // 激活持久化：作为**可选**依赖挂一个 session projection。
  // 宿主没有这个服务（老宿主 / 探针桩）时不注册，`activationHandle` 保持 undefined，
  // 读路径自动退化成进程内 Map——与 v0.1 行为一致。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessionProjections'], async (scoped) => {
      activationHandle = await scoped.sessionProjections.register({
        key: ACTIVATION_KEY,
        stateSchema: activationStateSchema,
        init: () => EMPTY_ACTIVATION,
        apply: foldActivationEvent,
        stateVersion: ACTIVATION_STATE_VERSION,
        // 纯 Host 侧状态，不投影给客户端（面板要的是策略，不是激活历史）。
        // 不声明 wire 即 host-only。
      })
    })
  }

  /**
   * 读一个 agent 的激活名单：进程内集合 ∪ projection 状态。
   *
   * projection 负责跨进程/会话恢复（会话日志 fold 出来的），内存集合负责「刚激活
   * 这一步就生效」。两者取并集，任一方不可用都不影响另一方（失败开放）。
   *
   * @param agent - 目标 agent，可为空。
   * @returns 激活工具名的集合（可能是空集常量）。
   */
  function activationOf(agent) {
    const memory = sessionIdOf(agent) === undefined
      ? EMPTY_SET
      : activations.get(sessionIdOf(agent)) ?? EMPTY_SET
    if (activationHandle === undefined) return memory
    const session = agent?.session
    if (session === null || typeof session !== 'object') return memory
    let restored
    try {
      restored = activationHandle.stateOf(session)
    } catch {
      // 会话还没准备好 / 日志不可读：退回进程内集合。
      return memory
    }
    const names = activationToolsOf(restored)
    if (names.length === 0) return memory
    if (memory.size === 0) return new Set(names)
    return new Set([...memory, ...names])
  }

  /** 全局策略缓存：`{ stamp, value }`。 */
  let globalCache = { stamp: '', value: undefined }

  /** 工作区策略缓存：`绝对路径 → { stamp, value }`。 */
  const workspaceCache = new Map()

  const globalFilePath = join(dshHome(), 'tool-discovery', GLOBAL_FILE)

  // ---------------------------------------------------------------- 来源自动感知

  /**
   * toolName → 注册方插件名（取自注册时调用方 `ctx.fiber.name`）。
   * 由 {@link hookRegisterSource} 拦截 `ctx.tools.register` 填充；
   * 插件加载早于本插件时那些工具不在表里，靠 {@link sourceOf} 的兜底分支处理。
   */
  const sourceMap = new Map()

  const unhookRegister = hookRegisterSource(ctx, sourceMap)
  ctx.effect(() => unhookRegister, 'tool-discovery: register source hook')

  /**
   * 自动判定一个工具的供应商。
   *
   * 优先级：MCP 命名规则（`mcp__server__tool`）＞ 供应商命名约定表
   * （{@link VENDOR_RULES}）＞ register 拦截捕获的插件名 ＞ 已知内核工具集合 ＞
   * 其他。
   *
   * 约定表优先于拦截结果：Host 的工具注册表不记录 owner（与 dsh-tools-viewer
   * 落地时核实的事实一致），且各插件 `apply()` 的相对顺序由模块导入竞速决定、
   * 不可靠——gitea-task-issues 等插件若早于本插件加载，拦截就拿不到它的注册，
   * 已知工具的供应商必须靠命名约定兜住；拦截结果只用来覆盖约定表没收录的新插件
   * 工具。MCP 优先于两者：MCP 工具虽由 mcp-client 统一注册，但按服务器归供应商
   * 比按插件名更有用。
   *
   * 约定表与拦截路径必须产出**同一个供应商键**（约定表 id = 真实 bundle id，
   * 拦截命中的插件名经 {@link prettifyName} 归一后两者逐字一致），否则同一供应商
   * 的工具会被拆到两个组。
   *
   * @param name - 工具名。
   * @returns `{ id, kind, label, server? }`。
   */
  function sourceOf(name) {
    const mcp = MCP_NAME.exec(name)
    if (mcp !== null) {
      const server = mcp[1]
      return { id: 'mcp:' + server, kind: 'mcp', server, label: 'MCP · ' + server }
    }
    const ruled = sourceByRule(name)
    if (ruled !== undefined) return ruled
    const plugin = sourceMap.get(name)
    if (typeof plugin === 'string' && plugin !== '') {
      if (plugin === 'root' || plugin.startsWith('tool-')) return { id: 'core', kind: 'local', label: '内核' }
      // 与约定表同一形态：约定表 id 用真实 bundle id，拦截命中也取归一后的 bundle 名。
      return { id: prettifyName(plugin), kind: 'local', label: prettifyName(plugin) }
    }
    if (CORE_TOOLS.has(name)) return { id: 'core', kind: 'local', label: '内核' }
    return { id: 'other', kind: 'local', label: '其他' }
  }

  // ---------------------------------------------------------------- 策略读取

  /**
   * 读全局策略：磁盘文件覆盖插件配置；文件不存在时就是配置本身。
   * @returns 归一化后的全局策略。
   */
  function readGlobal() {
    const stamp = stampOf(globalFilePath)
    if (globalCache.stamp === stamp && globalCache.value !== undefined) return globalCache.value
    const disk = readJsonFile(globalFilePath)
    const value = normalizeGlobal(disk, base)
    globalCache = { stamp, value }
    return value
  }

  /**
   * 读工作区策略。没有工作区路径或文件不存在时返回空策略。
   * @param workspacePath - 工作区根目录；缺省表示没有工作区。
   * @returns 归一化后的工作区策略。
   */
  function readWorkspace(workspacePath) {
    if (workspacePath === undefined || workspacePath === '') return EMPTY_WORKSPACE
    const file = join(workspacePath, base.workspacePolicyFile)
    const stamp = stampOf(file)
    const cached = workspaceCache.get(file)
    if (cached !== undefined && cached.stamp === stamp) return cached.value
    const value = normalizeWorkspace(readJsonFile(file))
    workspaceCache.set(file, { stamp, value })
    return value
  }

  /**
   * 取登记表里一个工作区的主目录。0.3.x 的 Workspace 直接带 `path`；0.4.0 起
   * Workspace 不再带 path，主目录从它拥有的默认 environment 读。
   * @param item - `workspaceRegistry.list()` 的条目。
   * @returns 主目录路径，或 undefined。
   */
  function workspaceItemPath(item) {
    if (typeof item?.path === 'string' && item.path !== '') return item.path
    try {
      const environments = ctx.workspaceRegistry?.environments
      const environmentId = item?.defaultEnvironmentId
      if (environmentId !== undefined && typeof environments?.mainDirectory === 'function') {
        const path = environments.mainDirectory(environmentId)
        return typeof path === 'string' && path !== '' ? path : undefined
      }
    } catch {
      /* 环境表不可用（0.3.x）或记录缺环境时按读不到处理。 */
    }
    return undefined
  }

  /**
   * 解析一个 agent 的工作区目录：会话 header 的 cwd 直接当根，登记表只做校验兜底。
   * @param agent - 目标 agent，可为空（全局视图）。
   * @returns 规范化的工作区路径，或 `undefined`。
   */
  function workspacePathOf(agent) {
    const cwd = agent?.session?.header?.cwd
    if (typeof cwd !== 'string' || cwd === '') return undefined
    try {
      const hit = ctx.workspaceRegistry.list().find((item) => workspaceItemPath(item) === cwd)
      if (hit !== undefined) return cwd
    } catch {
      /* 登记表不可用时退化成「按 cwd 找策略文件」。 */
    }
    return cwd
  }

  /**
   * 把三层策略合成一个按工具名判档的视图。
   * @param agent - 目标 agent，可为空（全局视图）。
   * @returns 策略视图（见 {@link makePolicyView}）。
   */
  function policyFor(agent) {
    const global = readGlobal()
    const workspacePath = workspacePathOf(agent)
    const workspace = readWorkspace(workspacePath)
    return makePolicyView({
      global,
      workspace,
      workspacePath,
      activated: activationOf(agent),
    })
  }

  /**
   * 一个 agent 能看到的工具定义（新宿主含 agent 作用域挂载的项目 MCP 工具）。
   *
   * - 新宿主（0.3.0+）：`ctx.tools.getAll()` 给全局注册项，`getAll(agent)` 再补上该
   *   agent 自己作用域里的贡献。注意 `getAll(agent)` 已经过本插件的 `restrict` 过滤，
   *   可发现档会被藏掉，所以必须并上无作用域视图，否则目录会越用越空。
   * - 老宿主：仍用 `ctx.tools.schemas()`。
   *
   * 失败一律返回空表（失败开放）：调用方只拿它做策略计算，不能因此让整步失败。
   *
   * @param agent - 目标 agent，可为空（只看全局注册项）。
   * @returns 去重后的工具定义表。
   */
  function toolDefinitions(agent) {
    if (!modernTools) {
      try {
        return ctx.tools.schemas(agent)
      } catch {
        return []
      }
    }
    const byName = new Map()
    const add = (list) => {
      for (const item of list ?? []) {
        if (item === null || typeof item !== 'object') continue
        if (typeof item.name !== 'string' || item.name === '') continue
        if (!byName.has(item.name)) byName.set(item.name, item)
      }
    }
    try {
      add(ctx.tools.getAll())
    } catch {
      /* 根注册表不可用：下面的 per-agent 视图还有机会补上 */
    }
    if (agent !== undefined && agent !== null) {
      try {
        add(ctx.tools.getAll(agent))
      } catch {
        /* 该 agent 没有可用根注册表：保持全局表 */
      }
    }
    return [...byName.values()]
  }

  /**
   * 该 agent 可继承的工具名（含 agent preset / 祖先作用域注册项）。
   *
   * restrict({ allow }) 只接受这一集合里的名字；而 getAll(agent) 在限制生效后
   * 已经看不到被藏起的工具，所以准入与 allow 都必须从这个集合补名字，否则
   * 预设注册的 read/write/bash 会在第一次收窄后永久消失。
   *
   * @param agent - 目标 agent。
   * @returns 可限制的工具名集合，宿主不支持时 undefined。
   */
  function restrictableNames(agent) {
    if (!modernTools || typeof ctx.tools.names !== 'function') return undefined
    try {
      const view = ctx.tools.names(agent)
      return view?.restrictable instanceof Set ? view.restrictable : undefined
    } catch {
      return undefined
    }
  }

  // ---------------------------------------------------------------- 可发现工具目录注入

  /**
   * 从工具表挑出「可发现」档的工具行（档位判定只有这一份）。
   * @param policy - 策略视图。
   * @param schemas - 工具 schema 表。
   * @returns `[{ name, summary }]`，按名字升序。
   */
  function discoverableRows(policy, schemas) {
    const rows = []
    for (const schema of schemas) {
      if (RESERVED.has(schema.name)) continue
      if (policy.bucketOf(schema.name) !== 'discoverable') continue
      rows.push({ name: schema.name, summary: summarize(schema.description, policy.summaryChars) })
    }
    rows.sort((a, b) => a.name.localeCompare(b.name))
    return rows
  }

  /**
   * 目录条目的稳定摘要（用于判断是否需要重新注入）。
   * 按完整可发现集合算（含预算外省略的条目），这样工具晚注册/改档都能被发现。
   *
   * @param rows - {@link discoverableRows} 的产物。
   * @returns sha256 十六进制摘要。
   */
  function catalogDigest(rows) {
    const canonical = rows.map((row) => JSON.stringify([row.name, row.summary])).join('\n')
    return createHash('sha256').update(canonical).digest('hex')
  }

  /**
   * 把可发现工具行渲染成模型可见的目录消息正文 + 实际列出的条目。
   *
   * - 不修改 system prompt：这段文本只作为插件上下文消息（`form: 'catalog'`）注入；
   * - 受 `indexBudgetChars` 约束：超了先退成只有名字的行，最后只报数量；
   * - `entries` 与正文逐条同源（GUI 看的就是模型读到的那份）。
   *
   * @param rows - {@link discoverableRows} 的产物。
   * @param policy - 策略视图。
   * @param {{ update?: boolean }} [options] - `update` 为真时文案声明「取代更早清单」。
   * @returns `{ text, entries, omitted }`；不该发布时 `text === ''`。
   */
  function renderCatalog(rows, policy, options = {}) {
    if (policy.autoDiscover === false) return { text: '', entries: [], omitted: 0 }
    if (policy.bucketOf(TOOL_DISCOVERY) === 'blocked') return { text: '', entries: [], omitted: 0 }
    if (rows.length === 0) return { text: '', entries: [], omitted: 0 }
    const update = options.update === true
    const intro = update
      ? '可发现工具清单已变化；这份清单取代本会话中所有更早的可发现工具清单。'
      : '以下工具未默认加载，模型看不到它们的完整定义。需要时先调 tool_discovery（query 或 name），确认后带 activate:true 再调一次，工具就会出现在你的声明里。'
    const header = ['<system-reminder>', intro, '', '<available_tools>'].join('\n')
    const footer = '</available_tools>\n</system-reminder>'
    const budget = policy.budgetChars
    const available = Math.max(0, budget - header.length - footer.length - 2)
    let withSummary = true
    let packed = packRows(rows, available, true)
    // 预算紧到连一条带摘要的行都放不下时，退成「只有名字」的行；再放不下就只报数量。
    if (packed.lines.length === 0) {
      withSummary = false
      packed = packRows(rows, available, false)
    }
    if (packed.lines.length === 0) {
      return {
        text: [header, `（本工作区可发现工具 ${rows.length} 个，目录预算 ${budget} 字符列不下；用 tool_discovery 按关键词检索。）`, footer].join('\n'),
        entries: [],
        omitted: rows.length,
      }
    }
    const tail = packed.omitted > 0
      ? [`（还有 ${packed.omitted} 个工具未列出；可用 tool_discovery 按关键词检索。）`]
      : []
    return {
      text: [header, ...packed.lines, ...tail, footer].join('\n'),
      entries: packed.chosen.map((row) => ({
        name: row.name,
        description: withSummary ? row.summary : '',
      })),
      omitted: packed.omitted,
    }
  }

  /**
   * 读取一个 catalog source 的 entries；不是本插件的 catalog 则返回 undefined。
   * @param source - 消息 source。
   * @returns `[{ name, description }]` 或 undefined。
   */
  function readCatalogEntries(source) {
    if (source?.kind !== CATALOG_KIND || source?.form !== 'catalog') return undefined
    const list = source.entries
    if (!Array.isArray(list)) return undefined
    const entries = []
    for (const item of list) {
      if (item === null || typeof item !== 'object') return undefined
      if (typeof item.name !== 'string' || item.name === '' || typeof item.description !== 'string') return undefined
      entries.push({ name: item.name, description: item.description })
    }
    return entries
  }

  /**
   * 一份 catalog source 的 digest：优先用 source 上记的（含预算外省略的变化）。
   * @param source - 消息 source。
   * @returns 摘要或 undefined。
   */
  function digestOfCatalogSource(source) {
    if (typeof source?.digest === 'string' && source.digest !== '') return source.digest
    const entries = readCatalogEntries(source)
    if (entries === undefined) return undefined
    return createHash('sha256')
      .update(entries.map((entry) => JSON.stringify([entry.name, entry.description])).join('\n'))
      .digest('hex')
  }

  /**
   * 会话历史里最后一份本插件 catalog 的状态（供 pre-step 去重）。
   *
   * 与 skill-catalog 同款：查 visible surface 里最后一份；若旧目录被压缩移出可见面，
   * `visibleDigest` 为空、`published` 仍为真，下一步会重投。
   *
   * @param agent - 目标 agent。
   * @returns `{ visibleDigest?: string, published: boolean }`。
   */
  function catalogHistory(agent) {
    const session = agent?.session
    let published = false
    if (session === null || typeof session !== 'object') return { published }
    try {
      const nodes = session.surface?.nodes
      const visible = nodes !== undefined && nodes !== null && typeof nodes[Symbol.iterator] === 'function'
        ? new Set(nodes)
        : undefined
      if (typeof session.eventAt === 'function' && Number.isInteger(session.seq)) {
        for (let i = session.seq - 1; i >= 0; i -= 1) {
          const event = session.eventAt(i)
          if (event?.type !== 'user/message') continue
          const digest = digestOfCatalogSource(event.data?.source)
          if (digest === undefined) continue
          published = true
          if (visible === undefined || visible.has(event.seq)) return { visibleDigest: digest, published }
        }
        return { published }
      }
      // 老会话 API 兜底：ownEvents / snapshotEvents / events。
      let events = []
      if (typeof session.ownEvents === 'function') events = session.ownEvents() ?? []
      else if (typeof session.snapshotEvents === 'function') events = session.snapshotEvents() ?? []
      else if (Array.isArray(session.events)) events = session.events
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i]
        if (event?.type !== 'user/message') continue
        const digest = digestOfCatalogSource(event.data?.source)
        if (digest === undefined) continue
        published = true
        return { visibleDigest: digest, published }
      }
    } catch {
      /* 读不到历史按「没发布过」处理，由调用方决定是否注入 */
    }
    return { published }
  }

  /**
   * 当前步已带的本插件 catalog（防重试/多个 waterfall 重复注入）。
   * @param messages - 本步 messages。
   * @returns `{ digest }` 或 undefined。
   */
  function catalogInMessages(messages) {
    for (const message of messages ?? []) {
      const digest = digestOfCatalogSource(message?.source)
      if (digest !== undefined) return { digest }
    }
    return undefined
  }

  /**
   * 构造本步要注入的可发现工具目录消息；不需要注入时返回 undefined。
   *
   * 流程：策略 + 工具表 → rows → digest → 与会话历史 / 本步已有目录比较 →
   * 变化时用宿主 `createUserMessage` 构造 `form: 'catalog'` 的上下文消息。
   * 关闭自动发现或入口被屏蔽时不枚举工具表；若历史上发布过旧目录，发一条空目录撤回。
   *
   * @param agent - 当前 agent。
   * @param messages - 本步已带的 messages（decision.messages）。
   * @returns {Promise<object | undefined>} user/message 或 undefined。
   */
  async function buildCatalogMessage(agent, messages) {
    if (agent === undefined || agent === null) return undefined
    let policy
    try {
      policy = policyFor(agent)
    } catch {
      return undefined
    }
    // 关闭自动发现 / 入口被屏蔽 = 本插件整体退出：什么都不注入（用户拍板），
    // 也不枚举工具表（关闭态不该再碰上下文/工具面）。
    if (policy.autoDiscover === false || policy.bucketOf(TOOL_DISCOVERY) === 'blocked') return undefined
    const history = catalogHistory(agent)
    const inMessages = catalogInMessages(messages)
    const published = history.published || inMessages !== undefined
    const schemas = toolDefinitions(agent)
    const rows = discoverableRows(policy, schemas)
    const rendered = renderCatalog(rows, policy, { update: published })
    const digest = catalogDigest(rows)
    if (history.visibleDigest !== undefined && history.visibleDigest === digest) return undefined
    if (inMessages !== undefined && inMessages.digest === digest) return undefined
    let text = rendered.text
    let entries = rendered.entries
    if (text === '') {
      // 开启态但没有可发现工具：只有历史上发过目录时才发一条空清单（作废旧清单）。
      if (!published) return undefined
      text = '<system-reminder>\n当前没有可供按需激活的工具；本会话中更早发布的可发现工具清单作废。\n</system-reminder>'
      entries = []
    }
    let createUserMessage
    try {
      createUserMessage = await resolveCreateUserMessage()
    } catch {
      createUserMessage = null
    }
    if (typeof createUserMessage !== 'function') {
      if (!createUserMessageWarned) {
        createUserMessageWarned = true
        ctx.logger?.warn?.('tool-discovery: 解析不到宿主的 @deepseek-ai/dsh-llm，跳过可发现工具目录注入（其余策略不受影响）')
      }
      return undefined
    }
    return createUserMessage({
      content: [{ type: 'text', text }],
      source: {
        kind: CATALOG_KIND,
        form: 'catalog',
        entries,
        ...(published ? { update: true } : {}),
        digest,
      },
    })
  }

  // 每步 pre-step 在 system prompt 之后注入插件上下文消息（不修改 system prompt）。
  // 失败开放：任何异常都原样返回 decision。
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision?.kind !== 'enter') return decision
    signal?.throwIfAborted?.()
    let message
    try {
      message = await buildCatalogMessage(agent, decision.messages)
    } catch {
      return decision
    }
    if (message === undefined) return decision
    signal?.throwIfAborted?.()
    return { ...decision, messages: [...decision.messages, message] }
  })

  // ---------------------------------------------------------------- 步级准入闸

  /**
   * 本轮的「模型可见」名单：`agent → Set<工具名>`。
   * 由 {@link syncAdmission} 写入，`tool_discovery` 与面板复用它，
   * 保证「提示词列出来的」和「声明里给的」永远是同一份。
   */
  const admitted = new WeakMap()

  /** 准入闸安装状态：`installed === false` 表示宿主既没有 per-agent 限制也没有 `tools.resolve`。 */
  const admission = modernTools ? installRestrictionAdmission(ctx) : installAdmissionGating(ctx)
  ctx.effect(() => () => admission.restore(), 'tool-discovery: admission gate')
  // 第一个步级准入可能早于任何一次组装：让闸门自己现算名单。
  admission.setResolver((agent) => { syncAdmission(agent) })

  /**
   * 重算一个 agent 的准入名单并交给闸门。
   *
   * 名单 = 默认档 ∪ 保留名 − 屏蔽，每次都从策略现算：面板把某个工具改成
   * 屏蔽、或工作区策略文件被改写，下一步就该生效，不做「只增不减」的历史兜底。
   * 会话激活存在 `activations` 里，激活后下一步自然进默认档。
   *
   * @param agent - 目标 agent。
   * @returns 落定的名单；策略算不出来时返回上一轮名单（失败开放）。
   */
  function syncAdmission(agent) {
    if (agent === undefined || agent === null) return undefined
    let names
    try {
      const policy = policyFor(agent)
      // 读注册表全集（新宿主会并上 agent 作用域贡献），避免与闸门互相递归。
      const schemas = toolDefinitions(agent)
      // 预设/祖先作用域注册的工具（read/write/bash 等）不在无作用域 getAll() 里，
      // 但它们是 restrict.allow 的合法名字；不并进来会把默认档一起藏掉。
      const restrictable = restrictableNames(agent)
      names = new Set()
      for (const schema of schemas) {
        if (policy.bucketOf(schema.name) === 'default') names.add(schema.name)
      }
      for (const name of restrictable ?? []) {
        if (policy.bucketOf(name) === 'default') names.add(name)
      }
      for (const name of RESERVED) {
        // 保留名默认恒进准入；但 tool_discovery 现在允许被屏蔽——用户明确要关掉
        // 按需发现入口时，它必须真的从声明里消失，否则「屏蔽」就是假的。
        // `run_code` 不同：它是 PTC 传输层，屏蔽它等于把整条链路的执行路径删掉。
        if (NEVER_DISCOVERABLE.has(name) && policy.bucketOf(name) === 'blocked') continue
        names.add(name)
      }
    } catch {
      return admitted.get(agent)
    }
    admitted.set(agent, names)
    admission.setAllowed(agent, names)
    return names
  }

  /**
   * 面板改完策略后，让所有活 agent 的准入名单立刻按新策略重算。
   *
   * 新宿主的可见集由 per-agent `restrict` 决定，而它在模型步骤开始前就被捕获：
   * 只等下一步组装再算会整整晚一步。这里同步换掉限制，下一步就按新策略裁。
   *
   * @returns 无返回值；单个 agent 算不出来不影响其余 agent。
   */
  function refreshLiveAgents() {
    let agents = []
    try {
      agents = ctx.agents.list()
    } catch {
      return
    }
    for (const agent of agents) {
      try {
        syncAdmission(agent)
      } catch {
        /* 失败开放：宁可多给工具，也不让面板保存失败 */
      }
    }
  }

  // 宿主 0.2.2 起 `assemble` 的返回值由宿主自己拼 tools，瀑布改它无效；
  // 这一层保留给 0.2.0/0.2.1，同时也负责在每轮组装时刷新准入名单。
  ctx.on('system-prompt/assemble', async (assembly, assembleContext, next) => {
    const result = await next()
    const agent = assembleContext?.agent ?? assembleContext?.scope
    if (agent === undefined || agent === null) return result
    // 失败开放：策略算不出来时保持原样，宁可多给工具也不能让整轮组装失败。
    try {
      const allowed = syncAdmission(agent)
      if (admission.installed || allowed === undefined) return result
      const kept = []
      for (const schema of result.tools ?? []) {
        if (allowed.has(schema.name)) kept.push(schema)
      }
      result.tools = kept
    } catch {
      /* 保持 result 原样 */
    }
    return result
  })

  // ---------------------------------------------------------------- 宿主消息构造器

  /** `createUserMessage` 解析失败的 warn 只报一次（同一进程里解析结果不会变）。 */
  let createUserMessageWarned = false

  /** 懒解析宿主的 `createUserMessage`（见 {@link resolveCreateUserMessage}）。 */
  let createUserMessagePromise

  /**
   * 解析宿主自己的 `createUserMessage`（构造可发现工具目录消息用）。
   *
   * 本插件可能是 `link:` 安装（模块真实路径在仓库目录，不在 profile 的 node_modules 下），
   * 从模块自身位置 ``import('@deepseek-ai/dsh-llm')`` 会 `ERR_MODULE_NOT_FOUND`；
   * 所以按三条锚点依次找，**任一路成功就够**：
   *
   * 1. 裸 import —— 正常 npm 安装（与 OpenViking 插件同款写法）；
   * 2. 宿主进程入口（`process.argv[1]`）那棵依赖树 —— 运行中的宿主必然依赖 dsh-llm；
   * 3. `$DSH_HOME/profiles/node_modules` —— profile 级依赖树（OpenViking 就是从这儿解析到的）。
   *
   * 全失败时返回 `null` 并放弃注入：消息的身份/冻结不变量归宿主所有，
   * 手搓一个「同形状」对象不如不做。
   *
   * @returns {Promise<((input: object) => object) | null>} 构造器，或 null。
   */
  function resolveCreateUserMessage() {
    if (createUserMessagePromise !== undefined) return createUserMessagePromise
    createUserMessagePromise = (async () => {
      try {
        const mod = await import('@deepseek-ai/dsh-llm')
        if (typeof mod.createUserMessage === 'function') return mod.createUserMessage
      } catch {
        /* link 安装：模块路径下没有宿主依赖树，继续换锚点。 */
      }
      try {
        const { createRequire } = await import('node:module')
        const { pathToFileURL } = await import('node:url')
        const anchors = [
          process.argv[1],
          join(dshHome(), 'profiles', 'node_modules', 'noop.js'),
        ]
        for (const anchor of anchors) {
          if (typeof anchor !== 'string' || anchor === '') continue
          try {
            const resolved = createRequire(anchor).resolve('@deepseek-ai/dsh-llm')
            const mod = await import(pathToFileURL(resolved).href)
            if (typeof mod.createUserMessage === 'function') return mod.createUserMessage
          } catch {
            /* 换下一个锚点 */
          }
        }
      } catch {
        /* 拿不到 createRequire 模块也算解析失败 */
      }
      return null
    })()
    return createUserMessagePromise
  }

  // 启动期预热：拿到宿主构造器要动态 import，先解析掉，第一步 pre-step 时就不用等。
  void resolveCreateUserMessage()

  // 新 agent（子代理 / teammate）在它自己的第一步 `resolve` 之前把闸门装好，
  // 否则第一次步级准入会拿到没被收窄的全集。
  ctx.on('agent/created', ({ agent }) => {
    try {
      syncAdmission(agent)
    } catch {
      /* 建闸失败不影响 agent 创建 */
    }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    admitted.delete(agent)
    admission.forget(agent)
  })

  // 注册表一有变动就把所有活着的 agent 的准入名单重算一遍。
  // 场景：会话已经建好、第一步的 `resolve` 也跑过了，某个插件的 `apply`
  // 这时才把它的工具注册进来（宿主 0.2.2 实测：boot 时 31 个 bundle 的
  // `apply` 谁先谁后并无保证，gitea 那 7 个工具就晚于 `agent/created`）。
  // 不在这里补算，工作区里明明写着 `default` 的工具要等到下一步才进声明——
  // 用户看到的就是「默认可用却没可见」。boot 期还没有 agent，`list()` 为空，
  // 这条监听基本零成本。
  ctx.on('tools/change', () => {
    let agents = []
    try {
      agents = ctx.agents.list()
    } catch {
      return
    }
    for (const agent of agents) {
      try {
        if (admission.isRetired(agent)) continue
        syncAdmission(agent)
      } catch {
        /* 单个 agent 算不出来不影响其余 agent，也不影响注册本身 */
      }
    }
  })

  // ---------------------------------------------------------------- 执行闸

  ctx.tools.guard((execution) => {
    const agent = execution.agent
    if (agent === undefined || agent === null) return undefined
    try {
      if (policyFor(agent).bucketOf(execution.name) !== 'blocked') return undefined
      return `工具 ${execution.name} 在当前工作区被屏蔽（dsh-tool-discovery）。`
    } catch {
      return undefined
    }
  })

  // ---------------------------------------------------------------- tool_discovery

  ctx.tools.register({
    name: TOOL_DISCOVERY,
    description:
      'Discover tools that are not loaded by default. Discoverable tools are published in the ' +
      'injected <available_tools> catalog with a one-line summary; call tool_discovery with a name ' +
      'fragment or a plain-language intent to inspect matches, then call it again with activate:true ' +
      'to load the tool into your declaration. Blocked tools never appear here.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Name fragment or natural-language intent, e.g. "mail" or "管理定时提醒".',
        },
        name: {
          type: 'string',
          description: 'Exact tool name; takes precedence over query.',
        },
        activate: {
          type: 'boolean',
          description: 'Load the matched tool (exact `name`, or the only match) into this session.',
        },
        limit: {
          type: 'number',
          description: 'Maximum matches to return (default 10, clamped to 20).',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          // 本次调用后的**全量**激活名单；只有真正激活时才有。
          // 它不是给模型看的（render 只出 text），而是给 presentationMeta 做日志投影用，
          // 满足宿主「携带状态的事件必须带改完之后完整状态」的硬规则。
          activated: { type: 'array', items: { type: 'string' } },
        },
        required: ['text'],
        additionalProperties: false,
      },
      render(_args, value) {
        return [{ type: 'text', text: value.text }]
      },
      /**
       * 把本次激活后的完整名单投影进 `tool/result.meta`，随会话日志落盘。
       *
       * 投影进来的 meta 由 {@link foldActivationEvent} 读回，从而让「激活」在
       * 重启 / 恢复会话后依然有效。
       *
       * **返回值必须永远是合法 JSON**：宿主的执行管线会对投影结果做 lossless
       * 快照（`snapshotJsonValue`），`undefined` 不在合法 JSON 集合里，会被判成
       * `output.presentationMeta returned non-lossless JSON` 并把**整次工具调用**
       * 变成无效输出（2026-11-14 线上踩过：凡是没激活的查询类调用全部报错）。
       * 所以查询类调用返回**空名单**而不是 `undefined`——{@link foldActivationEvent}
       * 见到空名单按「无变化」处理，语义不变。
       *
       * @param _args - 模型参数（这里不需要）。
       * @param value - 校验通过的工具输出。
       * @returns 投影对象（`{ tag, tools }`，`tools` 可能为空数组）。
       */
      presentationMeta(_args, value) {
        const activated = value?.activated
        const tools = Array.isArray(activated) ? activated.filter((item) => typeof item === 'string') : []
        return { tag: ACTIVATION_META_TAG, tools: [...tools] }
      },
    },
    async execute(args, execution) {
      const agent = execution.agent
      if (agent === undefined || agent === null) throw new Error('tool_discovery 只能在 agent 会话里调用')
      const policy = policyFor(agent)
      const candidates = discoverableSchemas(agent, policy)
      const wanted = typeof args.name === 'string' && args.name !== '' ? args.name : undefined
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      if (wanted === undefined && query === '') throw new Error('tool_discovery 需要 query 或 name')
      const limit = clamp(Number(args.limit) || 10, 1, 20)
      const matches = wanted === undefined
        ? rank(candidates, query).slice(0, limit)
        : candidates.filter((item) => item.name === wanted)

      if (matches.length === 0) {
        return { text: `Not found: ${wanted ?? query}（可发现工具外的东西不会出现在这里）` }
      }

      if (args.activate === true) {
        const target = wanted !== undefined ? matches[0] : (matches.length === 1 ? matches[0] : undefined)
        if (target === undefined) {
          return { text: `需要更精确的 name：${matches.map((item) => item.name).join(' / ')}` }
        }
        const sessionId = sessionIdOf(agent)
        const set = activations.get(sessionId) ?? new Set()
        set.add(target.name)
        activations.set(sessionId, set)
        // 激活后同一轮就把准入名单刷新，下一步的声明里才真的带上这个工具。
        syncAdmission(agent)
        return {
          text: `Successfully activated tools: ${target.name}\n${target.name} — ${target.summary}`,
          // 全量名单（不是增量）：fold 直接采纳，last-write-wins。
          activated: [...set],
        }
      }

      const lines = [`Matched ${matches.length} discoverable tool(s)：`]
      for (const item of matches) lines.push(`- ${item.name} — ${item.summary}`)
      lines.push('带 activate:true 再调一次即可加载（name 精确指定）。')
      return { text: lines.join('\n') }
    },
  })

  /**
   * 当前 agent 可见、且落在「可发现」档的工具。
   * @param agent - 目标 agent。
   * @param policy - 该 agent 的合成策略。
   * @returns `[{ name, summary, description }]`，按名字排序。
   */
  function discoverableSchemas(agent, policy) {
    const schemas = toolDefinitions(agent)
    const rows = []
    for (const schema of schemas) {
      if (RESERVED.has(schema.name)) continue
      if (policy.bucketOf(schema.name) !== 'discoverable') continue
      rows.push({
        name: schema.name,
        summary: summarize(schema.description, policy.summaryChars),
        description: typeof schema.description === 'string' ? schema.description : '',
      })
    }
    rows.sort((a, b) => a.name.localeCompare(b.name))
    return rows
  }

  // ---------------------------------------------------------------- 面板路由

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE_PREFIX}/data`,
    handler: (req, res) => handleData(req, res),
  }), `tool-discovery: GET ${ROUTE_PREFIX}/data`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE_PREFIX}/policy`,
    handler: (req, res) => handlePolicy(req, res),
  }), `tool-discovery: POST ${ROUTE_PREFIX}/policy`)

  /**
   * 估一条视图的注入消耗：可发现工具目录（插件上下文消息，进模型、随历史每轮重发）。
   *
   * @param policy - 该视图的策略。
   * @param tools - 数据面工具表（含 `bucket` 与 `summary`）。
   * @returns {{ available: boolean, tools: number, budgetChars: number, truncated: boolean,
   *   catalog: { chars: number, approxTokens: number, tools: number },
   *   totalApproxTokens: number }} 消耗描述。
   */
  function describeInjectionCost(policy, tools) {
    const rows = tools
      .filter((tool) => tool.bucket === 'discoverable' && !RESERVED.has(tool.name))
      .map((tool) => ({ name: tool.name, summary: tool.summary }))
    const rendered = renderCatalog(rows, policy, { update: false })
    const tokens = estimateTokens(rendered.text)
    return {
      available: rendered.text !== '',
      tools: rows.length,
      budgetChars: policy.budgetChars,
      truncated: rendered.omitted > 0,
      catalog: { chars: rendered.text.length, approxTokens: tokens, tools: rendered.entries.length },
      totalApproxTokens: tokens,
    }
  }

  /**
   * 面板读接口：给一段工具表（含档位）与两层策略原文，供两个面板渲染。
   * @param req - 传入请求。
   * @param res - 应答对象。
   * @returns 应答写完即返回。
   */
  async function handleData(req, res) {
    if (rejectUntrusted(req, res)) return
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
    const url = new URL(req.url ?? `${ROUTE_PREFIX}/data`, 'http://tool-discovery.local')
    const sessionId = url.searchParams.get('sessionId') ?? undefined
    const explicitWorkspace = url.searchParams.get('workspacePath') ?? undefined
    try {
      const agent = sessionId === undefined ? undefined : ctx.agents.get(sessionId)
      const workspacePath = explicitWorkspace ?? workspacePathOf(agent)
      const policy = agent === undefined && explicitWorkspace === undefined
        ? policyForGlobal()
        : policyForAgentOrPath(agent, workspacePath)
      // 工具全集：全局视图始终算一份；agent preset 把文件工具挂在 agent 作用域上，
      // 只看全局视图会漏掉一大半，所以还要并上看得到的 agent 可见表。
      //
      // **作用域**：只有全局面板（不带任何参数）才并**所有**活 agent；工作区面板
      // （带 sessionId / workspacePath）只并**同一工作区**的活 agent。曾经的实现一律
      // 全并，导致在 A 项目会话里挂载的项目 MCP（如 /data/dongasai/emlogcl 的
      // `mcp__emlog__*`）出现在 B 工作区（BevyRtsDemo）的面板里，还挂着「继承全局」
      // 角标——那个工具在 B 工作区的会话里根本不存在，改它只会得到一个无效档位。
      const universe = new Map()
      const collect = (scopeAgent) => {
        for (const schema of toolDefinitions(scopeAgent)) {
          if (!universe.has(schema.name)) universe.set(schema.name, schema)
        }
      }
      collect(undefined)
      let liveSessions = []
      try {
        liveSessions = ctx.agents.list().map((item) => ({
          id: String(item.id),
          cwd: typeof item.session?.header?.cwd === 'string' ? item.session.header.cwd : null,
        }))
      } catch {
        liveSessions = []
      }
      // 带了 sessionId 或 workspacePath 就是工作区视图：只并同工作区的 agent。
      // 判定复用 `workspacePathOf`（与面板自己解析目标工作区同一套逻辑），
      // 这样会话 cwd 是工作区子目录、或登记表里一对多时不会漏算/错算。
      const scoped = sessionId !== undefined || explicitWorkspace !== undefined
      for (const session of liveSessions) {
        const liveAgent = ctx.agents.get(session.id)
        if (liveAgent === undefined) continue
        if (scoped) {
          const liveWorkspace = workspacePathOf(liveAgent)
          if (workspacePath === undefined || liveWorkspace !== workspacePath) continue
        }
        collect(liveAgent)
      }
      // 同名 agent 也可能没进 `list()`（登记表滞后），显式给了 agent 就务必算上它。
      if (agent !== undefined) collect(agent)
      const tools = [...universe.values()]
        .map((schema) => ({
          name: schema.name,
          bucket: policy.bucketOf(schema.name),
          // 这一档是「继承来的」还是「本工作区单独写的」——工作区面板据此挂角标。
          origin: policy.originOf(schema.name),
          summary: summarize(schema.description, policy.summaryChars),
          source: sourceOf(schema.name),
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
      sendJson(res, 200, {
        ok: true,
        sessionId: sessionId ?? null,
        workspacePath: workspacePath ?? null,
        workspaces: listWorkspaces(),
        sessions: liveSessions,
        // 总开关的生效值与来源：「本工作区写的」还是「全局底」——面板的小标题据此说明。
        autoDiscover: {
          enabled: policy.autoDiscover,
          origin: policy.autoOrigin,
          global: policy.global.autoDiscover,
          workspace: policy.workspace.autoDiscover ?? null,
        },
        global: {
          defaultTools: [...policy.global.defaultTools],
          blockedTools: [...policy.global.blockedTools],
          autoDiscover: policy.global.autoDiscover,
          indexBudgetChars: policy.global.indexBudgetChars,
          summaryChars: policy.global.summaryChars,
        },
        workspace: {
          default: [...policy.workspace.default],
          blocked: [...policy.workspace.blocked],
          autoDiscover: policy.workspace.autoDiscover ?? null,
          indexBudgetChars: policy.workspace.indexBudgetChars ?? null,
        },
        counts: {
          total: tools.length,
          default: tools.filter((tool) => tool.bucket === 'default').length,
          discoverable: tools.filter((tool) => tool.bucket === 'discoverable').length,
          blocked: tools.filter((tool) => tool.bucket === 'blocked').length,
        },
        // 注入消耗的粗估：面板据此提示「这份可发现工具目录大概占多少上下文」。
        // 目录作为插件上下文消息注入会话历史，随每轮请求重发；用面板同一份工具表
        // 算，保证与列表口径一致。
        injection: describeInjectionCost(policy, tools),
        // 准入闸是否真的装上：宿主 < 0.2.2 没有 tools.resolve，只能靠老的
        // 瀑布过滤；面板据此提示「隐藏功能当前是降级态」。
        admission: { installed: admission.installed },
        tools,
      })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: 'collect-failed', message: messageOf(error) })
    }
  }

  /**
   * 面板写接口：保存全局或某一个工作区的策略文件，并作废旧缓存戳。
   * @param req - 传入请求。
   * @param res - 应答对象。
   * @returns 应答写完即返回。
   */
  async function handlePolicy(req, res) {
    if (rejectUntrusted(req, res)) return
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
    try {
      const body = await readBody(req)
      const scope = body?.scope
      if (scope !== 'global' && scope !== 'workspace') {
        return sendJson(res, 400, { ok: false, error: 'bad-scope', message: "scope 只能是 'global' 或 'workspace'" })
      }
      const file = scope === 'global'
        ? globalFilePath
        : policyFileFor(body.workspacePath)
      if (file === undefined) {
        return sendJson(res, 400, { ok: false, error: 'missing-workspace', message: '工作区策略需要 workspacePath' })
      }
      // 请求里没带 `autoDiscover` = 「不动这个开关」：沿用磁盘上原来的值。
      // 不这么做的话，面板改一档名单就会把开关静默重置成「继承全局」。
      const requested = isRecord(body.value) ? body.value : {}
      const previous = readJsonFile(file)
      const autoDiscover = typeof requested.autoDiscover === 'boolean'
        ? requested.autoDiscover
        : optionalBoolean(isRecord(previous) ? previous.autoDiscover : undefined)
      const merged = { ...requested, autoDiscover }
      const value = scope === 'global'
        ? normalizeGlobal(merged, base)
        : normalizeWorkspace(merged)
      writeJsonAtomic(file, serializePolicy(scope, value))
      globalCache = { stamp: '', value: undefined }
      workspaceCache.delete(file)
      refreshLiveAgents()
      sendJson(res, 200, { ok: true, scope, path: file })
    } catch (error) {
      sendJson(res, 400, { ok: false, error: 'write-failed', message: messageOf(error) })
    }
  }

  /**
   * 没有会话时的策略视图：只有全局层。
   * @returns 只有 `global` 的策略对象，`workspace` 为空。
   */
  function policyForGlobal() {
    const global = readGlobal()
    return makePolicyView({ global, workspace: EMPTY_WORKSPACE, workspacePath: undefined, activated: EMPTY_SET })
  }

  /**
   * 面板显式指定工作区（未必有活会话）时的策略视图。
   * @param agent - 会话对应 agent，可为空。
   * @param workspacePath - 显式工作区路径，可为空。
   * @returns 合成后的策略对象。
   */
  function policyForAgentOrPath(agent, workspacePath) {
    if (agent !== undefined) return policyFor(agent)
    const global = readGlobal()
    const workspace = readWorkspace(workspacePath)
    return makePolicyView({ global, workspace, workspacePath, activated: EMPTY_SET })
  }

  /**
   * 工作区登记表 → 面板下拉项。
   * @returns `[{ id, path, title }]`。
   */
  function listWorkspaces() {
    try {
      return ctx.workspaceRegistry.list().map((item) => ({
        id: String(item.id),
        path: workspaceItemPath(item) ?? '',
        title: item.title,
      }))
    } catch {
      return []
    }
  }

  /**
   * 工作区策略文件绝对路径。
   * @param workspacePath - 工作区根目录。
   * @returns 路径；缺省时 `undefined`。
   */
  function policyFileFor(workspacePath) {
    if (typeof workspacePath !== 'string' || workspacePath === '') return undefined
    return join(workspacePath, base.workspacePolicyFile)
  }

  /**
   * 信任围栏：不可信来源直接 403，返回 `true` 表示已经应答。
   * @param req - 传入请求。
   * @param res - 应答对象。
   * @returns 是否已经应答。
   */
  function rejectUntrusted(req, res) {
    // 0.3.0 起 `connection.requestRejection` 被路由的 `auth` 策略取代（默认 required），
    // 手工再拒一次只会把所有面板请求打成 403。老宿主仍走原来的围栏。
    if (typeof ctx.connection?.requestRejection !== 'function') return false
    let rejection
    try {
      rejection = ctx.connection.requestRejection(req)
    } catch {
      rejection = 403
    }
    if (rejection === undefined) return false
    res.statusCode = rejection
    res.end()
    return true
  }
}

/**
 * 把三层策略合成一个按工具名判档的视图（三处策略视图共用，保证判定顺序永远只有一套）。
 *
 * ## 「关闭自动发现」总开关
 *
 * 开关关掉时（`workspace.autoDiscover ?? global.autoDiscover === false`），本插件**整体退出**，
 * 语义等价于「这个插件没装」，而不是「换一套规则继续裁」：
 *
 * - 所有已注册的工具**原样直通**——一律按默认可用处理，声明里拿到完整 schema。
 *   用户此前写进屏蔽名单的名字同样直通：插件退出后它无权再收窄任何东西
 *   （2026-12-07 用户拍板：「相当于插件被卸载」，不是「换成屏蔽」）。
 * - 只有 `tool_discovery` 自己消失（见下）——它是本插件的入口，插件退出了入口自然不存在。
 * - 不再注入可发现工具目录（不修改 system prompt，也不再注入插件上下文消息），
 *   也不再有任何激活状态参与判定。
 *
 * 为什么入口工具必须跟着消失：只要 `tool_discovery` 还在声明里，模型就仍可能调它、
 * 插件就必须继续维护索引与激活状态——那就不叫退出。反过来，卸载插件时它本来也不存在。
 *
 * @param {object} parts - `{ global, workspace, workspacePath, activated }`。
 * @returns 策略视图：`bucketOf` / `originOf` / `autoDiscover` / `autoOrigin` / 预算与各层原值。
 */
function makePolicyView(parts) {
  const { global, workspace, workspacePath, activated } = parts
  const blocked = new Set([...global.blockedTools, ...workspace.blocked])
  const defaults = new Set([...global.defaultTools, ...workspace.default])
  // 工作区自己写过哪些名字：originOf 靠它区分「继承」与「本工作区单独设置」。
  const workspaceBlocked = new Set(workspace.blocked)
  const workspaceDefault = new Set(workspace.default)
  // 总开关：工作区显式写过就以它为准（可覆盖全局），否则跟随全局。
  const autoDiscover = workspace.autoDiscover ?? global.autoDiscover
  const autoOrigin = workspace.autoDiscover === undefined ? 'global' : 'workspace'
  return {
    global,
    workspace,
    workspacePath,
    activated,
    autoDiscover,
    autoOrigin,
    bucketOf(toolName) {
      if (autoDiscover === false) {
        // 总开关关掉：插件整体退出，等价于「没装这个插件」。
        // 因此任何工具都不再被本插件收窄——**包括用户此前写进屏蔽名单的名字**：
        // 插件退出了就无权继续裁上下文，全部按默认可用直通（2026-12-07 用户拍板）。
        //
        // 这条必须**先于**屏蔽名单判定：屏蔽名单本身也是本插件的策略，插件退出后
        // 它一并不生效。唯一例外是本插件自己的入口工具——它还留在声明里，模型就会
        // 继续调它、插件就得继续维护索引与激活状态，那就不叫退出。
        if (NEVER_DISCOVERABLE.has(toolName)) return 'blocked'
        return 'default'
      }
      // 屏蔽优先：用户可以明确关掉 tool_discovery（不再需要按需发现时）。
      if (blocked.has(toolName)) return 'blocked'
      if (activated.has(toolName)) return 'default'
      if (defaults.has(toolName)) return 'default'
      // 入口工具不允许掉进「可发现」：那它自己就调不到了。兜底改成默认可用。
      if (NEVER_DISCOVERABLE.has(toolName)) return 'default'
      return 'discoverable'
    },
    /**
     * 这一档是**谁**定的：给工作区面板挂角标用（继承全局 / 本工作区单独设置）。
     *
     * 判定顺序必须与 {@link bucketOf} 逐条对齐——档位怎么算出来，来源就怎么报；
     * 两者错位会让面板显示「本工作区设置成屏蔽」而实际生效的是全局屏蔽。
     *
     * @param toolName - 工具名。
     * @returns `'workspace' | 'session' | 'global' | 'auto-discover' | 'none'`。
     *   `auto-discover` = 关闭态下本插件的入口工具（它随插件退出一起被摘掉）；
     *   `none` = 没有任何一层显式写过它（落在「其余一律可发现」的兜底，或关闭态下的直通）。
     */
    originOf(toolName) {
      if (autoDiscover === false) {
        // 与 bucketOf 逐条对齐：关掉后插件整体退出，谁都不是「本工作区/全局设定的默认」。
        // 入口工具报 `auto-discover`（= 因为它自己在关闭态下被摘掉），其余一律 `none`
        // （= 没有哪一层管它，它就是直通）。面板据此不再挂「继承全局」之类的角标。
        return NEVER_DISCOVERABLE.has(toolName) ? 'auto-discover' : 'none'
      }
      if (blocked.has(toolName)) return workspaceBlocked.has(toolName) ? 'workspace' : 'global'
      if (activated.has(toolName)) return 'session'
      if (workspaceDefault.has(toolName)) return 'workspace'
      if (global.defaultTools.has(toolName)) return 'global'
      return 'none'
    },
    budgetChars: workspace.indexBudgetChars ?? global.indexBudgetChars,
    summaryChars: workspace.summaryChars ?? global.summaryChars,
  }
}

// ------------------------------------------------------------------ 纯函数

/** 激活 projection 的空状态（冻结，避免调用方改到常量）。 */
const EMPTY_ACTIVATION = Object.freeze({ tools: Object.freeze([]) })

/**
 * 激活 projection 的状态 schema。
 *
 * 宿主只用到 `.parse`（读 checkpoint 行时校验），所以这里手写一个最小实现而不引
 * `zod`：本插件是零依赖的私有包，工作区里没有 `node_modules`，`import 'zod'` 会在
 * 加载期就 `ERR_MODULE_NOT_FOUND`。
 *
 * 校验失败必须抛——registry 把抛出的 `parse` 当作「这行 checkpoint 不可用」，
 * 会退回 `init` 重新 fold，正是我们要的降级路径。
 */
const activationStateSchema = {
  /**
   * 校验并归一化一份激活状态。
   * @param value - 待校验值（可能来自 checkpoint 行）。
   * @returns 归一化后的 `{ tools: string[] }`。
   */
  parse(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError('tool-discovery:activation state must be an object')
    }
    const tools = value.tools
    if (!Array.isArray(tools) || tools.some((item) => typeof item !== 'string')) {
      throw new TypeError('tool-discovery:activation state.tools must be a string array')
    }
    return { tools: [...new Set(tools)] }
  },
}

/**
 * 激活 projection 的纯 fold：一条 `tool/result` 带着本插件的激活 meta 时，
 * 直接采纳它携带的**全量**名单。
 *
 * 为什么是全量而不是增量：宿主有硬规则「携带状态的事件必须带改完之后完整的状态」，
 * 所以 `presentationMeta` 写进 meta 的是激活后的完整名单，last-write-wins 即正确。
 *
 * @param state - 覆盖此前全部事件的状态。
 * @param event - 下一条已提交的会话事件。
 * @returns 下一个状态；与本 unit 无关的事件必须返回**同一个引用**（零下游工作）。
 */
function foldActivationEvent(state, event) {
  if (event?.type !== 'tool/result') return state
  const meta = event.data?.meta
  if (meta === null || typeof meta !== 'object') return state
  if (meta.tag !== ACTIVATION_META_TAG || !Array.isArray(meta.tools)) return state
  const tools = meta.tools.filter((item) => typeof item === 'string')
  if (tools.length === 0) return state
  return { tools: [...new Set(tools)] }
}

/**
 * 从一个 projection 状态里取激活名单。
 * @param state - projection 状态，可为空。
 * @returns 名字数组；状态不可用时返回空数组。
 */
function activationToolsOf(state) {
  if (state === null || typeof state !== 'object' || !Array.isArray(state.tools)) return []
  return state.tools.filter((item) => typeof item === 'string')
}

/**
 * 从一个 agent 取会话 id。
 * @param agent - 目标 agent，可为空。
 * @returns 会话 id 字符串；没有 id 时 `undefined`。
 */
function sessionIdOf(agent) {
  const id = agent?.id
  return id === undefined ? undefined : String(id)
}

/** 空工作区策略（冻结，避免调用方改到常量）。 */
const EMPTY_WORKSPACE = Object.freeze({
  default: Object.freeze([]),
  blocked: Object.freeze([]),
  autoDiscover: undefined,
  indexBudgetChars: undefined,
  summaryChars: undefined,
})

/** 空集合常量。 */
const EMPTY_SET = new Set()

/** MCP 工具命名规则：`mcp__server__tool`。 */
const MCP_NAME = /^mcp__([\s\S]+?)__([\s\S]+)$/

/**
 * 供应商命名约定表。Host 的工具注册表不记录 owner，register 拦截只能捕获本插件
 * 加载之后的注册（插件 `apply()` 的相对顺序由模块导入竞速决定、不可靠），其余
 * 按命名约定兜底。先按精确名、再按前缀，命中即止；都未命中的走拦截结果或
 * 「其他」。
 *
 * 每行的 `vendor` 是**真实 bundle id**（经 {@link prettifyName} 归一同表），与
 * 拦截路径捕获的插件名归一后产出的 id 逐字一致——约定策略（本表）与实际捕获
 * （拦截）必须落到同一个供应商 id，否则同一个供应商的工具会被拆到两组。
 * 新增插件的供应商行时，按 bundle 顺序决定先后（← 面板里的供应商展示顺序，
 * client 半边的 `VENDOR_ORDER` 同步）。
 *
 * 第一方行为家族（teams/subagent/schedule/goal/mcp-resources/cordis）在运行 profile
 * 中不是独立 bundle，按其归属能力单列供应商，便于管理而非塞进「内核」。
 */
const VENDOR_RULES = [
  {
    vendor: 'core', label: '内核',
    names: [
      'bash', 'read', 'write', 'edit', 'glob', 'grep', 'present', 'read_image',
      'todo_write', 'ask_user_question', 'skill', 'plugin_manager', 'exit_plan_mode',
      'job_list', 'job_kill', 'job_output',
      // 第一方工具 bundle（`@deepseek-ai/dsh-tool-*`）——拦截路径经 prettifyName
      // 得到 `tool-*` 也归内核（见 sourceOf），这里补齐精确名让两条路径一致。
      'working_directory', 'workflow', 'plugin_market', 'session_search', 'session_trace',
      'session_event_read', 'session_event_trace', 'create_worktree',
      'load_workspace_dependencies', 'str_replace_editor', 'apply_patch', 'ralph',
    ],
  },
  // 本插件自己（bundle id: tool-discovery）：入口工具 `tool_discovery`。
  //
  // 它曾经只靠 CORE_TOOLS 兜底，于是面板把它和 read/bash 一起塞进「内核」——
  // 那是本插件的工具，跟宿主内核没有关系。约定表优先于兜底，这里单列一行之后
  // 三条路径（约定表 / 拦截 / 内核兜底）统一收敛到同一个 id：拦截若捕到
  // `@dongasai/dsh-tool-discovery`，prettifyName 归一后同样是 `tool-discovery`。
  { vendor: 'tool-discovery', label: '工具发现', names: ['tool_discovery'] },
  // 官方 web 通道（@deepseek-ai/dsh-web bundle）：web_search / web_fetch
  { vendor: 'web', label: '官方 web', names: ['web_search', 'web_fetch'] },
  // dsh-free-search 插件（bundle id: web-search-free）：免费搜索全家
  { vendor: 'web-search-free', label: '联网搜索（免费）', names: [
    'free_search_test', 'platform_search', 'video_search', 'advanced_search',
    'multi_search', 'research', 'cache_search', 'domain_search', 'weather',
  ] },
  // 自研插件：按各自工具命名约定归供应商
  { vendor: 'gitea-task-issues', label: 'gitea-task-issues', prefixes: ['gitea_'] },
  { vendor: 'sidebar-terminal', label: 'sidebar-terminal', prefixes: ['sidebar_terminal_'] },
  { vendor: 'cron', label: 'cron', names: ['cron'], prefixes: ['cron_'] },
  { vendor: 'debug-web', label: 'debug-web', names: ['dsh_debug_web'] },
  { vendor: 'setting-pro', label: 'setting-pro', prefixes: ['dsh_restart_'] },
  // 简单记忆插件（@dongasai/dsh-sg-mem-client，行 id `decision`）：
  // 记忆 12 件套 + 通用决策 ask + 已发布技能检索（skill_list / skill_read / skill_search）。
  // 这些工具在 boot 早期就注册，register 拦截常常错过，必须靠约定表兜住。
  { vendor: 'sg-mem-client', label: '简单记忆', prefixes: ['memory_'], names: ['ask', 'skill_list', 'skill_read', 'skill_search'] },
  // 第三方插件：@wuzhican/dsh-qbittorrent（挂载 id `qbittorrent`）的 `qb_*` 全家
  { vendor: 'qbittorrent', label: 'qbittorrent', prefixes: ['qb_'] },
  // Host 第一方能力家族（拆出单列比全塞「内核」更利于管理）
  { vendor: 'mcp-resources', label: 'MCP 资源', names: ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] },
  { vendor: 'cordis', label: 'cordis-inspect', prefixes: ['cordis_inspect_'] },
  { vendor: 'teams', label: 'teams', names: ['spawn_teammate', 'send_message', 'wait_agent', 'interrupt_agent', 'list_agents'], prefixes: ['team_task_'] },
  { vendor: 'subagent', label: 'subagent', names: ['subagent', 'subagent_codex', 'subagent_fork', 'list_subagent_models'] },
  { vendor: 'schedule', label: 'schedule', prefixes: ['schedule_'] },
  { vendor: 'goal', label: 'goal', names: ['create_goal', 'get_goal', 'update_goal'] },
]

/**
 * 按命名约定表判定工具供应商；未命中时返回 `undefined` 交给后续层级。
 * @param name - 工具名。
 * @returns `{ id, kind, label }` 或 `undefined`，`id` 即供应商键。
 */
function sourceByRule(name) {
  for (const rule of VENDOR_RULES) {
    if (rule.names !== undefined && rule.names.includes(name)) return { id: rule.vendor, kind: 'local', label: rule.label }
    if (rule.prefixes !== undefined && rule.prefixes.some((prefix) => name.startsWith(prefix))) {
      return { id: rule.vendor, kind: 'local', label: rule.label }
    }
  }
  return undefined
}

/** 已知内核工具（register 拦截未捕获时的兜底，避免误归「其他」）。 */
const CORE_TOOLS = new Set([
  'read', 'write', 'edit', 'glob', 'grep', 'bash', 'todo_write',
  'ask_user_question', 'skill', 'present', 'read_image', 'run_code',
])
// 注意 `tool_discovery` **不在这里**：它是本插件自己的工具，已由 VENDOR_RULES
// 单列成供应商 `tool-discovery`。留在内核集合里会让它在拦截失手时混进「内核」。

/** register 拦截标记，防止 HMR 重载时重复打补丁。 */
const HOOK_MARK = Symbol('tool-discovery:register-hook')

/**
 * 把插件名美化成分组标签：去掉 `@scope/` 与 `dsh-` 前缀，其余原样。
 * @param plugin - fiber.name（如 `@goodandready/dsh-cron` 或 `dsh-sidebar-terminal`）。
 * @returns 标签（如 `cron`、`sidebar-terminal`）。
 */
function prettifyName(plugin) {
  const name = plugin.replace(/^@[^/]+\//, '')
  return name.startsWith('dsh-') ? name.slice(4) : name
}

/**
 * 拦截 `ctx.tools.register`，把每次注册的调用方插件名记进 sourceMap。
 *
 * 利用 Cordis traceable 机制：方法被调用时 `this.ctx` 指向调用方上下文，
 * `this.ctx.fiber.name` 即注册方插件名。`tool-*` 是第一方工具插件的命名
 * 约定，`root` 是无具名插件的根上下文——两者都归「内核」。
 *
 * 沿原型链查找 `register` 的定义点：真实 Cordis 落在 `ToolRuntime.prototype`，
 * 探针桩落在 `ctx.tools` 自身。打补丁后用 `ctx.effect` 注册还原钩子。
 *
 * @param ctx - Host 上下文。
 * @param sourceMap - 写入目标（`toolName → pluginName`）。
 * @returns 卸载钩子（还原原始 register）。
 */
function hookRegisterSource(ctx, sourceMap) {
  let holder = ctx.tools
  let original = null
  while (holder !== null && holder !== undefined) {
    const desc = Object.getOwnPropertyDescriptor(holder, 'register')
    if (desc !== undefined && typeof desc.value === 'function') {
      original = desc.value
      break
    }
    holder = Object.getPrototypeOf(holder)
  }
  if (original === null) return () => {}
  if (original[HOOK_MARK] === true) return () => {}
  const hooked = function register(definition) {
    const disposer = original.call(this, definition)
    try {
      const callerCtx = this?.ctx
      const fiber = callerCtx?.fiber
      const fname = typeof fiber?.name === 'string' && fiber.name !== '' ? fiber.name : 'root'
      sourceMap.set(definition.name, fname)
    } catch { /* 来源捕获失败不影响注册本身 */ }
    return disposer
  }
  Object.defineProperty(hooked, HOOK_MARK, { value: true })
  Object.defineProperty(holder, 'register', {
    value: hooked, writable: true, configurable: true, enumerable: false,
  })
  return () => {
    try {
      Object.defineProperty(holder, 'register', {
        value: original, writable: true, configurable: true, enumerable: false,
      })
    } catch { /* 还原失败忽略 */ }
  }
}

/**
 * 新宿主（DSH 0.3.0+）的准入闸：用 per-agent `agent.ctx.tools.restrict()` 收窄继承工具。
 *
 * 0.2.3-alpha.2 移除了 `ToolsService.resolve()` 与 `schemas()`，模型声明直接来自
 * `ToolStep.capture(ctx.tools, agent)`（即 `getAll(agent)`）。因此「隐藏工具」只能
 * 通过该 agent 作用域的限制实现：注册表会保证声明、查找、执行三者对齐，也不需要
 * 再包宿主的任何方法。
 *
 * 关键约束：
 *
 * - `restrict()` 只作用于**继承来的**工具；agent 自己作用域里的注册（项目 MCP）不受
 *   allow/deny 过滤，这是宿主语义，无法用本插件收窄。
 * - `allow` 里的名字必须已经在该 agent 可继承的注册表里，否则 `restrict()` 抛错；
 *   所以先用无作用域 `getAll()` 兜一遍，只提交真实存在的名字。
 * - 限制变化会同步触发 `tools/change`，而监听器又可能回调 {@link syncAdmission}：
 *   这里用 `pendingKey` 在 `restrict()` 返回前就登记目标名单，避免递归重入。
 *
 * @param ctx - Host 上下文。
 * @returns 与 {@link installAdmissionGating} 同形状的闸门对象（`installed: true`）。
 */
function installRestrictionAdmission(ctx) {
  /** `agent → { key?, pendingKey?, dispose? }`：当前生效的限制与其目标名单。 */
  const live = new Map()
  return {
    installed: true,
    /**
     * 把名单落成该 agent 的 allow 掩码。
     * @param agent - 目标 agent。
     * @param names - 允许模型看见的完整名单（含 agent 作用域工具，落盘时自动过滤）。
     */
    setAllowed(agent, names) {
      if (agent === undefined || agent === null) return
      if (agent.ctx === undefined || agent.ctx === null) return
      if (typeof agent.ctx.tools?.restrict !== 'function') return
      const view = typeof ctx.tools.names === 'function' ? ctx.tools.names(agent) : undefined
      if (!(view?.restrictable instanceof Set)) return
      const inherited = view.restrictable
      // `run_code` 是 PTC 传输层入口，`restrict()` 明确禁止点名它。
      const allow = [...names].filter((name) => name !== 'run_code' && inherited.has(name)).sort()
      const key = allow.join('\n')
      const current = live.get(agent)
      if (current?.key === key || current?.pendingKey === key) return
      // 先登记目标：`restrict()` 内部会同步发 `tools/change`，监听器可能立刻回到这里。
      live.set(agent, { ...current, pendingKey: key })
      let dispose
      try {
        dispose = agent.ctx.tools.restrict({ allow })
      } catch {
        // 名单里有尚未注册的名字（注册表刚变动）就放弃这一轮，等下一次 tools/change 重算。
        live.set(agent, { key: current?.key, dispose: current?.dispose })
        return
      }
      // 新旧限制取交集，先装新的再拆旧的，中间没有窗口。
      current?.dispose?.()
      live.set(agent, { key, dispose })
    },
    setResolver() { /* 新宿主不需要惰性解析器 */ },
    forget(agent) {
      const current = live.get(agent)
      current?.dispose?.()
      live.delete(agent)
    },
    isRetired() { return false },
    restore() {
      for (const current of live.values()) current?.dispose?.()
      live.clear()
    },
  }
}

/**
 * 把宿主的步级准入（`ToolsService.resolve`）包一层，按 agent 收窄可见工具。
 *
 * 为什么必须在这层：宿主 0.2.2 起 `SystemPrompt.assemble` 自己拼 `tools`
 * （`return { ...transformed, tools }`），瀑布里改 `assembly.tools` 被直接覆盖；
 * 而 agent-loop 的 preStep 顺序是 `tools.resolve()` → `systemPrompt.assemble()`，
 * 声明最终来自 `toolSet.view(agent)`。所以**只收窄 resolve 返回的 view**，
 * 注册表、`ctx.tools.schemas()`、面板读到的一切保持完整。
 *
 * 宿主 < 0.2.2 没有 `resolve`（0.2.0-rc.2 / 0.2.1 走瀑布），此时返回
 * `installed: false` 的空闸，插件退回到 `assemble` 里过滤的老路径。
 *
 * @param ctx - Host 上下文。
 * @returns `{ installed, setAllowed, forget, restore }`。
 */
function installAdmissionGating(ctx) {
  let owner = ctx.tools
  let original = null
  let descriptor = null
  while (owner !== null && owner !== undefined) {
    const desc = Object.getOwnPropertyDescriptor(owner, 'resolve')
    if (desc !== undefined && typeof desc.value === 'function') {
      original = desc.value
      descriptor = desc
      break
    }
    owner = Object.getPrototypeOf(owner)
  }
  if (original === null) {
    return { installed: false, setAllowed() {}, setResolver() {}, forget() {}, isRetired() { return false }, restore() {} }
  }

  /** `agent → Set<允许的工具名>`；没登记过的 agent 一律不收窄（失败开放）。 */
  const allowed = new WeakMap()

  /** 已经被 forget 的 agent：闸门不再替它现算，保持「不再收窄」的失败开放语义。 */
  const retired = new WeakSet()

  /** 惰性解析器：宿主先跑 `resolve` 后跑组装，准入名单只能在这里现算。 */
  let resolver

  const hooked = async function resolve(context) {
    const agent = context?.agent
    // 宿主顺序是 resolve → assemble：本轮声明的工具面由 `resolve` 这一层定死，
    // 组装要到它之后才跑。所以**每一次 resolve 都必须按当前策略现算**，不能
    // 只在「第一次还没有名单」时算一次：
    // ① `agent/created` 那一刻算出来的名单可能早于工作区策略落盘 / 早于插件注册
    //    （2026-11-17 实测：会话创建 23 秒后策略文件才写好，第一步因此只拿到
    //    12 个全局默认工具，gitea 全部缺席，直到第二步才补进来）；
    // ② 名单陈旧还会让同一步的「可发现目录」与「声明」互相对不上——目录按实时
    //    注册表算，声明却按旧名单裁。
    // 现算的代价只有一次读文件 + 一次 `schemas()`，每步一次，可忽略。
    if (agent !== undefined && !retired.has(agent) && resolver !== undefined) {
      try {
        resolver(agent)
      } catch {
        /* 失败开放：算不出来就沿用上一轮名单，不让本轮请求失败 */
      }
    }
    const toolSet = await original.call(this, context)
    if (agent === undefined) return toolSet
    // 名单在每次 `view()` 时现读，而不是在 `resolve()` 时闭包捕获：本轮声明要等
    // `buildRequest` 调 `toolSet.view(agent)` 才定下来，中间还隔着一次组装；这期间
    // 有插件注册新工具（`tools/change` → `syncAdmission` 换掉名单）就该当轮生效，
    // 否则又退回「下一步才补上」。`allowed` 没登记时（`dispose` 后）原样放行。
    return {
      dispose: () => toolSet.dispose(),
      view(scope) {
        const visible = toolSet.view(scope)
        const allow = allowed.get(agent)
        if (allow === undefined) return visible
        const narrowed = new Map()
        for (const [name, definition] of visible) if (allow.has(name)) narrowed.set(name, definition)
        return narrowed
      },
    }
  }
  Object.defineProperty(owner, 'resolve', {
    value: hooked, writable: true, configurable: true, enumerable: descriptor.enumerable ?? false,
  })

  return {
    installed: true,
    setAllowed(agent, names) { allowed.set(agent, names) },
    setResolver(fn) { resolver = fn },
    forget(agent) { allowed.delete(agent); retired.add(agent) },
    isRetired(agent) { return retired.has(agent) },
    restore() {
      try {
        Object.defineProperty(owner, 'resolve', {
          value: original, writable: true, configurable: true, enumerable: descriptor.enumerable ?? false,
        })
      } catch { /* 还原失败忽略 */ }
    },
  }
}

/**
 * 归一化时校正「入口工具」的名单写法：**屏蔽优先**，屏蔽了就从默认名单里摘掉。
 *
 * `tool_discovery` 允许被屏蔽，也允许留在默认档，但不允许两边都写——磁盘上留下
 * 「既在默认名单又在屏蔽名单」的记录，面板显示与生效结果会打架。这里按生效语义
 * 收敛：屏蔽名单里有它，就从默认名单摘掉；没写就**不补**（既不替用户做决定，
 * 也让「来源」如实报 none），它不会落到可发现档由读取侧的兜底负责。
 *
 * @param defaultTools - 默认档集合（就地修改）。
 * @param blockedTools - 屏蔽集合（只读判定）。
 * @returns 无。
 */
function normalizeEntryTools(defaultTools, blockedTools) {
  for (const name of NEVER_DISCOVERABLE) {
    if (blockedTools.has(name)) defaultTools.delete(name)
  }
}

/**
 * 归一化插件配置。
 * @param config - 原始配置。
 * @returns 补齐默认值的配置。
 */
function normalizeConfig(config) {
  return {
    defaultTools: stringList(config?.defaultTools, DEFAULT_CONFIG.defaultTools),
    blockedTools: stringList(config?.blockedTools, DEFAULT_CONFIG.blockedTools),
    autoDiscover: booleanOr(config?.autoDiscover, DEFAULT_CONFIG.autoDiscover),
    indexBudgetChars: positiveInt(config?.indexBudgetChars, DEFAULT_CONFIG.indexBudgetChars),
    summaryChars: positiveInt(config?.summaryChars, DEFAULT_CONFIG.summaryChars),
    workspacePolicyFile: typeof config?.workspacePolicyFile === 'string' && config.workspacePolicyFile !== ''
      ? config.workspacePolicyFile
      : DEFAULT_CONFIG.workspacePolicyFile,
  }
}

/**
 * 全局策略 = 插件配置打底、磁盘文件覆盖。
 * @param disk - 磁盘上的全局策略。
 * @param base - 归一化后的插件配置。
 * @returns `{ defaultTools: Set, blockedTools: Set, indexBudgetChars, summaryChars }`。
 */
function normalizeGlobal(disk, base) {
  const source = isRecord(disk) ? disk : {}
  const blockedTools = new Set(stringList(source.blockedTools, [...base.blockedTools]))
  const defaultTools = new Set(stringList(source.defaultTools, [...base.defaultTools]))
  normalizeEntryTools(defaultTools, blockedTools)
  return {
    defaultTools,
    blockedTools,
    autoDiscover: booleanOr(source.autoDiscover, base.autoDiscover),
    indexBudgetChars: positiveInt(source.indexBudgetChars, base.indexBudgetChars),
    summaryChars: positiveInt(source.summaryChars, base.summaryChars),
  }
}

/**
 * 工作区策略：只保留增量（默认发放 / 追加屏蔽 / 预算覆盖）。
 * @param disk - 磁盘上的工作区策略。
 * @returns `{ default: string[], blocked: string[], indexBudgetChars, summaryChars }`。
 */
function normalizeWorkspace(disk) {
  const source = isRecord(disk) ? disk : {}
  const blocked = stringList(source.blocked, [])
  const defaults = stringList(source.default, [])
  // 工作区层用 Set 做一次同样的入口工具校正，再转回数组（保持「只存增量」的形状）。
  const blockedSet = new Set(blocked)
  const defaultSet = new Set(defaults)
  normalizeEntryTools(defaultSet, blockedSet)
  return {
    default: [...defaultSet],
    blocked: [...blockedSet],
    // 只有显式写过才存（undefined = 跟随全局），这样「工作区没动过」与「工作区显式开」可区分。
    autoDiscover: optionalBoolean(source.autoDiscover),
    indexBudgetChars: optionalPositiveInt(source.indexBudgetChars),
    summaryChars: optionalPositiveInt(source.summaryChars),
  }
}

/**
 * 落盘前的序列化：Set 变数组，未覆盖的预算字段不写。
 * @param scope - `global` 或 `workspace`。
 * @param value - 归一化后的策略。
 * @returns 可直接 `JSON.stringify` 的对象。
 */
function serializePolicy(scope, value) {
  if (scope === 'global') {
    return {
      defaultTools: [...value.defaultTools],
      blockedTools: [...value.blockedTools],
      autoDiscover: value.autoDiscover,
      indexBudgetChars: value.indexBudgetChars,
      summaryChars: value.summaryChars,
    }
  }
  return {
    default: value.default,
    blocked: value.blocked,
    ...(value.autoDiscover === undefined ? {} : { autoDiscover: value.autoDiscover }),
    ...(value.indexBudgetChars === undefined ? {} : { indexBudgetChars: value.indexBudgetChars }),
    ...(value.summaryChars === undefined ? {} : { summaryChars: value.summaryChars }),
  }
}

/**
 * 按预算打包目录行。
 * @param rows - `[{ name, summary }]`。
 * @param budget - 留给目录行的字符预算。
 * @param withSummary - 是否带一句话摘要；`false` 时只写名字。
 * @returns `{ lines, chosen, omitted }`；`chosen` 与 `lines` 一一对应。
 */
function packRows(rows, budget, withSummary) {
  const lines = []
  const chosen = []
  let used = 0
  let omitted = 0
  for (const row of rows) {
    const line = formatRow(row, withSummary)
    if (used + line.length + 1 > budget) {
      omitted += 1
      continue
    }
    lines.push(line)
    chosen.push(row)
    used += line.length + 1
  }
  return { lines, chosen, omitted }
}

/**
 * 粗略估算一段文本的 token 数（只用于面板上的消耗提示，不进任何判定）。
 *
 * 按中英混排的经验比例算：CJK 约 1.5 字/token，其余（英文、符号、数字）约 4 字符/token。
 * 不同模型的分词器差异不小，所以面板上必须标「≈」——它是量级参考，不是计费依据。
 *
 * @param {string} text - 待估算文本。
 * @returns {number} 估算 token 数（非负整数）。
 */
function estimateTokens(text) {
  if (typeof text !== 'string' || text === '') return 0
  let cjk = 0
  let other = 0
  for (const char of text) {
    // 中日韩统一表意文字 + 全角标点：按「字」计；其余按字符算。
    if (/[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/.test(char)) cjk += 1
    else other += 1
  }
  return Math.max(0, Math.ceil(cjk / 1.5 + other / 4))
}

/**
 * 索引里的一行。
 * @param {{ name: string, summary: string }} row - 工具名与一句话说明。
 * @param {boolean} [withSummary] - 是否带说明（预算极紧时只列名字）。
 * @returns {string} `- 名字 — 说明` 或 `- 名字`。
 */
function formatRow(row, withSummary = true) {
  return withSummary ? `- ${row.name} — ${row.summary}` : `- ${row.name}`
}

/**
 * 把 `description` 压成一句话：取首句，超长截断并补省略号。
 * @param description - 工具说明。
 * @param maxChars - 上限。
 * @returns 一句话摘要。
 */
function summarize(description, maxChars) {
  const text = typeof description === 'string' ? description.trim().replace(/\s+/g, ' ') : ''
  if (text === '') return '（无说明）'
  const sentence = text.split(/(?<=[。.!?！？；;])\s*/)[0] ?? text
  if (sentence.length <= maxChars) return sentence
  return `${sentence.slice(0, Math.max(1, maxChars - 1))}…`
}

/**
 * 按名字/说明给候选工具打分排序。
 * @param candidates - `[{ name, summary, description }]`。
 * @param query - 查询串。
 * @returns 命中的候选，按分数降序、名字升序。
 */
function rank(candidates, query) {
  const needle = query.toLowerCase()
  const scored = []
  for (const item of candidates) {
    const name = item.name.toLowerCase()
    let score = 0
    if (name === needle) score = 1000
    else if (name.startsWith(needle)) score = 500
    else if (name.includes(needle)) score = 200
    else if (item.summary.toLowerCase().includes(needle)) score = 80
    else if (item.description.toLowerCase().includes(needle)) score = 40
    if (score > 0) scored.push({ ...item, score })
  }
  scored.sort((a, b) => (b.score - a.score) || a.name.localeCompare(b.name))
  return scored
}

/** `$DSH_HOME`（缺省 `~/.dsh`）。 */
function dshHome() {
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim() !== '') return env.trim()
  return join(homedir(), '.dsh')
}

/**
 * 读一个 JSON 文件；不存在或坏掉都当空对象。
 * @param file - 绝对路径。
 * @returns 解析结果或 `undefined`。
 */
function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * 文件戳：`mtime:size`；不存在为 `missing`。
 * @param file - 绝对路径。
 * @returns 戳字符串。
 */
function stampOf(file) {
  try {
    const stat = statSync(file)
    return `${stat.mtimeMs}:${stat.size}`
  } catch {
    return 'missing'
  }
}

/**
 * 原子写 JSON：先写临时文件再 rename，避免读到半个文件。
 * @param file - 目标路径。
 * @param value - 可序列化对象。
 * @returns 无。
 */
function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(temp, file)
}

/**
 * 读请求体并解析 JSON。
 * @param req - 传入请求。
 * @returns 解析后的对象；空体返回 `{}`。
 */
async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  return JSON.parse(text)
}

/**
 * 写一份 JSON 应答。
 * @param res - 应答对象。
 * @param status - HTTP 状态码。
 * @param body - 可序列化应答体。
 * @returns 无。
 */
function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/**
 * 取错误的可读信息。
 * @param error - 任意抛出物。
 * @returns 文本。
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 是否为普通对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 字符串数组归一化：丢掉非字符串与空串，可去重。
 * @param value - 原始值。
 * @param fallback - 不是数组时的回退。
 * @returns 去重后的字符串数组。
 */
function stringList(value, fallback) {
  if (!Array.isArray(value)) return [...fallback]
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * 正整数归一化。
 * @param value - 原始值。
 * @param fallback - 非法时的回退。
 * @returns 合法正整数或回退。
 */
function positiveInt(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

/**
 * 可选正整数。
 * @param value - 原始值。
 * @returns 合法正整数，否则 `undefined`。
 */
function optionalPositiveInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

/**
 * 可选布尔值：只有真正的 `true` / `false` 才采纳，其余一律 `undefined`
 * （表示「这一层没写过」，交给上层跟随或兜底）。
 * @param value - 原始值。
 * @returns 布尔值或 `undefined`。
 */
function optionalBoolean(value) {
  return typeof value === 'boolean' ? value : undefined
}

/**
 * 布尔归一化：不是布尔就回退。
 * @param value - 原始值。
 * @param fallback - 非法时的回退。
 * @returns 布尔值。
 */
function booleanOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 数值夹取。
 * @param value - 原始值。
 * @param min - 下限。
 * @param max - 上限。
 * @returns 夹取后的整数。
 */
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Math.floor(value)))
}
