/**
 * 新宿主（DSH 0.3.0+）路径探针。
 *
 * 0.2.3-alpha.2 起 `ToolsService.resolve()` / `schemas()` 被移除：模型声明来自
 * `ToolStep.capture(ctx.tools, agent)`，工具面收窄改用 per-agent
 * `agent.ctx.tools.restrict({ allow })`。`probe.mjs` 覆盖的是老 API 桩，这里补一份
 * 新 API 的最小宿主桩，钉住三件事：
 *
 * 1. `agent/created` 就装好限制（默认档可见、可发现档藏起）；
 * 2. pre-step 仍注入 `<available_tools>` 目录（且能看见被限制藏起的工具）；
 * 3. 激活 / 面板 / 屏蔽 / 关闭自动发现在新 API 下语义不变。
 *
 * 无参数、无环境变量要求；只写 `.tmp/` 下的假宿主依赖树与策略文件。
 */
import assert from 'node:assert'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const tmp = join(here, '.tmp', 'modern')
rmSync(tmp, { recursive: true, force: true })
const ws = join(tmp, 'ws')
mkdirSync(join(ws, '.dsh'), { recursive: true })
process.env.DSH_HOME = join(tmp, 'home')

// 假宿主依赖树：给 createRequire(process.argv[1]) 那条解析锚点一个真实的
// `@deepseek-ai/dsh-llm`，构造器打 `modern-host-` 前缀，证明注入消息来自宿主。
const fakeHost = join(tmp, 'fake-host')
const fakeLlmDir = join(fakeHost, 'node_modules', '@deepseek-ai', 'dsh-llm')
mkdirSync(fakeLlmDir, { recursive: true })
writeFileSync(join(fakeLlmDir, 'package.json'), JSON.stringify({
  name: '@deepseek-ai/dsh-llm',
  version: '0.0.0-modern-probe',
  type: 'module',
  exports: { '.': './index.js' },
}))
writeFileSync(join(fakeLlmDir, 'index.js'), [
  'export function createUserMessage(input) {',
  "  return Object.freeze({ id: `modern-host-${Math.random().toString(36).slice(2)}`, role: 'user', content: input.content, source: input.source })",
  '}',
  '',
].join('\n'))
process.argv[1] = join(fakeHost, 'index.js')

const { apply } = await import('../index.js')

/** 记录过闸数。 */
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

/**
 * 造一个带执行回调的工具定义。
 * @param {string} name - 工具名。
 * @param {string} [description] - 一句话说明。
 * @returns {object} 工具定义。
 */
const tool = (name, description = `说明 ${name}。第二句。`) => ({
  name,
  description,
  parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => ({}),
})

const definitions = new Map()
for (const name of ['read', 'write', 'web_search', 'later_tool', 'danger_tool']) {
  definitions.set(name, tool(name))
}

const listeners = new Map()
const routes = new Map()
const guards = []
/** 已注册（全局）工具：模拟宿主注册表。 */
const registered = new Map()

/**
 * 触发一个事件；只关心本探针用到的 emit 式事件。
 * @param {string} name - 事件名。
 * @param {object} payload - 事件载荷。
 */
function emit(name, payload) {
  for (const callback of listeners.get(name) ?? []) {
    try {
      const returned = callback(payload, () => {})
      if (returned?.catch) returned.catch(() => {})
    } catch {
      /* 与宿主一样：监听器异常不穿透事件源 */
    }
  }
}

/** 通知注册表变动。 */
const notify = () => emit('tools/change', {})

const agent = {
  id: 'modern-session',
  allowed: undefined,
  session: null,
  ctx: {
    tools: {
      restrict(filter) {
        const installed = new Set(filter.allow ?? [])
        agent.allowed = installed
        // 宿主在限制变化时同步发 tools/change；这里也同步触发，钉住插件不会递归。
        notify()
        return () => {
          if (agent.allowed === installed) agent.allowed = undefined
        }
      },
    },
  },
}

// 会话桩：pre-step 的目录去重读 `seq` / `eventAt` / `surface.nodes`。
const sessionEvents = []
agent.session = {
  header: { cwd: ws },
  get seq() { return sessionEvents.length },
  eventAt(index) { return sessionEvents[index] },
  surface: { get nodes() { return sessionEvents.map((_, index) => index) } },
}

/**
 * 模拟宿主把 pre-step 返回的消息追加进会话。
 * @param {object[]} messages - 本步新增消息。
 */
function appendMessages(messages) {
  for (const message of messages) {
    sessionEvents.push({ type: 'user/message', seq: sessionEvents.length, data: message })
  }
}

/**
 * 按宿主 waterfall 的顺序跑一次 pre-step（本探针只装了一个监听器）。
 * @returns {Promise<object>} 最终 decision。
 */
async function runPreStep() {
  const chain = listeners.get('agent/pre-step') ?? []
  let decision = { kind: 'enter', messages: [] }
  for (const callback of chain) {
    decision = await callback({ agent, messages: [], signal: { throwIfAborted() {} } }, async () => decision)
  }
  appendMessages(decision.messages)
  return decision
}

const ctx = {
  logger: { warn() {}, info() {} },
  effect(fn) { return fn() },
  on(name, callback, options) {
    if (!listeners.has(name)) listeners.set(name, [])
    listeners.get(name).push(callback)
    return () => {}
  },
  inject() {},
  tools: {
    names(scope) {
      // 宿主的 names() 给出该 agent 可继承的全部工具名（含 preset/祖先作用域）。
      return { restrictable: new Set(registered.keys()) }
    },
    getAll(scope) {
      const all = [...registered.values()]
      if (scope === undefined) return all
      if (scope.allowed === undefined) return all
      return all.filter((definition) => scope.allowed.has(definition.name))
    },
    register(definition) {
      registered.set(definition.name, definition)
      notify()
      return () => { registered.delete(definition.name); notify() }
    },
    guard(fn) {
      guards.push(fn)
      return () => {}
    },
  },
  agents: { list: () => [agent], get: () => agent },
  webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  // 0.3.0 的 connection 没有 requestRejection（路由 auth 默认 required）。
  connection: {},
  workspaceRegistry: { list: () => [] },
}

apply(ctx, { indexBudgetChars: 2000, summaryChars: 40 })
// 其它插件晚于本插件注册（宿主 boot 顺序无保证）。
for (const name of ['read', 'write', 'web_search', 'later_tool', 'danger_tool']) {
  registered.set(name, definitions.get(name))
}
notify()

for (const callback of listeners.get('agent/created') ?? []) await callback({ agent, source: 'startup' })
// 等启动期预热的 createUserMessage 解析完成。
await new Promise((resolve) => setTimeout(resolve, 20))

// 用例 1：agent/created 就装好限制。
check(agent.allowed !== undefined, 'agent/created 装上了 per-agent 限制')
check(agent.allowed.has('read') && agent.allowed.has('write'), '默认档留在声明里')
check(agent.allowed.has('tool_discovery'), '入口工具留在声明里')
check(!agent.allowed.has('web_search') && !agent.allowed.has('later_tool'), '可发现档被限制藏起')
check(!agent.allowed.has('run_code'), 'allow 名单不点名 run_code')

// 用例 2：pre-step 注入目录，且目录能看到被藏起的工具。
let decision = await runPreStep()
const message = decision.messages.at(-1)
check(message?.source?.kind === 'tool-discovery', '注入 source.kind = tool-discovery')
check(message?.source?.form === 'catalog', '注入 source.form = catalog')
check(Array.isArray(message?.source?.entries) && message.source.entries.length > 0, 'source.entries 带条目')
check(message.id.startsWith('modern-host-'), '消息由宿主 createUserMessage 构造')
const text = message.content[0].text
check(text.includes('<available_tools>'), '正文含 <available_tools>')
check(text.includes('- web_search —'), '目录列出可发现工具')
check(text.includes('- later_tool —'), '目录列出晚注册的可发现工具')
check(!text.includes('- read —'), '默认档不进目录')

// 用例 3：目录无变化不重投。
const again = await runPreStep()
check(again.messages.length === 0, '同一份目录不重复注入')

// 用例 4：激活后 allow 立刻变宽，下一步声明可见。
const activate = registered.get('tool_discovery').execute
const activated = await activate({ query: 'web', activate: true }, { agent })
check(activated.text.includes('Successfully activated'), '激活调用成功')
check(agent.allowed.has('web_search'), '激活后下一步声明里可见')
check(Array.isArray(activated.activated) && activated.activated.includes('web_search'), '返回全量激活名单')

// 用例 5：屏蔽名单在新 API 下既收窄声明又拒绝执行。
writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ blocked: ['danger_tool'] }))
notify()
check(!agent.allowed.has('danger_tool'), '屏蔽的工具从 allow 名单消失')
const denial = guards.map((guard) => guard({ agent, name: 'danger_tool' })).find(Boolean)
check(typeof denial === 'string', '屏蔽工具仍被 guard 拒绝执行')
const blockedCatalog = await runPreStep()
const blockedText = blockedCatalog.messages.at(-1)?.content?.[0]?.text ?? ''
check(!blockedText.includes('- danger_tool —'), '屏蔽工具不进目录')

// 用例 6：面板数据在新宿主不再被 403，且看得到被限制藏起的工具。
const route = routes.get('/tool-discovery/data')
check(route !== undefined, '面板数据路由已注册')
let payload = ''
const response = { statusCode: 0, setHeader() {}, end(chunk) { payload = chunk } }
await route.handler({ method: 'GET', url: '/tool-discovery/data?sessionId=modern-session', headers: {} }, response)
check(response.statusCode === 200, '面板数据返回 200（不因 requestRejection 缺失打 403）')
const data = JSON.parse(payload)
check(data.admission.installed === true, '数据面报准入闸已安装')
check(data.tools.some((item) => item.name === 'later_tool' && item.bucket === 'discoverable'), '面板能看到可发现工具')
check(data.tools.some((item) => item.name === 'web_search' && item.bucket === 'default'), '已激活工具在面板里算默认档')
check(data.tools.some((item) => item.name === 'danger_tool' && item.bucket === 'blocked'), '面板能看到屏蔽档')

// 用例 7：关闭自动发现 = 插件退出：不注入目录，入口工具也不在声明里。
writeFileSync(join(ws, '.dsh', 'tool-policy.json'), JSON.stringify({ autoDiscover: false }))
notify()
const off = await runPreStep()
check(off.messages.length === 0, '关闭自动发现后不注入目录')
check(!agent.allowed.has('tool_discovery'), '关闭后入口工具从声明消失')
check(agent.allowed.has('web_search'), '关闭后可发现工具原样直通')

console.log(`modern probe: ${passed} 项全部通过`)
