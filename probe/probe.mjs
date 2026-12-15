/**
 * Host 半边探针：桩 ctx + 真文件系统，逐道闸跑三档策略。
 *
 * 运行：`node probe/probe.mjs`
 * 不留任何产物：临时目录在 probe/.tmp 下，每次先清空。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const tmp = join(here, '.tmp')
rmSync(tmp, { recursive: true, force: true })
mkdirSync(tmp, { recursive: true })
process.env.DSH_HOME = join(tmp, 'home')

// 注入标记必须由**宿主的** createUserMessage 构造（本插件可能是 link 安装，模块自身路径下
// 没有宿主依赖树，只能靠 process.argv[1] 那棵或 profile 那棵）。这里造一棵假宿主依赖树，
// 并把 argv[1] 指进去，让解析链真的走一遍；构造器里打 `probe-host-` 前缀，
// 断言最终消息来自它而不是手搓对象。
const fakeHost = join(tmp, 'fake-host')
const fakeLlmDir = join(fakeHost, 'node_modules', '@deepseek-ai', 'dsh-llm')
mkdirSync(fakeLlmDir, { recursive: true })
writeFileSync(join(fakeLlmDir, 'package.json'), JSON.stringify({
  name: '@deepseek-ai/dsh-llm',
  version: '0.0.0-probe',
  type: 'module',
  exports: { '.': './index.js' },
}))
writeFileSync(join(fakeLlmDir, 'index.js'), [
  'export const PROBE_HOST = true',
  'export function createUserMessage(input) {',
  "  return Object.freeze({ id: `probe-host-${Math.random().toString(36).slice(2)}`, role: 'user', content: input.content, source: input.source })",
  '}',
  '',
].join('\n'))
process.argv[1] = join(fakeHost, 'index.js')

const { apply } = await import('../index.js')

/** 记录探针过闸数。 */
let passed = 0
/**
 * 断言 + 计数。
 * @param {boolean} ok - 是否通过。
 * @param {string} label - 用例名。
 */
function check(ok, label) {
  assert.ok(ok, label)
  passed += 1
}

/** 假的工具表。 */
const TOOLS = [
  { name: 'read', description: '读取文件。第二句不该被索引。' },
  { name: 'bash', description: '执行命令。' },
  { name: 'web_search', description: '检索公开网页，返回标题与链接。' },
  { name: 'mcp__mail__send', description: '通过邮箱服务器发信。' },
  { name: 'danger_tool', description: '危险工具。' },
]

/**
 * 造一个桩 ctx，行为贴近 Cordis 的最小面。
 * @param {object} options - `{ cwd, workspaces }`。
 * @returns 桩上下文。
 */
function makeCtx(options = {}) {
  const tools = new Map()
  for (const tool of options.tools ?? TOOLS) tools.set(tool.name, { ...tool })
  const guards = []
  const sections = []
  const listeners = []
  const routes = new Map()
  /** `ctx.inject` 回调产生的 promise（用例用 settleInjects 等待）。 */
  const injects = []
  const ctx = {
    effect(fn) { const disposer = fn(); return typeof disposer === 'function' ? disposer : () => {} },
    on(event, handler) { listeners.push({ event, handler }); return () => {} },
    tools: {
      // 模拟 Cordis traceable：让拦截到的 register 能读到调用方 fiber
      ctx: options.toolCallerCtx,
      register(definition) { tools.set(definition.name, definition); return () => {} },
      guard(fn) { guards.push(fn); return () => {} },
      schemas(agent) {
        // 全局注册表 + 该 agent 作用域上额外挂的工具。后者用来模拟「项目 MCP 只挂在
        // 自己的会话作用域上」——面板工具全集的作用域断言全靠这一层。
        const scoped = Array.isArray(agent?.scopedTools) ? agent.scopedTools : []
        const all = [...tools.values(), ...scoped]
        return all.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters ?? { type: 'object', properties: {} },
        }))
      },
      // 宿主 0.2.2 的步级准入：`resolve` 返回带 view() 的 toolSet。
      // 只有 options.stepAdmission 为真时才挂上，用来对比「有闸 / 无闸」两条路径。
      ...options.stepAdmission === true
        ? {
            async resolve(context) {
              const agent = context?.agent
              let closed = false
              return {
                dispose() { closed = true },
                view(scope) {
                  if (closed || scope !== agent) return new Map()
                  const visible = new Map()
                  for (const [name, tool] of tools) visible.set(name, tool)
                  return visible
                },
              }
            },
          }
        : {},
    },
    systemPrompt: {
      section(section) { sections.push(section); return () => {} },
      getSectionOrder() { return 5000 },
    },
    agents: {
      get(sessionId) { return options.agents?.get(sessionId) },
      list() { return options.agentList ?? [] },
    },
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    connection: { requestRejection() { return undefined } },
    workspaceRegistry: { list() { return options.workspaces ?? [] } },
    /**
     * `ctx.inject(deps, callback)` 的桩：只有当被请求的服务存在时才回调。
     * 这正是 Cordis 的语义——服务缺席时该 fiber 挂在 pending，永不执行。
     * 探针靠它覆盖「有/无 sessionProjections」两条路径。
     *
     * 回调可能是 async（注册需 await），把返回的 thenable 收进 `__.injects`，
     * 用例用 `await settleInjects(ctx)` 等它落地。
     * @param deps - 依赖名数组。
     * @param callback - 服务齐备时执行的插件函数。
     * @returns 无。
     */
    inject(deps, callback) {
      for (const dep of deps) {
        if (options[dep] === undefined) return
      }
      const returned = callback(ctx)
      if (returned !== undefined && typeof returned?.then === 'function') injects.push(returned)
    },
    // 宿主有 sessionProjections 时才挂上（模拟真实服务）
    ...options.sessionProjections === undefined ? {} : { sessionProjections: options.sessionProjections },
    // 探针内部用的反射面
    __: { tools, guards, sections, listeners, routes, injects },
  }
  // 让插件里 ctx.tools.schemas(agent) 的 agent 带 cwd：桩 agent 直接挂在对象上
  return ctx
}

/** 预设工具 + 空策略。 */
function boot(options = {}) {
  const ctx = makeCtx(options)
  apply(ctx, { indexBudgetChars: 2000, summaryChars: 40 })
  return ctx
}

/**
 * 跑一遍 assemble 瀑布。
 * @param object - 桩上下文。
 * @param agent - 目标 agent。
 * @param schemas - 进入组装的工具表。
 * @returns 过滤后的工具表。
 */
async function assemble(ctx, agent, schemas) {
  let assembly = { sections: [], contexts: [], tools: schemas, variables: {} }
  const handlers = ctx.__.listeners.filter((item) => item.event === 'system-prompt/assemble')
  for (const listener of handlers) {
    const next = async () => assembly
    assembly = await listener.handler(assembly, { agent, scope: agent }, next)
  }
  return assembly.tools
}

/**
 * 模拟宿主 0.2.2 的 preStep：先跑组装瀑布（策略在这里刷新准入名单），
 * 再看步级准入 `tools.resolve()` 返回的 view。
 *
 * 忠实之处在于**最终声明取自 toolSet.view(agent)**（宿主用
 * `this.definitions(scope, toolSet)` 拼声明），瀑布里改 `assembly.tools`
 * 会被宿主的 `return { ...transformed, tools }` 覆盖——这正是本插件
 * 旧实现失效的根因，这里按同样的语义建模。
 *
 * @param {object} ctx - 桩上下文。
 * @param {object} agent - 目标 agent。
 * @returns {Promise<string[]>} 模型真正会看到的工具名。
 */
async function stepDeclarations(ctx, agent) {
  await assemble(ctx, agent, schemasOf(ctx))
  if (typeof ctx.tools.resolve !== 'function') {
    return (await assemble(ctx, agent, schemasOf(ctx))).map((item) => item.name)
  }
  const toolSet = await ctx.tools.resolve({ agent, signal: { throwIfAborted() {} } })
  const names = [...toolSet.view(agent).keys()]
  toolSet.dispose()
  return names
}

/**
 * 触发一条宿主事件（agent/created、agent/disposed 等）。
 * @param {object} ctx - 桩上下文。
 * @param {string} event - 事件名。
 * @param {object} payload - 事件载荷。
 * @returns {Promise<void>}
 */
async function emit(ctx, event, payload) {
  const handlers = ctx.__.listeners.filter((item) => item.event === event)
  for (const listener of handlers) await listener.handler(payload)
}

/**
 * 造一个支持会话历史/可见面的桩 session（目录注入去重与压缩用例用）。
 * @param {string} cwd - 工作区目录。
 * @returns 桩 session。
 */
function makeCatalogSession(cwd) {
  const events = []
  const nodes = []
  return {
    header: { cwd, seedLength: 0 },
    events,
    surface: { nodes },
    get seq() { return events.length },
    eventAt(seq) { return events[seq] },
    snapshotEvents() { return events },
    ownEvents() { return events },
    appendMessage(message) {
      const seq = events.length
      const event = { type: 'user/message', seq, data: message }
      events.push(event)
      nodes.push(seq)
      return event
    },
    hideNode(seq) {
      const index = nodes.indexOf(seq)
      if (index >= 0) nodes.splice(index, 1)
    },
  }
}

/**
 * 造一个带可追加会话历史的 agent 桩。
 * @param {string} id - agent id。
 * @param {{ cwd?: string, session?: object }} [options] - 可传已有 session。
 * @returns 桩 agent。
 */
function makeCatalogAgent(id, options = {}) {
  const session = options.session ?? makeCatalogSession(options.cwd ?? join(tmp, 'ws-none'))
  return { id, session }
}

/**
 * 跑一遍 `agent/pre-step` waterfall。
 * @param {object} ctx - 桩上下文。
 * @param {object} agent - 目标 agent。
 * @param {object} [base] - 最内层 next 返回的决策，默认进入且无消息。
 * @returns {Promise<object>} 最终决策。
 */
async function runPreStep(ctx, agent, base = { kind: 'enter', messages: [] }) {
  const handlers = ctx.__.listeners.filter((item) => item.event === 'agent/pre-step')
  const dispatch = (index) => {
    if (index >= handlers.length) return Promise.resolve(base)
    const signal = { throwIfAborted() {} }
    return handlers[index].handler(
      { agent, messages: base.messages ?? [], signal, turn: 1, step: 1 },
      () => dispatch(index + 1),
    )
  }
  return dispatch(0)
}

/**
 * 跑一步 pre-step 并按宿主行为把 decision.messages 追加进会话历史（按 id 去重）。
 * @param {object} ctx - 桩上下文。
 * @param {object} agent - 目标 agent。
 * @returns {Promise<object>} 最终决策。
 */
async function stepCatalog(ctx, agent) {
  const decision = await runPreStep(ctx, agent)
  if (decision.kind === 'enter') {
    const seen = new Set(agent.session.events.map((event) => event.data?.id).filter(Boolean))
    for (const message of decision.messages) {
      if (message?.id !== undefined && seen.has(message.id)) continue
      agent.session.appendMessage(message)
    }
  }
  return decision
}

/** 桩注册表当前的模型侧 schema 表。 */
const schemasOf = (ctx) => ctx.tools.schemas(undefined)

// ---------------------------------------------------------------- 1. 默认档过滤
{
  const ctx = boot()
  const agent = { id: 's1', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const kept = (await assemble(ctx, agent, schemasOf(ctx))).map((tool) => tool.name)
  check(kept.includes('read') && kept.includes('bash'), '默认档保留')
  check(kept.includes('tool_discovery'), 'tool_discovery 永远保留')
  check(!kept.includes('web_search'), '可发现档从声明里删掉')
  check(!kept.includes('mcp__mail__send'), '未配置的插件工具也进可发现档')
}

// ---------------------------------------------------------------- 2. 可发现工具目录注入（pre-step）
{
  const ctx = boot()
  check(ctx.__.sections.length === 0, '不再注册 system prompt 段落（不修改 system prompt）')
  const plugin = await import('../index.js')
  check(!plugin.inject.includes('systemPrompt'), 'inject 不再依赖 systemPrompt 服务')
  const agent = makeCatalogAgent('s1')
  const decision = await stepCatalog(ctx, agent)
  const message = decision.messages.find((item) => item.source?.kind === 'tool-discovery')
  check(message !== undefined, 'pre-step 注入一条目录上下文消息')
  check(message?.role === 'user', '目录消息是 user/message')
  check(message?.source?.form === 'catalog', '目录消息 source.form 是 catalog')
  const entries = message?.source?.entries ?? []
  check(entries.some((entry) => entry.name === 'web_search' && entry.description.includes('检索公开网页')), '目录条目带工具名与一句话摘要')
  check(entries.some((entry) => entry.name === 'mcp__mail__send'), '目录包含插件工具')
  check(!entries.some((entry) => ['read', 'bash', 'tool_discovery'].includes(entry.name)), '默认/入口工具不进目录')
  const text = String(message?.content?.[0]?.text ?? '')
  check(text.includes('<available_tools>') && text.includes('- web_search — 检索公开网页'), '模型正文列出工具名与摘要')
  check(!text.includes('<available-tools-index>') && !text.includes('system prompt'), '正文不再引用 system prompt 段落')
  check(String(message?.id ?? '').startsWith('probe-host-'), '消息由宿主 createUserMessage 构造')
}

// ---------------------------------------------------------------- 3. tool_discovery 检索与激活
{
  const ctx = boot()
  const agent = { id: 's2', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const tool = ctx.__.tools.get('tool_discovery')
  check(tool !== undefined, '注册了 tool_discovery')

  const found = await tool.execute({ query: 'mail' }, { agent })
  check(found.text.includes('mcp__mail__send'), '按名字片段命中')

  const intent = await tool.execute({ query: '发信' }, { agent })
  check(intent.text.includes('mcp__mail__send'), '按说明命中中文意图')

  const activated = await tool.execute({ name: 'web_search', activate: true }, { agent })
  check(activated.text.startsWith('Successfully activated tools: web_search'), '激活回执')

  const kept = (await assemble(ctx, agent, schemasOf(ctx))).map((item) => item.name)
  check(kept.includes('web_search'), '激活后进声明')

  const other = { id: 's3', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const otherKept = (await assemble(ctx, other, schemasOf(ctx))).map((item) => item.name)
  check(!otherKept.includes('web_search'), '激活只作用于本会话')

  const missing = await tool.execute({ name: 'nope' }, { agent })
  check(missing.text.startsWith('Not found:'), '未命中给 Not found')
}

// ---------------------------------------------------------------- 4. 屏蔽闸
{
  const ws = join(tmp, 'ws-block')
  mkdirSync(join(ws, '.dsh'), { recursive: true })
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ default: [], blocked: ['danger_tool', 'bash'] }))
  const ctx = boot()
  const agent = { id: 's4', session: { header: { cwd: ws } } }
  const kept = (await assemble(ctx, agent, schemasOf(ctx))).map((item) => item.name)
  check(!kept.includes('bash'), '工作区屏蔽把默认档工具也摘掉')

  const guard = ctx.__.guards[0]
  check(guard({ name: 'bash', agent }) !== undefined, 'guard 拒绝被屏蔽工具')
  check(guard({ name: 'read', agent }) === undefined, 'guard 放行默认工具')

  const catAgent = makeCatalogAgent('s4b', { cwd: ws })
  const catDecision = await stepCatalog(ctx, catAgent)
  const catMessage = catDecision.messages.find((item) => item.source?.kind === 'tool-discovery')
  const catEntries = catMessage?.source?.entries ?? []
  check(!catEntries.some((entry) => entry.name === 'danger_tool'), '屏蔽工具不进目录')
  check(!catEntries.some((entry) => entry.name === 'bash'), '被屏蔽的默认档工具不进目录')
}

// ---------------------------------------------------------------- 5. 工作区覆盖默认档
{
  const ws = join(tmp, 'ws-default')
  mkdirSync(join(ws, '.dsh'), { recursive: true })
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ default: ['web_search'] }))
  const ctx = boot({ workspaces: [{ id: 'w1', path: ws, title: 'ws-default' }] })
  const agent = { id: 's5', session: { header: { cwd: ws } } }
  const kept = (await assemble(ctx, agent, schemasOf(ctx))).map((item) => item.name)
  check(kept.includes('web_search'), '工作区把工具提为默认档')
}

// ---------------------------------------------------------------- 6. 全局文件覆盖插件配置
{
  const home = join(tmp, 'home')
  mkdirSync(join(home, 'tool-discovery'), { recursive: true })
  writeFileSync(join(home, 'tool-discovery', 'global.json'), JSON.stringify({
    defaultTools: ['bash', 'tool_discovery'],
    blockedTools: ['read'],
    indexBudgetChars: 300,
    summaryChars: 30,
  }))
  const ctx = boot()
  const agent = { id: 's6', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const kept = (await assemble(ctx, agent, schemasOf(ctx))).map((item) => item.name)
  check(kept.includes('bash'), '全局文件里的默认档生效')
  check(!kept.includes('read'), '全局文件里的屏蔽生效')
  check(kept.includes('tool_discovery'), 'tool_discovery 不受屏蔽影响（保留名）')
  check(ctx.__.guards[0]({ name: 'read', agent }) !== undefined, '全局屏蔽也过 guard')
}

// ---------------------------------------------------------------- 7. 目录预算截断
{
  // 先清掉上一段写进去的全局文件，否则预算会被它覆盖
  rmSync(join(tmp, 'home', 'tool-discovery', 'global.json'), { force: true })
  const ctx = makeCtx()
  apply(ctx, { indexBudgetChars: 200, summaryChars: 40, defaultTools: ['read'] })
  const agent = makeCatalogAgent('s7')
  const decision = await stepCatalog(ctx, agent)
  const message = decision.messages.find((item) => item.source?.kind === 'tool-discovery')
  const text = String(message?.content?.[0]?.text ?? '')
  check(text.includes('还有') && text.includes('未列出'), '预算不够时给省略提示')
  check((message?.source?.entries?.length ?? 0) < 4, '预算截断时 entries 只记录实际列出的条目')

  const tight = makeCtx()
  apply(tight, { indexBudgetChars: 90, summaryChars: 40, defaultTools: ['read'] })
  const tightAgent = makeCatalogAgent('s7-tight')
  const tightDecision = await stepCatalog(tight, tightAgent)
  const tightMsg = tightDecision.messages.find((item) => item.source?.kind === 'tool-discovery')
  const tightText = String(tightMsg?.content?.[0]?.text ?? '')
  check(tightText.includes('列不下'), '预算极小时退成数量提示而不是静默丢弃')
  check(Array.isArray(tightMsg?.source?.entries) && tightMsg.source.entries.length === 0, '预算列不下时没有虚构条目')
}

// ---------------------------------------------------------------- 8. 面板路由
{
  const ws = join(tmp, 'ws-route')
  mkdirSync(ws, { recursive: true })
  const ctx = boot({ workspaces: [{ id: 'w2', path: ws, title: 'ws-route' }] })
  const dataRoute = ctx.__.routes.get('/tool-discovery/data')
  const policyRoute = ctx.__.routes.get('/tool-discovery/policy')
  check(dataRoute !== undefined && policyRoute !== undefined, '注册了数据与写入路由')

  const data = await callRoute(dataRoute, 'GET', `/tool-discovery/data?workspacePath=${encodeURIComponent(ws)}`)
  check(data.body.ok === true, '数据路由可用')
  check(data.body.tools.some((tool) => tool.name === 'web_search'), '数据路由给出工具表')
  check(data.body.workspaces.length === 1, '数据路由带工作区列表')

  // 注入消耗：可发现工具目录作为插件上下文消息进入模型历史（GUI 条目与正文同源）。
  check(data.body.injection?.available === true, '数据面带注入消耗（有可发现工具）')
  check(typeof data.body.injection.catalog?.chars === 'number' && data.body.injection.catalog.chars > 0, '给出目录消息的字符数')
  check(data.body.injection.catalog.approxTokens > 0, '给出目录消息的 token 粗估')
  check(data.body.injection.catalog.tools === data.body.injection.tools, '无预算截断时目录列出全部可发现工具')
  check(
    data.body.injection.totalApproxTokens === data.body.injection.catalog.approxTokens,
    '合计 = 目录上下文消息的粗估',
  )
  check(
    data.body.injection.section === undefined && data.body.injection.guiList === undefined && data.body.injection.message === undefined,
    '不再返回旧的分段/仅 GUI 字段',
  )

  const saved = await callRoute(policyRoute, 'POST', '/tool-discovery/policy', {
    scope: 'workspace',
    workspacePath: ws,
    value: { default: ['web_search'], blocked: ['danger_tool'] },
  })
  check(saved.body.ok === true, '写入工作区策略')
  check(existsSync(join(ws, '.dsh', 'tool-policy.json')), '工作区策略文件落盘')
  const disk = JSON.parse(readFileSync(join(ws, '.dsh', 'tool-policy.json'), 'utf8'))
  check(disk.default.includes('web_search') && disk.blocked.includes('danger_tool'), '落盘内容正确')

  // 预算极紧时：目录被截断（truncated），entries 与正文只记录列出的条目。
  const wsTight = join(tmp, 'ws-route-tight')
  mkdirSync(join(wsTight, '.dsh'), { recursive: true })
  writeFileSync(join(wsTight, '.dsh', 'tool-policy.json'), JSON.stringify({
    default: [], blocked: [], indexBudgetChars: 200,
  }))
  const tight = await callRoute(dataRoute, 'GET', `/tool-discovery/data?workspacePath=${encodeURIComponent(wsTight)}`)
  check(tight.body.injection.truncated === true, '预算紧时消耗提示标记「已截断」')
  check(tight.body.injection.catalog.tools < tight.body.injection.tools, '目录只列了部分工具（被预算截断）')
  check(tight.body.injection.budgetChars === 200, '消耗提示带出生效的 indexBudgetChars')

  const badScope = await callRoute(policyRoute, 'POST', '/tool-discovery/policy', { scope: 'nope' })
  check(badScope.status === 400, '非法 scope 被拒')
}

// ---------------------------------------------------------------- 9. 无 agent 的全局视图
{
  const ctx = boot()
  const route = ctx.__.routes.get('/tool-discovery/data')
  const data = await callRoute(route, 'GET', '/tool-discovery/data')
  check(data.body.ok === true && data.body.workspacePath === null, '无会话时返回全局视图')
}

// ---------------------------------------------------------------- 10. 来源自动感知
{
  // 内核工具：fiber.name = 'tool-fs'（第一方工具插件约定）
  const ctx1 = makeCtx({ tools: [], toolCallerCtx: { fiber: { name: 'tool-fs' } } })
  apply(ctx1, {})
  ctx1.tools.register({ name: 'my_read', description: '读文件。', parameters: { type: 'object', properties: {} } })
  const d1 = await callRoute(ctx1.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const s1 = d1.body.tools.find((t) => t.name === 'my_read')?.source
  check(s1?.id === 'core' && s1?.label === '内核', 'tool-* 插件注册的工具归内核')

  // 自研插件：fiber.name = 'dsh-sidebar-terminal'；约定表优先于拦截结果
  const ctx2 = makeCtx({ tools: [], toolCallerCtx: { fiber: { name: 'dsh-sidebar-terminal' } } })
  apply(ctx2, {})
  ctx2.tools.register({ name: 'sidebar_terminal_create', description: '开终端。', parameters: { type: 'object', properties: {} } })
  const d2 = await callRoute(ctx2.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const s2 = d2.body.tools.find((t) => t.name === 'sidebar_terminal_create')?.source
  check(s2?.id === 'sidebar-terminal' && s2?.label === 'sidebar-terminal', '约定表优先于拦截结果（分组稳定）')

  // MCP：纯靠命名规则，即使拦截到 mcp-client 也按服务器分
  const ctx3 = makeCtx({ tools: [], toolCallerCtx: { fiber: { name: 'mcp-client' } } })
  apply(ctx3, {})
  ctx3.tools.register({ name: 'mcp__github__create_issue', description: '建 issue。', parameters: { type: 'object', properties: {} } })
  const d3 = await callRoute(ctx3.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const s3 = d3.body.tools.find((t) => t.name === 'mcp__github__create_issue')?.source
  check(s3?.id === 'mcp:github' && s3?.label === 'MCP · github', 'MCP 工具按服务器分组（优先于插件名）')

  // 兜底：register 拦截未捕获的非内核工具（预置进 Map，没走 register）
  const ctx4 = makeCtx({ tools: [{ name: 'orphan_tool', description: '来历不明。' }] })
  apply(ctx4, {})
  const d4 = await callRoute(ctx4.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const s4 = d4.body.tools.find((t) => t.name === 'orphan_tool')?.source
  check(s4?.id === 'other' && s4?.label === '其他', '未捕获的非内核工具兜底归其他')

  // 用户报告：`tool_discovery` 是本插件自己的工具，却被归进「内核」。
  // 根因是约定表里没有它的名字，只能落到最后一层 `CORE_TOOLS` 兜底，而那一层
  // 语义是「宿主内核工具」——本插件的入口工具混进去完全是分类错误。
  // 现在约定表单列一行供应商 `tool-discovery`（优先于兜底），三条路径统一收敛。
  //
  // 这条断言同时钉住两件事：把约定表那行删掉 → 它掉进「其他」（断言炸）；
  // 把它塞回 `CORE_TOOLS` 而删掉约定表那行 → 它回到「内核」（同样炸）。
  const ctxTd = makeCtx({ tools: [{ name: 'tool_discovery', description: '按需发现工具。' }] })
  apply(ctxTd, {})
  const dTd = await callRoute(ctxTd.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const sTd = dTd.body.tools.find((t) => t.name === 'tool_discovery')?.source
  check(sTd?.id === 'tool-discovery', 'tool_discovery 归本插件自己的供应商 tool-discovery')
  check(sTd?.label === '工具发现', '供应商展示名是「工具发现」，不是「内核」')
  check(sTd?.id !== 'core', '本插件的工具不再混进「内核」组')

  // 兜底：内核工具集合（即使没走 register 也认得）
  const ctx5 = makeCtx({ tools: [{ name: 'bash', description: '执行命令。' }] })
  apply(ctx5, {})
  const d5 = await callRoute(ctx5.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const s5 = d5.body.tools.find((t) => t.name === 'bash')?.source
  check(s5?.id === 'core' && s5?.label === '内核', '内核工具集合兜底')

  // 用户报告的真实病例：gitea 插件先于本插件加载，register 拦截没捕到，
  // 靠命名约定表兜住（预置进 Map、没走 register，模拟「先注册后挂钩」）
  const ctx6 = makeCtx({ tools: [
    { name: 'gitea_issue_comment_create', description: '评论。' },
    { name: 'gitea_issue_list', description: '列 issue。' },
    { name: 'sidebar_terminal_read', description: '读终端。' },
    { name: 'schedule_create', description: '建提醒。' },
    { name: 'job_list', description: '列后台作业。' },
    { name: 'create_goal', description: '建目标。' },
  ] })
  apply(ctx6, {})
  const d6 = await callRoute(ctx6.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const src6 = (n) => d6.body.tools.find((t) => t.name === n)?.source
  const g6 = src6('gitea_issue_comment_create')
  check(g6?.id === 'gitea-task-issues' && g6?.label === 'gitea-task-issues', '先注册的 gitea_* 靠约定表归供应商 gitea-task-issues（bundle id 同形），不再落「其他」')
  check(src6('gitea_issue_list')?.id === 'gitea-task-issues', 'gitea_ 前缀族整体归同一供应商')
  check(src6('sidebar_terminal_read')?.id === 'sidebar-terminal', 'sidebar_terminal_* 归 sidebar-terminal')
  check(src6('schedule_create')?.id === 'schedule' && src6('schedule_create')?.label === 'schedule', 'schedule_* 归 schedule')
  check(src6('job_list')?.id === 'core', 'job_* 归内核')
  check(src6('create_goal')?.id === 'goal', '目标工具归 goal')

  // 用户病例：@wuzhican/dsh-qbittorrent 的 qb_* 全家没进约定表，整组落「其他」。
  // 该插件在 bundle 末尾挂载，实际由本表兜住（这里同样预置进 Map，不走 register）。
  const ctxQb = makeCtx({ tools: [
    { name: 'qb_status', description: '健康快照。' },
    { name: 'qb_list_torrents', description: '列种子。' },
    { name: 'qb_set_category', description: '改分类。' },
    { name: 'qb_delete_torrent', description: '删种子。' },
  ] })
  apply(ctxQb, {})
  const dQb = await callRoute(ctxQb.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const srcQb = (n) => dQb.body.tools.find((t) => t.name === n)?.source
  check(srcQb('qb_status')?.id === 'qbittorrent' && srcQb('qb_status')?.label === 'qbittorrent', 'qb_* 归供应商 qbittorrent（不再是「其他」）')
  check(srcQb('qb_set_category')?.id === 'qbittorrent', 'qb_set_category 与同插件工具同组（用户病例：改分类没划入正确供应商）')
  check(
    ['qb_status', 'qb_list_torrents', 'qb_set_category', 'qb_delete_torrent'].every((n) => srcQb(n)?.id === srcQb('qb_status')?.id),
    'qb_ 前缀族整体归同一供应商',
  )
  check(srcQb('qb_status')?.id !== 'other', 'qb_* 不再落「其他」')

  // register 拦截拿到的是根上下文（fiber 缺失 → 记成 'root'）时，约定表必须仍然
  // 先赢，否则 qb_* 会被错划进「内核」——这是 qbittorrent 在 bundle 末尾挂载、
  // 与本插件加载竞速时的真实分支。
  const ctxQb2 = makeCtx({ tools: [] })
  apply(ctxQb2, {})
  ctxQb2.tools.register({ name: 'qb_set_category', description: '改分类。', parameters: { type: 'object', properties: {} } })
  const dQb2 = await callRoute(ctxQb2.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const sQb2 = dQb2.body.tools.find((t) => t.name === 'qb_set_category')?.source
  check(sQb2?.id === 'qbittorrent', '拦截只捕到根上下文时，qb_* 仍按约定表归 qbittorrent（不被错划「内核」）')

  // 用户病例：@dongasai/dsh-sg-mem-client 的 memory_* / ask / skill_* 注册得比本插件早，
  // register 拦截没捕到，整组落「其他」。约定表补一行供应商 `sg-mem-client` 兜住。
  const ctxMem = makeCtx({ tools: [
    { name: 'memory_edit', description: '改记忆。' },
    { name: 'memory_write', description: '写记忆。' },
    { name: 'memory_soul', description: '人物画像。' },
    { name: 'ask', description: '服务端决策。' },
    { name: 'skill_list', description: '列已发布技能。' },
  ] })
  apply(ctxMem, {})
  const dMem = await callRoute(ctxMem.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const srcMem = (n) => dMem.body.tools.find((t) => t.name === n)?.source
  check(srcMem('memory_edit')?.id === 'sg-mem-client' && srcMem('memory_edit')?.label === '简单记忆', 'memory_* 归 sg-mem-client（不再是「其他」）')
  check(['memory_write', 'memory_soul'].every((n) => srcMem(n)?.id === 'sg-mem-client'), 'memory_ 前缀族整体归同一供应商')
  check(srcMem('ask')?.id === 'sg-mem-client', 'sg-mem 的 ask 归 sg-mem-client')
  check(srcMem('skill_list')?.id === 'sg-mem-client', 'sg-mem 的 skill_* 归 sg-mem-client')

  // 供应商防回归（用户病例）：free_search_test / advanced_search 同属 dsh-free-search
  // bundle（id: web-search-free），按 id 分组必须同组；web_search/web_fetch 属 web
  // bundle，不得混入。
  const ctx9 = makeCtx({ tools: [
    { name: 'free_search_test', description: '测引擎。' },
    { name: 'advanced_search', description: '高级检索。' },
    { name: 'web_search', description: '检索。' },
    { name: 'web_fetch', description: '抓网页。' },
  ] })
  apply(ctx9, {})
  const d9 = await callRoute(ctx9.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const src9 = (n) => d9.body.tools.find((t) => t.name === n)?.source
  check(src9('free_search_test')?.id === 'web-search-free', 'free_search_test 归供应商 web-search-free')
  check(src9('advanced_search')?.id === 'web-search-free', 'advanced_search 归供应商 web-search-free')
  check(src9('free_search_test')?.id === src9('advanced_search')?.id, '同一供应商的搜索工具必须同组（防拆散）')
  check(src9('web_search')?.id === 'web', 'web_search 归官方 web 供应商')
  check(src9('web_fetch')?.id === 'web', 'web_fetch 归官方 web 供应商')
  check(src9('web_search')?.id !== src9('free_search_test')?.id, '不同供应商不混组（防合并）')

  // 拦截结果仍然覆盖约定表没收录的新插件工具
  const ctx7 = makeCtx({ tools: [], toolCallerCtx: { fiber: { name: '@dongasai/dsh-future-plugin' } } })
  apply(ctx7, {})
  ctx7.tools.register({ name: 'future_widget_paint', description: '画组件。', parameters: { type: 'object', properties: {} } })
  const d7 = await callRoute(ctx7.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const s7 = d7.body.tools.find((t) => t.name === 'future_widget_paint')?.source
  check(s7?.id === 'future-plugin' && s7?.label === 'future-plugin', '未收录的新插件仍按拦截 fiber 名归供应商（含去 @scope/，id 与约定表同形）')

  // 前缀族：teams
  const ctx8 = makeCtx({ tools: [{ name: 'team_task_assign', description: '派任务。' }] })
  apply(ctx8, {})
  const d8 = await callRoute(ctx8.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const s8 = d8.body.tools.find((t) => t.name === 'team_task_assign')?.source
  check(s8?.id === 'teams' && s8?.label === 'teams', 'team_task_ 前缀归 teams')
}

// ---------------------------------------------------------------- 11. 步级准入闸（宿主 0.2.2）
{
  // 0.2.2 的宿主在瀑布之后用自己的 tools 覆盖装配结果，所以只有
  // `tools.resolve` 这一层能真正让工具不出现在声明里。
  const ctx = boot({ stepAdmission: true })
  const agent = { id: 's10', session: { header: { cwd: join(tmp, 'ws-none') } } }

  const declared = await stepDeclarations(ctx, agent)
  check(declared.includes('read'), '准入闸放行默认档工具')
  check(declared.includes('bash'), '准入闸放行默认档工具（bash）')
  check(declared.includes('tool_discovery'), '准入闸保留 tool_discovery')
  check(!declared.includes('web_search'), '准入闸挡住可发现档工具（0.2.2 上旧瀑布过滤无效，这里才是真过滤）')
  check(!declared.includes('mcp__mail__send'), '准入闸挡住插件工具')
  check(declared.length === 3, '准入闸只放默认档 + 保留名')

  // 注册表 / 面板视角必须完整：收的是「步级准入」，不是注册表。
  const registry = ctx.tools.schemas(undefined).map((item) => item.name)
  check(registry.includes('web_search') && registry.includes('mcp__mail__send'), '注册表不被收窄（面板仍看得到全部工具）')
  check(registry.length === ctx.__.tools.size, '注册表条数与注册总数一致')

  // 激活：同一轮就刷新准入名单，下一步进声明。
  const tool = ctx.__.tools.get('tool_discovery')
  const activated = await tool.execute({ name: 'web_search', activate: true }, { agent })
  check(activated.text.startsWith('Successfully activated tools: web_search'), '激活回执')
  const afterActivate = await stepDeclarations(ctx, agent)
  check(afterActivate.includes('web_search'), '激活后下一步进声明（无需等下一轮组装）')

  // 另一个会话不受影响。
  const other = { id: 's11', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const otherDeclared = await stepDeclarations(ctx, other)
  check(!otherDeclared.includes('web_search'), '激活只作用于本会话')
}

// ---------------------------------------------------------------- 12. 准入闸 × 屏蔽 / 子代理 / 降级
{
  // 工作区屏蔽：即使工具在默认档，也不能出现在声明里。
  const ws = join(tmp, 'ws-step-block')
  mkdirSync(join(ws, '.dsh'), { recursive: true })
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ default: [], blocked: ['bash'] }))
  const ctx = boot({ stepAdmission: true })
  const agent = { id: 's12', session: { header: { cwd: ws } } }
  const declared = await stepDeclarations(ctx, agent)
  check(!declared.includes('bash'), '被屏蔽的默认档工具也不进声明')
  check(declared.includes('read'), '未被屏蔽的默认档工具正常放行')

  // 子代理 / teammate：`agent/created` 就装闸，第一步 resolve 之前已收窄。
  const child = { id: 'child-1', session: { header: { cwd: join(tmp, 'ws-none') } } }
  check(ctx.__.listeners.some((item) => item.event === 'agent/created'), '注册了 agent/created 监听')
  await emit(ctx, 'agent/created', { agent: child })
  const childToolSet = await ctx.tools.resolve({ agent: child, signal: { throwIfAborted() {} } })
  const childNames = [...childToolSet.view(child).keys()]
  childToolSet.dispose()
  check(childNames.includes('read') && !childNames.includes('web_search'), '新 agent 在第一步组装前就被收窄（子代理同样生效）')

  // 销毁后不再收窄（失败开放：宁可多给工具也不能卡住执行）。
  await emit(ctx, 'agent/disposed', { agent: child })
  const afterDispose = await ctx.tools.resolve({ agent: child, signal: { throwIfAborted() {} } })
  check([...afterDispose.view(child).keys()].length > 3, 'dispose 后不再收窄（失败开放）')
  afterDispose.dispose()

  // 面板读接口报告闸门状态。
  const data = await callRoute(ctx.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  check(data.body.admission?.installed === true, '面板报告准入闸已安装')

  // 宿主真实顺序是 resolve 先于 assemble：全新会话、一次组装都还没跑过时，
  // 第一次准入也必须已经收窄（靠闸门里的惰性解析现算）。
  const fresh = boot({ stepAdmission: true })
  const freshAgent = { id: 'fresh-1', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const freshSet = await fresh.tools.resolve({ agent: freshAgent, signal: { throwIfAborted() {} } })
  const freshNames = [...freshSet.view(freshAgent).keys()]
  freshSet.dispose()
  check(freshNames.includes('read') && !freshNames.includes('web_search'), '全新会话的第一次 resolve 就收窄（无需先跑组装）')

  // 老宿主（无 tools.resolve）：退回瀑布过滤，功能不变但路径不同。
  const old = boot()
  const oldDeclared = await stepDeclarations(old, { id: 's13', session: { header: { cwd: join(tmp, 'ws-none') } } })
  check(!oldDeclared.includes('web_search'), '老宿主（无 resolve）仍靠瀑布过滤生效')
  const oldData = await callRoute(old.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  check(oldData.body.admission?.installed === false, '老宿主上面板报告闸门缺席（降级态可见）')
}

// ---------------------------------------------------------------- 13. 激活持久化（session projection）
{
  /**
   * 造一个最小 session projection 服务桩：行为贴近真 registry 的
   * `register / stateOf`，但把「fold 后状态」挂在一个真实 Session 桩上。
   *
   * 桩 Session 只需要 `snapshotEvents()`（registry 冷读会调它），
   * 再暴露一个 `append(event)` 让我们模拟「日志里多了一条事件」。
   * @returns 服务桩与其反射面。
   */
  function makeProjectionService() {
    const registrations = new Map()
    const sessions = new WeakMap()
    return {
      /** 注册一个 unit；返回值形状与真 registry 一致（带 stateOf 的 handle）。 */
      register(definition) {
        registrations.set(definition.key, definition)
        return Promise.resolve({
          stateOf(session) {
            return stateFor(definition, session)
          },
        })
      },
      /** 反射面：测试用。 */
      __: { registrations, sessions },
    }

    /**
     * 按真 registry 的语义算一个 unit 在某会话上的状态：
     * 从 init 起把 `snapshotEvents()` 全部 fold 一遍。
     * @param definition - 注册进来的 definition。
     * @param session - 桩会话。
     * @returns fold 出来的状态。
     */
    function stateFor(definition, session) {
      let state = definition.init(session.header, 0)
      for (const event of session.snapshotEvents()) state = definition.apply(state, event)
      return state
    }
  }

  /**
   * 造一个桩 Session：`snapshotEvents()` 返回已 append 的事件。
   * @param {string} cwd - 工作区目录。
   * @returns 桩 session。
   */
  function makeSession(cwd) {
    const events = []
    return {
      header: { cwd },
      snapshotEvents() { return events },
      /** 模拟一条已提交事件落进日志。 */
      append(event) { events.push(event) },
    }
  }

  const projection = makeProjectionService()
  const ctx = boot({ sessionProjections: projection, stepAdmission: true })
  await settleInjects(ctx)
  check(ctx.__.injects.length > 0, 'sessionProjections 在场时 inject 回调被执行')
  check(projection.__.registrations.has('tool-discovery:activation'), '注册了激活 projection unit')

  const session = makeSession(join(tmp, 'ws-none'))
  const agent = { id: 's14', session }

  // ① 激活时工具输出带全量名单（供 presentationMeta 投影）。
  const tool = ctx.__.tools.get('tool_discovery')
  const first = await tool.execute({ name: 'web_search', activate: true }, { agent })
  check(Array.isArray(first.activated) && first.activated.includes('web_search'), '激活返回全量名单')
  check(first.activated.length === 1, '首次激活的全量名单只含这一个工具')

  // ② presentationMeta 投影出 meta；查询类调用投影**空名单**而不是 undefined。
  const meta = tool.output.presentationMeta({}, first)
  check(meta?.tag === 'tool-discovery:activation', 'presentationMeta 打上激活标签')
  check(Array.isArray(meta?.tools) && meta.tools.includes('web_search'), 'presentationMeta 带上全量名单')
  const queried = await tool.execute({ query: 'mail' }, { agent })
  const queriedMeta = tool.output.presentationMeta({}, queried)
  // 宿主管线对投影结果做 lossless 快照，undefined 不在合法 JSON 里，会被判成
  // `non-lossless JSON` 并把整次调用变成无效输出（线上 2026-11-14 踩过）。
  check(queriedMeta !== undefined, '查询类调用也返回投影对象（不得返回 undefined）')
  check(Array.isArray(queriedMeta?.tools) && queriedMeta.tools.length === 0, '查询类调用的投影是空名单')
  check(JSON.parse(JSON.stringify(queriedMeta)).tag === 'tool-discovery:activation', '查询类投影是可 JSON 往返的纯数据')

  // ③ 把这条结果按宿主的方式落进日志，fold 应恢复激活。
  session.append({
    type: 'tool/result',
    data: {
      turn: 1,
      step: 1,
      message: { toolCallId: 'c1', content: [], isError: false },
      meta,
    },
  })
  const restored = projection.__.registrations.get('tool-discovery:activation')
  const folded = restored.apply(
    restored.init(session.header, 0),
    session.snapshotEvents()[0],
  )
  check(folded.tools.includes('web_search'), 'fold 从 tool/result.meta 恢复激活名单')

  // ④ 无关事件必须返回同一引用（registry 靠 Object.is 零下游工作）。
  const same = restored.apply(folded, { type: 'turn/start', data: { turn: 2 } })
  check(same === folded, '无关事件返回同一状态引用')

  // ⑤ 新会话（模拟重启后的进程）：内存里没有激活，但日志能 fold 回来。
  const revived = boot({ sessionProjections: projection, stepAdmission: true })
  await settleInjects(revived)
  const revivedAgent = { id: 's14', session }
  const revivedDeclared = await stepDeclarations(revived, revivedAgent)
  check(revivedDeclared.includes('web_search'), '重启/恢复后激活自日志还原，工具仍在声明里')

  // ⑥ 没有 sessionProjections 的老宿主：退化成纯内存，功能不变。
  const legacy = boot({ stepAdmission: true })
  check(legacy.__.injects.length === 0, '服务缺席时 inject 回调不被执行（挂起语义）')
  const legacyAgent = { id: 's15', session: makeSession(join(tmp, 'ws-none')) }
  const legacyTool = legacy.__.tools.get('tool_discovery')
  await legacyTool.execute({ name: 'web_search', activate: true }, { agent: legacyAgent })
  const legacyDeclared = await stepDeclarations(legacy, legacyAgent)
  check(legacyDeclared.includes('web_search'), '无 projection 时仍靠进程内集合生效')
}

// ---------------------------------------------------------------- 14. 档位来源角标（origin）
{
  // 一个工具归「继承全局」、一个归「本工作区」、一个归「固定」、一个没有任何层写过（none）。
  const home = join(tmp, 'home')
  mkdirSync(join(home, 'tool-discovery'), { recursive: true })
  writeFileSync(join(home, 'tool-discovery', 'global.json'), JSON.stringify({
    defaultTools: ['read', 'bash'],
    blockedTools: ['web_search'],
  }))
  const ws = join(tmp, 'ws-origin')
  mkdirSync(join(ws, '.dsh'), { recursive: true })
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({
    default: ['mcp__mail__send'],   // 本工作区单独提为默认
    blocked: ['danger_tool'],       // 本工作区单独屏蔽
  }))
  const ctx = boot({ workspaces: [{ id: 'w-origin', path: ws, title: 'ws-origin' }] })
  const agent = { id: 's-origin', session: { header: { cwd: ws } } }
  const data = await callRoute(
    ctx.__.routes.get('/tool-discovery/data'),
    'GET',
    `/tool-discovery/data?sessionId=s-origin&workspacePath=${encodeURIComponent(ws)}`,
  )
  // 该用例走的是 policyForAgentOrPath（agent 未注册）——照样要带 origin。
  const row = (name) => data.body.tools.find((item) => item.name === name)
  check(row('read')?.origin === 'global', '全局默认档的工具报「继承全局」')
  check(row('bash')?.origin === 'global', '全局默认的另一个工具同样报「继承全局」')
  check(row('web_search')?.origin === 'global', '全局屏蔽的工具报「继承全局」')
  check(row('mcp__mail__send')?.origin === 'workspace', '本工作区提为默认的工具报「本工作区」')
  check(row('danger_tool')?.origin === 'workspace', '本工作区屏蔽的工具报「本工作区」')
  // 入口工具没被任何一层显式写过时，档位靠「不允许可发现」的兜底抬成默认可用，
  // 来源如实报「没有任何层写过」= none，而不是编一个「固定」出来。
  check(row('tool_discovery')?.origin === 'none', '入口工具兜底成默认可用，来源仍如实报 none')
  check(row('tool_discovery')?.bucket === 'default', '入口工具兜底档位是默认可用（不会掉进可发现）')
  check(row('nope_tool') === undefined || row('nope_tool').origin === 'none', '未被任何层显式写过的工具归「none」兜底')

  // origin 必须与 bucket 自洽：origin=workspace 的那条，档位要真的由工作区决定。
  check(row('mcp__mail__send')?.bucket === 'default', '工作区 origin 的工具档位与来源一致')
  check(row('danger_tool')?.bucket === 'blocked', '工作区 origin 的屏蔽工具档位与来源一致')
  check(row('read')?.bucket === 'default', '全局 origin 的工具档位与来源一致')

  // 会话级激活：origin 报 session。注意 web_search 已被上面那份 global.json 屏蔽，
  // 先清掉它，否则激活也不会让它回到声明里（屏蔽优先于激活）。
  rmSync(join(home, 'tool-discovery', 'global.json'), { force: true })
  const liveAgent = { id: 's-origin-live', session: { header: { cwd: join(tmp, 'ws-none') } } }
  // 面板要按 sessionId 解析出这个 agent 才能看到「会话」来源（全局视图没有激活这回事）。
  const liveCtx = boot({ stepAdmission: true, agents: new Map([[liveAgent.id, liveAgent]]) })
  const liveTool = liveCtx.__.tools.get('tool_discovery')
  await liveTool.execute({ name: 'web_search', activate: true }, { agent: liveAgent })
  const liveDeclared = await stepDeclarations(liveCtx, liveAgent)
  check(liveDeclared.includes('web_search'), '会话激活让工具进声明（origin=session 的前置条件）')
  const liveData = await callRoute(
    liveCtx.__.routes.get('/tool-discovery/data'),
    'GET',
    `/tool-discovery/data?sessionId=${liveAgent.id}`,
  )
  const liveRow = liveData.body.tools.find((item) => item.name === 'web_search')
  check(liveRow?.origin === 'session', '会话激活的工具在全局视图里报「会话」来源')

  rmSync(join(home, 'tool-discovery', 'global.json'), { force: true })
}

// ---------------------------------------------------------- 15. 入口工具：可屏蔽，但永不落到「可发现」
{
  // 语义（2026-12-04 用户拍板）：`tool_discovery` 允许被设为「屏蔽」，但**不允许**
  // 被设成「可发现」——它一旦不进声明，模型就没有任何入口去激活别的工具。
  // 所以：屏蔽照常生效（声明、索引、guard 三处都要消失）；可发现档被兜底成默认可用。
  //
  // ① 全局文件把 tool_discovery 写进 blocked：它必须真的从声明里消失。
  const home = join(tmp, 'home')
  mkdirSync(join(home, 'tool-discovery'), { recursive: true })
  writeFileSync(join(home, 'tool-discovery', 'global.json'), JSON.stringify({
    defaultTools: ['read'],
    blockedTools: ['tool_discovery', 'bash'],
  }))
  const ctx = boot({ stepAdmission: true })
  const agent = { id: 's16', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const declared = await stepDeclarations(ctx, agent)
  check(!declared.includes('tool_discovery'), '全局 blocked 写 tool_discovery 后它真的从声明里消失（屏蔽是真的）')
  check(!declared.includes('bash'), '同一个文件里被屏蔽的普通工具照常被挡')

  // 面板数据面：bucket 必须是 blocked，且屏蔽名单里留着它（面板显示 = 生效结果）。
  const data = await callRoute(ctx.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const row = data.body.tools.find((item) => item.name === 'tool_discovery')
  check(row?.bucket === 'blocked', '面板把被屏蔽的 tool_discovery 报成屏蔽档')
  check(data.body.global.blockedTools.includes('tool_discovery'), '归一化后 blockedTools 里保留 tool_discovery（不再被摘掉）')
  check(!data.body.global.defaultTools.includes('tool_discovery'), '归一化后 defaultTools 里不再有 tool_discovery（屏蔽优先）')
  check(data.body.counts.blocked === data.body.tools.filter((t) => t.bucket === 'blocked').length, '档位计数自洽')

  // ② 执行闸也拦它（屏蔽语义要求三处一致：声明 / 索引 / guard）。
  check(ctx.__.guards[0]({ name: 'tool_discovery', agent }) !== undefined, 'guard 同样拦被屏蔽的 tool_discovery')
  check(ctx.__.guards[0]({ name: 'bash', agent }) !== undefined, 'guard 仍拦真被屏蔽的普通工具')

  // ③ 工作区层同理。
  const ws = join(tmp, 'ws-pin')
  mkdirSync(join(ws, '.dsh'), { recursive: true })
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({
    default: [], blocked: ['tool_discovery', 'danger_tool'],
  }))
  const pinWs = boot({ stepAdmission: true })
  const wsAgent = { id: 's17', session: { header: { cwd: ws } } }
  const wsDeclared = await stepDeclarations(pinWs, wsAgent)
  check(!wsDeclared.includes('tool_discovery'), '工作区 blocked 写 tool_discovery 同样让它从声明里消失')
  check(!wsDeclared.includes('danger_tool'), '工作区真屏蔽的工具照常被挡')
  const wsData = await callRoute(
    pinWs.__.routes.get('/tool-discovery/data'),
    'GET',
    `/tool-discovery/data?workspacePath=${encodeURIComponent(ws)}`,
  )
  const wsRow = wsData.body.tools.find((item) => item.name === 'tool_discovery')
  check(wsRow?.origin === 'workspace', '被工作区屏蔽的 tool_discovery 来源报「本工作区」')

  // ④ 入口被屏蔽时不再注入可发现目录（什么都不发）；入口工具本身永远不会成为目录条目。
  const blockedAgent = makeCatalogAgent('s-tool-blocked', { cwd: ws })
  const blockedDecision = await stepCatalog(pinWs, blockedAgent)
  check(blockedDecision.messages.length === 0, '入口工具被屏蔽时不注入目录（什么都不发）')

  // ⑤ 插件配置侧（cordis.patch.yml 的 config）写进 blocked 同样生效。
  const cfgCtx = makeCtx()
  apply(cfgCtx, { defaultTools: ['read'], blockedTools: ['tool_discovery'], indexBudgetChars: 2000, summaryChars: 40 })
  const cfgAgent = { id: 's18', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const cfgDeclared = await stepDeclarations(cfgCtx, cfgAgent)
  check(!cfgDeclared.includes('tool_discovery'), '插件配置的 blockedTools 也能屏蔽它')

  // ⑥ 面板路由写接口：POST 一份「屏蔽 tool_discovery」的策略，落盘必须如实保留。
  const route = ctx.__.routes.get('/tool-discovery/policy')
  await callRoute(route, 'POST', '/tool-discovery/policy', {
    scope: 'workspace',
    workspacePath: ws,
    value: { default: [], blocked: ['tool_discovery'] },
  })
  const disk = JSON.parse(readFileSync(join(ws, '.dsh', 'tool-policy.json'), 'utf8'))
  check(disk.blocked.includes('tool_discovery'), '面板写入的屏蔽名单落盘时保留 tool_discovery')
  check(!disk.default.includes('tool_discovery'), '落盘的默认名单里不会同时出现 tool_discovery（屏蔽优先）')

  // ⑦ 三条入口都不会把它写进「可发现」：缺省、全局层、工作区层都兜底成默认可用。
  rmSync(join(home, 'tool-discovery', 'global.json'), { force: true })
  const bare = boot({ stepAdmission: true })
  const bareAgent = { id: 's19-bare', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const bareData = await callRoute(bare.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  const bareRow = bareData.body.tools.find((item) => item.name === 'tool_discovery')
  check(bareRow?.bucket === 'default', '没有任何策略写过它时，档位兜底成默认可用（不会掉进可发现）')
  const entryAgent = makeCatalogAgent('s19-entry')
  const entryDecision = await stepCatalog(bare, entryAgent)
  const entryCatalog = entryDecision.messages.find((item) => item.source?.kind === 'tool-discovery')
  check((entryCatalog?.source?.entries ?? []).every((entry) => entry.name !== 'tool_discovery'), '入口工具永不出现在可发现目录的条目里')
}

rmSync(join(tmp, 'home', 'tool-discovery', 'global.json'), { force: true })

// ---------------------------------------------------------------- 16. 名单新鲜度（默认可用的真含义）
{
  // 2026-11-17 线上事故：会话 23:28:26 建好、`agent/created` 也跑了，工作区
  // 策略 23:28:49 才落盘，第一步 23:29:40 的 `request/header` 只带 12 个全局
  // 默认工具，工作区里写着 default 的 7 个 gitea 工具全部缺席，到第二步才补上。
  // 根因：准入名单只在 `agent/created` / `assemble` 时算，`resolve` 只看旧名单。
  // 下面三条断言分别钉住「策略晚到」「注册晚到」「通知」三条路径。
  const ws = join(tmp, 'ws-late')
  mkdirSync(join(ws, '.dsh'), { recursive: true })
  const agentList = []
  const ctx = boot({ stepAdmission: true, agentList })
  const agent = { id: 's19', session: { header: { cwd: ws } } }
  await emit(ctx, 'agent/created', { agent })
  agentList.push(agent)
  check(ctx.__.listeners.some((item) => item.event === 'tools/change'), '注册了 tools/change 监听（注册晚到要能刷新名单）')

  // ① 策略晚落盘：`agent/created` 时这里还是空目录，名单算出来只有全局默认档。
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ default: ['web_search', 'danger_tool'], blocked: [] }))
  const late = await ctx.tools.resolve({ agent, signal: { throwIfAborted() {} } })
  const lateNames = [...late.view(agent).keys()]
  late.dispose()
  check(lateNames.includes('web_search'), '策略晚落盘后，下一次 resolve 就按新策略收窄（不吃 agent/created 的旧名单）')
  check(lateNames.includes('danger_tool'), '同一份晚到的策略里提出的工具一并生效')
  check(!lateNames.includes('mcp__mail__send'), '新策略没提到的工具仍留在可发现档')

  // ② 注册晚到：先 resolve（toolSet 已成型），再注册新工具并把策略补上，
  //    走 `tools/change` 通知；不重新 resolve，直接读同一个 toolSet 的 view。
  const before = await ctx.tools.resolve({ agent, signal: { throwIfAborted() {} } })
  const beforeNames = [...before.view(agent).keys()]
  check(!beforeNames.includes('later_tool'), '注册之前 view 里没有这个工具')
  ctx.__.tools.set('later_tool', { name: 'later_tool', description: '晚注册的工具。' })
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ default: ['web_search', 'danger_tool', 'later_tool'], blocked: [] }))
  await emit(ctx, 'tools/change', {})
  const afterNames = [...before.view(agent).keys()]
  before.dispose()
  check(afterNames.includes('later_tool'), 'resolve 之后才注册的工具在同一个 step 的 view 里就可见（声明取 view 的时机晚于注册）')
  check(afterNames.includes('web_search'), '新工具进来时其余默认档工具不丢')

  // ③ `tools/change` 要照顾所有活着的 agent（宿主的 list() 是唯一入口）。
  const secondAgent = { id: 's20', session: { header: { cwd: ws } } }
  await emit(ctx, 'agent/created', { agent: secondAgent })
  agentList.push(secondAgent)
  ctx.__.tools.set('newest_tool', { name: 'newest_tool', description: '再晚一点的工具。' })
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ default: ['newest_tool'], blocked: [] }))
  await emit(ctx, 'tools/change', {})
  const first = await ctx.tools.resolve({ agent, signal: { throwIfAborted() {} } })
  const second = await ctx.tools.resolve({ agent: secondAgent, signal: { throwIfAborted() {} } })
  const firstNames = [...first.view(agent).keys()]
  const secondNames = [...second.view(secondAgent).keys()]
  check(firstNames.includes('newest_tool') && secondNames.includes('newest_tool'), 'tools/change 把名单刷新到每个活着的 agent')
  check(!firstNames.includes('web_search') && !secondNames.includes('web_search'), '刷新后按最新策略走，不保留上一版默认档')

  // ④ 失败开放：list() 抛异常时不能把注册动作带崩，后续 resolve 仍照常。
  ctx.agents.list = () => { throw new Error('boom') }
  await emit(ctx, 'tools/change', {})
  ctx.agents.list = () => agentList
  const survived = await ctx.tools.resolve({ agent, signal: { throwIfAborted() {} } })
  const survivedNames = [...survived.view(agent).keys()]
  survived.dispose()
  check(survivedNames.includes('newest_tool'), 'list() 异常时 tools/change 失败开放，准入照常工作')

  // ⑤ dispose 过的 agent 不因 tools/change 被重新收窄（失败开放语义不变）。
  await emit(ctx, 'agent/disposed', { agent: secondAgent })
  ctx.__.tools.set('after_dispose_tool', { name: 'after_dispose_tool', description: '无关工具。' })
  await emit(ctx, 'tools/change', {})
  const retired = await ctx.tools.resolve({ agent: secondAgent, signal: { throwIfAborted() {} } })
  const retiredNames = [...retired.view(secondAgent).keys()]
  retired.dispose()
  check(retiredNames.length > 3, 'dispose 后 tools/change 不会把它重新收窄')

  first.dispose()
  second.dispose()
  rmSync(join(ws, '.dsh', 'tool-policy.json'), { force: true })
}

// ---------------------------------------------------------------- 17. 面板工具全集的作用域
{
  // 线上现场（2026-11-18 用户报告）：BevyRtsDemo 的工作区面板里冒出 emlog 的 MCP 工具。
  // 根因是数据面一律把「所有活 agent 的可见表」并进工具全集，而项目 MCP 是**会话作用域**
  // 挂载的——在 A 项目会话里挂上来的工具，落到了 B 工作区的面板里。
  // 修完后的契约：
  //   ① 带 sessionId / workspacePath = 工作区视图，只并**同一工作区**的活 agent；
  //   ② 不带任何参数 = 全局视图，仍并全部活 agent（agent preset 的文件工具要能编辑到）。
  const wsBevy = join(tmp, 'ws-scope-a')
  const wsEmlog = join(tmp, 'ws-scope-b')
  mkdirSync(wsBevy, { recursive: true })
  mkdirSync(wsEmlog, { recursive: true })

  /** 只在 emlog 会话作用域挂载的 MCP 工具。 */
  const emlogTool = { name: 'mcp__emlog__create_article', description: '在 emlog 发布文章。' }
  const agentBevy = {
    id: 's-scope-bevy',
    session: { header: { cwd: wsBevy } },
    scopedTools: [{ name: 'bevy_scope_tool', description: 'Bevy 会话自己的工具。' }],
  }
  const agentEmlog = { id: 's-scope-emlog', session: { header: { cwd: wsEmlog } }, scopedTools: [emlogTool] }
  const ctx = boot({
    workspaces: [
      { id: 'w-bevy', path: wsBevy, title: 'ws-scope-a' },
      { id: 'w-emlog', path: wsEmlog, title: 'ws-scope-b' },
    ],
    agents: new Map([[agentBevy.id, agentBevy], [agentEmlog.id, agentEmlog]]),
    agentList: [agentBevy, agentEmlog],
  })
  const route = ctx.__.routes.get('/tool-discovery/data')
  const namesOf = (body) => body.tools.map((tool) => tool.name)

  // ① 工作区视图（按会议会话）不得带出别的工作区的会话作用域工具。
  const bevyData = await callRoute(route, 'GET', `/tool-discovery/data?sessionId=${agentBevy.id}`)
  check(bevyData.body.workspacePath === wsBevy, '工作区视图解析到会话自己的工作区')
  check(!namesOf(bevyData.body).includes('mcp__emlog__create_article'), '别的会话挂的项目 MCP 不泄漏进本工作区面板')
  check(namesOf(bevyData.body).includes('bevy_scope_tool'), '本工作区会话自己挂的工具仍在表里')
  check(bevyData.body.counts.total === namesOf(bevyData.body).length, '裁剪后档位计数仍自洽')

  // ② 用 workspacePath 显式点名同一个工作区，结论必须一致。
  const bevyByPath = await callRoute(route, 'GET', `/tool-discovery/data?workspacePath=${encodeURIComponent(wsBevy)}`)
  check(!namesOf(bevyByPath.body).includes('mcp__emlog__create_article'), '显式 workspacePath 同样不泄漏别的工作区的工具')
  check(namesOf(bevyByPath.body).includes('bevy_scope_tool'), '显式 workspacePath 仍并本工作区的活 agent')

  // ③ emlog 自己的面板照常看得见自己的工具（裁剪只按工作区，不按「谁先注册」）。
  const emlogData = await callRoute(route, 'GET', `/tool-discovery/data?sessionId=${agentEmlog.id}`)
  check(namesOf(emlogData.body).includes('mcp__emlog__create_article'), '本工作区的项目 MCP 工具在自己的面板里可见')
  check(!namesOf(emlogData.body).includes('bevy_scope_tool'), '反向也不泄漏（emlog 面板看不到 Bevy 会话工具')

  // ④ 全局面板（不带参数）仍并全部活 agent：agent preset 的文件工具不能因此编辑不到。
  const globalData = await callRoute(route, 'GET', '/tool-discovery/data')
  check(namesOf(globalData.body).includes('mcp__emlog__create_article'), '全局面板仍是所有活 agent 的并集')
  check(namesOf(globalData.body).includes('bevy_scope_tool'), '全局面板并集里也有本工作区会话工具')
  check(globalData.body.workspacePath === null, '全局面板不带 workspacePath')

  // ⑤ 会话没进 `agents.list()`（登记表滞后）时，显式 sessionId 也要算上它自己。
  const loner = {
    id: 's-scope-loner',
    session: { header: { cwd: wsBevy } },
    scopedTools: [{ name: 'loner_tool', description: '只在本次会话里。' }],
  }
  const ctxLoner = boot({
    workspaces: [{ id: 'w-loner', path: wsBevy, title: 'ws-scope-a' }],
    agents: new Map([[loner.id, loner]]),
    agentList: [],
  })
  const lonerData = await callRoute(ctxLoner.__.routes.get('/tool-discovery/data'), 'GET', `/tool-discovery/data?sessionId=${loner.id}`)
  check(namesOf(lonerData.body).includes('loner_tool'), '不在 list() 里的会话按 sessionId 也并进来')
}

// ---------------------------------------------------------------- 18. 关闭自动发现（总开关）
{
  // 需求（2026-12-05，2026-12-07 改语义）：项目级开关「关闭自动发现」。
  //
  // **语义是「本插件整体退出」，等价于没装这个插件**，而不是「换一套规则继续裁」：
  //   - 所有已注册工具原样直通，完整 schema 进声明；
  //   - 用户此前写进屏蔽名单的名字同样直通（插件退出了就无权再收窄）——2026-12-07
  //     用户明确拍板「相当于插件被卸载」，所以连显式屏蔽都不再生效；
  //   - 唯一消失的是本插件自己的入口 `tool_discovery`（它还留着，插件就没退出）；
  //   - 索引段落整段不生成（不再对上下文内容做发现处理）。
  // 表里 → 声明里 → guard 三处都要一致，任何一处漏了都算「假关闭」。
  const ws = join(tmp, 'ws-auto-off')
  mkdirSync(join(ws, '.dsh'), { recursive: true })
  // 先按开着的状态写一份「入口工具在默认档、web_search 在默认档」的策略，
  // 模拟关掉之前用户就是这么用的（磁盘上还写着 tool_discovery 是默认可用）。
  // 屏蔽名单里特意放一个：关闭后它必须**直通**——插件退出了就无权继续收窄，
  // 这是 2026-12-07 拍板的「卸载等效」语义，不是「换成屏蔽」。
  writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({
    default: ['web_search'], blocked: ['danger_tool'], autoDiscover: false,
  }))
  const ctx = boot({ stepAdmission: true })
  const agent = { id: 's-auto-off', session: { header: { cwd: ws } } }
  const declared = await stepDeclarations(ctx, agent)
  check(!declared.includes('tool_discovery'), '关闭自动发现后 tool_discovery 真的从声明里消失')
  check(declared.includes('mcp__mail__send'), '关闭后原本可发现的工具直接直通进声明（插件不再处理它）')
  check(declared.includes('danger_tool'), '关闭后连被屏蔽名单写过的工具也直通（真·卸载等效）')
  check(declared.includes('web_search'), '默认可用档的工具不受开关影响（不用发现也直接给）')
  check(declared.includes('read') && declared.includes('bash'), '全局默认档照常可见')

  // 关闭后不再注入可发现工具目录；即使历史里已有旧目录也什么都不发（2026-12-15 用户拍板）。
  const offAgent = makeCatalogAgent('s-auto-off-cat', { cwd: ws })
  const offDecision = await stepCatalog(ctx, offAgent)
  check(offDecision.messages.length === 0, '关闭后不再注入可发现工具目录（什么都不发）')
  const seeded = makeCatalogAgent('s-auto-off-seeded', { cwd: ws })
  seeded.session.appendMessage({
    id: 'seed-old-catalog',
    role: 'user',
    content: [{ type: 'text', text: '旧目录' }],
    source: {
      kind: 'tool-discovery',
      form: 'catalog',
      entries: [{ name: 'web_search', description: '检索公开网页' }],
      digest: 'old-digest',
    },
  })
  const originalSchemas = ctx.tools.schemas
  let enumerated = 0
  ctx.tools.schemas = (...args) => {
    enumerated += 1
    return originalSchemas.apply(ctx.tools, args)
  }
  const seededDecision = await stepCatalog(ctx, seeded)
  ctx.tools.schemas = originalSchemas
  check(seededDecision.messages.length === 0, '关闭态历史里有旧目录也什么都不发（不发撤回）')
  check(enumerated === 0, '关闭态 pre-step 不枚举工具表（连 schemas 都不调）')

  // guard：只拒绝本插件自己的入口工具；其余一律放行（插件退出后不再拦任何东西）。
  check(ctx.__.guards[0]({ name: 'tool_discovery', agent }) !== undefined, '关闭后 guard 拒绝 tool_discovery')
  check(ctx.__.guards[0]({ name: 'mcp__mail__send', agent }) === undefined, '关闭后 guard 放行原本可发现的工具')
  check(ctx.__.guards[0]({ name: 'danger_tool', agent }) === undefined, '关闭后 guard 连原屏蔽名单里的工具也放行')
  check(ctx.__.guards[0]({ name: 'read', agent }) === undefined, '关闭后 guard 仍放行默认可用档')

  // 面板数据面：开关状态与来源要如实给出；原本可发现的行报「自动发现已关闭」来源。
  const data = await callRoute(
    ctx.__.routes.get('/tool-discovery/data'),
    'GET',
    `/tool-discovery/data?workspacePath=${encodeURIComponent(ws)}`,
  )
  check(data.body.autoDiscover?.enabled === false, '数据面带生效的开关状态')
  check(data.body.autoDiscover?.origin === 'workspace', '开关来源报「本工作区」')
  check(data.body.workspace?.autoDiscover === false, '工作区层原值随数据面返回')
  const row = (name) => data.body.tools.find((item) => item.name === name)
  check(row('tool_discovery')?.bucket === 'blocked', '面板把关闭后的 tool_discovery 报成屏蔽')
  check(row('tool_discovery')?.origin === 'auto-discover', '来源角标说明是插件退出摘掉的（不是屏蔽名单）')
  check(row('mcp__mail__send')?.bucket === 'default', '原本可发现的工具在关闭后报「默认可用」（直通）')
  check(row('mcp__mail__send')?.origin === 'none', '直通的行不报任何来源（插件没参与）')
  check(row('read')?.bucket === 'default', '默认可用档仍是默认可用')
  check(row('read')?.origin === 'none', '关闭态下连默认档也不再报「继承全局」（插件已不参与）')
  check(data.body.counts.discoverable === 0, '关闭态数据面里没有「可发现」这一档（0 个）')

  // 工作区没写过 autoDiscover 时跟随全局：全局关 → 工作区视图也关。
  rmSync(join(ws, '.dsh', 'tool-policy.json'), { force: true })
  const home = join(tmp, 'home')
  mkdirSync(join(home, 'tool-discovery'), { recursive: true })
  writeFileSync(join(home, 'tool-discovery', 'global.json'), JSON.stringify({
    defaultTools: ['read'],
    blockedTools: [],
    autoDiscover: false,
  }))
  const followCtx = boot({ stepAdmission: true })
  const followAgent = { id: 's-auto-follow', session: { header: { cwd: join(tmp, 'ws-none') } } }
  const followDeclared = await stepDeclarations(followCtx, followAgent)
  check(!followDeclared.includes('tool_discovery'), '全局关闭自动发现时，没写的工作区同样关掉')
  const followData = await callRoute(followCtx.__.routes.get('/tool-discovery/data'), 'GET', '/tool-discovery/data')
  check(followData.body.autoDiscover?.origin === 'global', '跟随全局时来源报「全局」')
  check(followData.body.injection?.available === false, '关闭自动发现时消耗提示报「无注入」')
  check(followData.body.injection.catalog?.tools === 0, '关闭时目录条目数为 0')

  // 工作区可以显式打开，覆盖全局关闭：全局是底、工作区优先。
  const wsOpen = join(tmp, 'ws-auto-open')
  mkdirSync(join(wsOpen, '.dsh'), { recursive: true })
  writeFileSync(join(wsOpen, '.dsh', 'tool-policy.json'), JSON.stringify({ default: [], blocked: [], autoDiscover: true }))
  const openCtx = boot({ stepAdmission: true })
  const openAgent = makeCatalogAgent('s-auto-open', { cwd: wsOpen })
  const openDeclared = await stepDeclarations(openCtx, openAgent)
  check(openDeclared.includes('tool_discovery'), '工作区显式开启可以覆盖全局关闭（tool_discovery 回到声明里）')
  const openDecision = await stepCatalog(openCtx, openAgent)
  const openCatalog = openDecision.messages.find((item) => item.source?.kind === 'tool-discovery')
  check(openCatalog !== undefined && openCatalog.source.form === 'catalog', '覆盖开启后目录照常通过 pre-step 注入')

  // 插件配置侧（cordis.patch.yml 的 config）也能关：没写过的工作区跟着配置走。
  rmSync(join(home, 'tool-discovery', 'global.json'), { force: true })
  const cfgCtx = makeCtx()
  apply(cfgCtx, { autoDiscover: false, indexBudgetChars: 2000, summaryChars: 40 })
  const cfgAgent = makeCatalogAgent('s-auto-cfg')
  const cfgDeclared = await stepDeclarations(cfgCtx, cfgAgent)
  check(!cfgDeclared.includes('tool_discovery'), '插件配置 autoDiscover:false 同样生效')
  const cfgDecision = await stepCatalog(cfgCtx, cfgAgent)
  check(cfgDecision.messages.length === 0, '插件配置关闭时目录注入为空（什么都不发）')

  // 写入路由：带 autoDiscover 落盘；**不带**时沿用磁盘上原来的值（改名单不能静默重置开关）。
  const route = ctx.__.routes.get('/tool-discovery/policy')
  const wsSwitch = join(tmp, 'ws-auto-route')
  mkdirSync(wsSwitch, { recursive: true })
  await callRoute(route, 'POST', '/tool-discovery/policy', {
    scope: 'workspace',
    workspacePath: wsSwitch,
    value: { default: ['web_search'], blocked: [], autoDiscover: false },
  })
  const disk = JSON.parse(readFileSync(join(wsSwitch, '.dsh', 'tool-policy.json'), 'utf8'))
  check(disk.autoDiscover === false, '面板写入的开关落盘（工作区）')
  check(disk.default.includes('web_search'), '同一份写入的名单也落盘')
  await callRoute(route, 'POST', '/tool-discovery/policy', {
    scope: 'workspace',
    workspacePath: wsSwitch,
    value: { default: ['web_search'], blocked: ['danger_tool'] },
  })
  const again = JSON.parse(readFileSync(join(wsSwitch, '.dsh', 'tool-policy.json'), 'utf8'))
  check(again.autoDiscover === false, '只改名单时不传 autoDiscover → 沿用磁盘上的关闭态（不被静默重置）')
  check(again.blocked.includes('danger_tool'), '同一份写入的屏蔽名单照常落盘')

  // 全局层同样：不带 autoDiscover 时沿用原值，不退回配置默认（true）。
  rmSync(join(home, 'tool-discovery', 'global.json'), { force: true })
  await callRoute(route, 'POST', '/tool-discovery/policy', {
    scope: 'global',
    value: { defaultTools: ['read'], blockedTools: [], autoDiscover: false },
  })
  const globalDisk = JSON.parse(readFileSync(join(home, 'tool-discovery', 'global.json'), 'utf8'))
  check(globalDisk.autoDiscover === false, '面板写入的开关落盘（全局）')
  await callRoute(route, 'POST', '/tool-discovery/policy', {
    scope: 'global',
    value: { defaultTools: ['read', 'bash'], blockedTools: [] },
  })
  const globalAgain = JSON.parse(readFileSync(join(home, 'tool-discovery', 'global.json'), 'utf8'))
  check(globalAgain.autoDiscover === false, '全局只改名单时也沿用磁盘上的关闭态')
  check(!globalAgain.defaultTools.includes('tool_discovery'), '全局落盘不会把屏蔽后的入口工具又写回默认名单')

  rmSync(join(home, 'tool-discovery', 'global.json'), { force: true })
  for (const dir of [ws, wsOpen, wsSwitch]) rmSync(join(dir, '.dsh'), { recursive: true, force: true })
}

// ---------------------------------------------------------------- 19. 可发现工具目录注入（pre-step）
//
// 不修改 system prompt：可发现工具目录以 form:'catalog' 的 user/message 在
// agent/pre-step 注入（放在 system prompt 之后），清单正文与 source.entries 同源，
// 按 digest 与会话历史比较，变化时才重投。
{
  const catalogOf = (decision) => decision.messages.find(
    (item) => item.source?.kind === 'tool-discovery' && item.source?.form === 'catalog',
  )

  // ① 首步注入 + 结构 + 内容
  {
    const ctx = boot()
    const agent = makeCatalogAgent('s-cat-basic')
    const decision = await stepCatalog(ctx, agent)
    const message = catalogOf(decision)
    check(message !== undefined, '首步 pre-step 注入目录消息')
    check(message.role === 'user', '目录消息是 user/message')
    check(message.source.kind === 'tool-discovery', 'source.kind 是 tool-discovery')
    check(message.source.form === 'catalog', 'source.form 是 catalog')
    check(typeof message.source.digest === 'string' && message.source.digest.length > 0, 'source 带 digest 用于去重')
    check(message.source.update === undefined, '首版目录不带 update')
    const entries = message.source.entries
    check(entries.some((entry) => entry.name === 'web_search' && entry.description.includes('检索公开网页')), 'entries 带工具名与摘要')
    check(entries.some((entry) => entry.name === 'mcp__mail__send'), 'entries 含插件工具')
    check(!entries.some((entry) => ['read', 'bash', 'tool_discovery'].includes(entry.name)), '默认/入口工具不进目录')
    const text = String(message.content[0].text)
    check(text.includes('<system-reminder>') && text.includes('<available_tools>'), '正文用 system-reminder/available_tools 包裹')
    check(entries.every((entry) => text.includes(`- ${entry.name} — ${entry.description}`)), '正文与 entries 逐条同源')
    check(text.includes('tool_discovery') && text.includes('activate:true'), '正文指引用 tool_discovery 检索并激活')
    check(!text.includes('<available-tools-index>') && !text.includes('system prompt'), '正文不再引用 system prompt 段落')
    check(String(message.id).startsWith('probe-host-'), '消息由宿主 createUserMessage 构造')
    check(
      agent.session.events.some((event) => event.type === 'user/message' && event.data.id === message.id),
      '目录消息进入会话历史（user/message）',
    )
  }

  // ② 无变化不重投
  {
    const ctx = boot()
    const agent = makeCatalogAgent('s-cat-stable')
    await stepCatalog(ctx, agent)
    const before = agent.session.events.length
    const decision = await stepCatalog(ctx, agent)
    check(catalogOf(decision) === undefined, '内容未变时下一步不重复注入')
    check(agent.session.events.length === before, '会话历史没有多出重复目录')
  }

  // ③ 工具晚注册 → update
  {
    const ctx = boot()
    const agent = makeCatalogAgent('s-cat-late')
    await stepCatalog(ctx, agent)
    ctx.__.tools.set('later_tool', { name: 'later_tool', description: '后注册的工具。' })
    const decision = await stepCatalog(ctx, agent)
    const message = catalogOf(decision)
    check(message?.source?.update === true, '工具晚注册后下一步注入 update 版目录')
    check(message.source.entries.some((entry) => entry.name === 'later_tool'), '新目录包含晚注册的工具')
    const text = String(message.content[0].text)
    check(text.includes('取代') && text.includes('later_tool — 后注册的工具。'), '更新正文声明取代旧清单并列出新工具')
    const next = await stepCatalog(ctx, agent)
    check(catalogOf(next) === undefined, '更新后再次稳定，不重复注入')
  }

  // ④ 策略改档（工作区）→ update
  {
    const ws = join(tmp, 'ws-cat-change')
    mkdirSync(join(ws, '.dsh'), { recursive: true })
    writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ default: [], blocked: [] }))
    const ctx = boot()
    const agent = makeCatalogAgent('s-cat-change', { cwd: ws })
    const first = await stepCatalog(ctx, agent)
    check(catalogOf(first).source.entries.some((entry) => entry.name === 'web_search'), '首次目录含 web_search')
    writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ default: ['web_search'], blocked: [] }))
    const second = await stepCatalog(ctx, agent)
    const message = catalogOf(second)
    check(message?.source?.update === true, '工作区把 web_search 提为默认后目录更新')
    check(!message.source.entries.some((entry) => entry.name === 'web_search'), '更新后的目录不再包含已变默认的 web_search')
  }

  // ⑤ 列表清空 → 发空目录作废旧清单
  {
    const ws = join(tmp, 'ws-cat-empty')
    mkdirSync(join(ws, '.dsh'), { recursive: true })
    const ctx = boot()
    const agent = makeCatalogAgent('s-cat-empty', { cwd: ws })
    await stepCatalog(ctx, agent)
    writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({
      default: ['read', 'bash', 'web_search', 'mcp__mail__send', 'danger_tool'], blocked: [],
    }))
    const decision = await stepCatalog(ctx, agent)
    const message = catalogOf(decision)
    check(message !== undefined && message.source.update === true, '可发现列表清空时发布空目录（update）')
    check(Array.isArray(message.source.entries) && message.source.entries.length === 0, '撤回消息 entries 为空')
    check(String(message.content[0].text).includes('没有可供按需激活的工具'), '撤回正文说明没有可发现工具、之前清单作废')
  }

  // ⑥ 关闭自动发现 / 入口被屏蔽：什么都不发（即使历史里有目录）且不枚举工具表
  {
    const offCtx = makeCtx()
    apply(offCtx, { autoDiscover: false, indexBudgetChars: 2000, summaryChars: 40 })
    const offAgent = makeCatalogAgent('s-cat-off')
    const original = offCtx.tools.schemas
    let enumerated = 0
    offCtx.tools.schemas = (...args) => { enumerated += 1; return original.apply(offCtx.tools, args) }
    const offDecision = await stepCatalog(offCtx, offAgent)
    offCtx.tools.schemas = original
    check(offDecision.messages.length === 0, '关闭自动发现：pre-step 不注入目录')
    check(enumerated === 0, '关闭自动发现：不枚举工具表（连 schemas 都不调）')

    const seededCtx = makeCtx()
    apply(seededCtx, { autoDiscover: false, indexBudgetChars: 2000, summaryChars: 40 })
    const seeded = makeCatalogAgent('s-cat-off-seeded')
    seeded.session.appendMessage({
      id: 'seed-old',
      role: 'user',
      content: [{ type: 'text', text: '旧目录' }],
      source: {
        kind: 'tool-discovery',
        form: 'catalog',
        entries: [{ name: 'web_search', description: '检索公开网页' }],
        digest: 'old-digest',
      },
    })
    const seededDecision = await stepCatalog(seededCtx, seeded)
    check(seededDecision.messages.length === 0, '关闭态历史里有旧目录也什么都不发（不发撤回）')

    const wsBlock = join(tmp, 'ws-cat-blocked')
    mkdirSync(join(wsBlock, '.dsh'), { recursive: true })
    writeFileSync(join(wsBlock, '.dsh', 'tool-policy.json'), JSON.stringify({ default: [], blocked: ['tool_discovery'] }))
    const blockCtx = boot()
    const blockAgent = makeCatalogAgent('s-cat-blocked', { cwd: wsBlock })
    const blockDecision = await stepCatalog(blockCtx, blockAgent)
    check(catalogOf(blockDecision) === undefined, '入口工具被屏蔽：不注入目录')
  }

  // ⑦ 恢复会话（历史同 digest 不重投）/ 压缩移出 visible surface 后重投 / 旧消息格式忽略并补发
  {
    const ws = join(tmp, 'ws-cat-resume')
    mkdirSync(join(ws, '.dsh'), { recursive: true })
    const ctx1 = boot()
    const agent1 = makeCatalogAgent('s-cat-resume-1', { cwd: ws })
    const first = catalogOf(await stepCatalog(ctx1, agent1))
    const resumedCtx = boot()
    const resumed = makeCatalogAgent('s-cat-resume-2', { cwd: ws })
    resumed.session.appendMessage(first)
    const resumedDecision = await stepCatalog(resumedCtx, resumed)
    check(catalogOf(resumedDecision) === undefined, '恢复会话历史里已有同 digest 目录 → 不重投')

    resumed.session.hideNode(0)
    const afterCompact = await stepCatalog(resumedCtx, resumed)
    const compacted = catalogOf(afterCompact)
    check(compacted !== undefined && compacted.source.entries.length === first.source.entries.length, '旧目录被压缩移出可见面后重投目录')

    const legacyCtx = boot()
    const legacy = makeCatalogAgent('s-cat-legacy', { cwd: ws })
    legacy.session.appendMessage({
      id: 'legacy-v2',
      role: 'user',
      content: [{ type: 'text', text: '本会话已开启按需发现：…' }],
      source: {
        kind: 'plugin:tool-discovery',
        plugin: 'tool-discovery',
        injectionVersion: 2,
        discoverable: 'web_search、mcp__mail__send',
      },
    })
    const legacyDecision = await stepCatalog(legacyCtx, legacy)
    const legacyMessage = catalogOf(legacyDecision)
    check(legacyMessage !== undefined && legacyMessage.source.form === 'catalog', '旧版标记被忽略，补发 catalog 新格式')
  }

  // ⑧ 预算截断：正文列出数与 entries 一致
  {
    const ctx = makeCtx()
    apply(ctx, { indexBudgetChars: 200, summaryChars: 40 })
    const agent = makeCatalogAgent('s-cat-tight')
    const message = catalogOf(await stepCatalog(ctx, agent))
    const text = String(message?.content?.[0]?.text ?? '')
    check(text.includes('还有') && text.includes('未列出'), '预算不够时尾行说明省略了多少个')
    check(message?.source?.entries?.length < 3, '预算截断时 entries 只记录实际列出的条目')
    const lineCount = text.split('\n').filter((line) => line.startsWith('- ')).length
    check(lineCount === message?.source?.entries?.length, '正文列出的行数与 entries 一致')
    const tight = makeCtx()
    apply(tight, { indexBudgetChars: 90, summaryChars: 40 })
    const tightMessage = catalogOf(await stepCatalog(tight, makeCatalogAgent('s-cat-tight2')))
    check(String(tightMessage?.content?.[0]?.text ?? '').includes('列不下'), '预算极小时只报数量')
  }

  // ⑨ 不同 agent 的目录注入相互独立
  {
    const ctx = boot()
    const a = makeCatalogAgent('s-cat-a')
    const b = makeCatalogAgent('s-cat-b')
    await stepCatalog(ctx, a)
    const bDecision = await stepCatalog(ctx, b)
    check(catalogOf(bDecision) !== undefined, '每个 agent 按自己的会话历史独立注入')
    const aAgain = await stepCatalog(ctx, a)
    check(catalogOf(aAgain) === undefined, '另一个 agent 的注入不影响本 agent 的去重')
  }

  // ⑩ 失败开放：schemas 抛错 → 原样返回 decision；reject 决策透传
  {
    const ctx = boot()
    const agent = makeCatalogAgent('s-cat-fail')
    const original = ctx.tools.schemas
    ctx.tools.schemas = () => { throw new Error('schemas boom') }
    const decision = await runPreStep(ctx, agent)
    check(decision.kind === 'enter' && decision.messages.length === 0, 'schemas 抛错时失败开放（不注入、不抛）')
    ctx.tools.schemas = original
    const reject = { kind: 'reject' }
    const rejected = await runPreStep(ctx, agent, reject)
    check(rejected === reject, '下一层返回 reject 时原样透传，不追加消息')
  }

  // ⑪ 宿主依赖树彻底解析不到 → 不投、不崩、warn 一次（只能在新进程里测）
  {
    const fallbackScript = join(tmp, 'catalog-resolve-fail.mjs')
    writeFileSync(fallbackScript, [
      `import { apply } from ${JSON.stringify(pathToFileURL(join(here, '..', 'index.js')).href)}`,
      'const tools = new Map([',
      "  ['read', { name: 'read', description: '读取文件。' }],",
      "  ['web_search', { name: 'web_search', description: '检索公开网页。' }],",
      '])',
      'const warns = []',
      'const listeners = []',
      'const ctx = {',
      "  effect(fn) { const disposer = fn(); return typeof disposer === 'function' ? disposer : () => {} },",
      '  on(event, handler) { listeners.push({ event, handler }) },',
      '  tools: {',
      '    register() { return () => {} },',
      '    guard() { return () => {} },',
      '    schemas() { return [...tools.values()] },',
      '  },',
      '  agents: { get() {}, list() { return [] } },',
      '  webServer: { register() { return () => {} } },',
      '  connection: { requestRejection() {} },',
      '  workspaceRegistry: { list() { return [] } },',
      '  logger: { warn(message) { warns.push(String(message)) } },',
      '  inject() {},',
      '}',
      'apply(ctx, { indexBudgetChars: 2000, summaryChars: 40 })',
      'const agent = {',
      "  id: 's-cat-no-llm',",
      '  session: {',
      "    header: { cwd: process.env.PROBE_CWD, seedLength: 0 },",
      '    events: [],',
      '    ownEvents() { return this.events },',
      '  },',
      '}',
      "for (const listener of listeners.filter((item) => item.event === 'agent/pre-step')) {",
      '  const decision = await listener.handler(',
      "    { agent, messages: [], signal: { throwIfAborted() {} }, turn: 1, step: 1, modelSelection: {} },",
      "    () => Promise.resolve({ kind: 'enter', messages: [] }),",
      '  )',
      "  if (decision.messages.length !== 0) { console.error('unexpected-inject'); process.exit(1) }",
      '}',
      "if (warns.length !== 1) { console.error('warns=' + warns.length); process.exit(1) }",
      "console.log('OK')",
    ].join('\n'))
    const fallbackRun = spawnSync(process.execPath, [fallbackScript], {
      cwd: here,
      encoding: 'utf8',
      env: {
        ...process.env,
        // 一个没有 profiles/node_modules 的 DSH_HOME：三条解析锚点全部落空。
        DSH_HOME: join(tmp, 'home-no-profile'),
        PROBE_CWD: join(tmp, 'ws-none'),
      },
    })
    check(
      fallbackRun.status === 0 && fallbackRun.stdout.trim() === 'OK',
      `解析不到宿主 createUserMessage 时不投、不崩、只 warn 一次${fallbackRun.status === 0 ? '' : `（子进程失败：${fallbackRun.stderr.slice(0, 200)}）`}`,
    )
  }
}

/**
 * 睡一会儿（等异步投递落地）。
 * @param {number} ms - 毫秒。
 * @returns {Promise<void>}
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 轮询等待某个条件成立（异步投递要等 import 落地，固定 sleep 会 flaky）。
 * @param {() => boolean} predicate - 条件。
 * @param {number} timeoutMs - 超时上限。
 * @returns {Promise<void>}
 */
async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor 超时')
    await delay(10)
  }
}

/**
 * 等待所有 `ctx.inject` 桩产生的 promise 落地。
 * @param {object} ctx - 桩上下文。
 * @returns {Promise<void>}
 */
async function settleInjects(ctx) {
  await Promise.all(ctx.__.injects)
}

/**
 * 调一条桩路由。
 * @param {object} route - 注册进来的路由。
 * @param {string} method - HTTP 方法。
 * @param {string} url - 请求路径。
 * @param {object} body - JSON 请求体。
 * @returns `{ status, body }`。
 */
async function callRoute(route, method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  const req = {
    method,
    url,
    async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk },
  }
  const captured = { status: 200, body: undefined, headers: {} }
  const res = {
    set statusCode(value) { captured.status = value },
    get statusCode() { return captured.status },
    setHeader(key, value) { captured.headers[key] = value },
    end(text) { captured.body = text === undefined ? undefined : JSON.parse(text) },
  }
  await route.handler(req, res)
  return captured
}

console.log(`probe: ${passed} 项全部通过`)
