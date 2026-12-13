/**
 * 浏览器半边探针：给 `client.js` 里的面板组件造一个最小 React 桩，把
 * 「文案 / 角标 / 悬停高亮 / 入口工具两档」这些只能靠肉眼验的 UI 行为变成断言。
 *
 * 运行：`node probe/client.mjs`
 *
 * 为什么不用真 React：profile 里没有 `react` 可借（`require` 直接 MODULE_NOT_FOUND），
 * 而为一个 UI 文案断言去装依赖不划算。桩只实现本面板真正用到的那几个 hook：
 * `useState` / `useRef` / `useEffect` / `useCallback` / `useMemo` / `createElement`。
 * `useState` 的 setter 同步落值，所以「触发状态变化 → 重新调用组件函数」就能模拟一次重渲染。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'client.js')

/** 探针过闸计数。 */
let passed = 0

/**
 * 断言 + 计数。
 * @param {boolean} ok - 是否通过。
 * @param {string} label - 用例名。
 * @returns {void}
 */
function check(ok, label) {
  assert.ok(ok, label)
  passed += 1
}

/**
 * 造一个最小 React 桩。
 *
 * 状态槽按「调用序号」分配（和 React 的 hook 顺序契约一致）；`render()` 每次把游标归零，
 * 所以同一个组件函数多次调用会复用同一组槽位，等价于一次重渲染。
 *
 * @returns `{ React, render, walk }`。
 */
function makeReactStub() {
  const slots = []
  /** 本轮渲染注册的 effect（渲染后由 `runEffects` 执行）。 */
  let effects = []
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) }
    },
    useRef(initial) {
      const index = cursor++
      if (slots[index] === undefined) slots[index] = { current: initial }
      return slots[index]
    },
    useState(initial) {
      const index = cursor++
      if (slots[index] === undefined) slots[index] = typeof initial === 'function' ? initial() : initial
      const set = (next) => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next
      }
      return [slots[index], set]
    },
    useEffect(fn) { effects.push(fn) },
    useCallback(fn) { return Object.assign(fn, { __cb: true }) },
    useMemo(fn) { return fn() },
    Fragment: 'Fragment',
  }
  let cursor = 0
  return {
    React,
    /**
     * 以新的一轮渲染游标调用组件函数，并把本轮注册的 effect 收集回来。
     * @param component - 组件函数。
     * @param props - 组件 props。
     * @returns `{ tree, effects }`。
     */
    render(component, props) {
      cursor = 0
      effects = []
      const tree = component(props)
      return { tree, effects: [...effects] }
    },
    /**
     * 把渲染树摊平成节点数组（字符串子节点不算节点）。
     * @param node - 渲染树任意节点。
     * @param out - 收集数组。
     * @returns 节点数组。
     */
    walk(node, out = []) {
      if (node === null || node === undefined) return out
      if (Array.isArray(node)) { for (const item of node) this.walk(item, out); return out }
      if (typeof node === 'string' || typeof node === 'number') return out
      out.push(node)
      for (const child of node.children) this.walk(child, out)
      return out
    },
  }
}

/** 一份稳定的面板数据面（模拟 Host 的 GET /tool-discovery/data 应答）。 */
function fixtureData() {
  return {
    ok: true,
    sessionId: 's-probe',
    workspacePath: '/tmp/probe-ws',
    workspaces: [{ id: 'w-probe', path: '/tmp/probe-ws', title: 'probe-ws' }],
    sessions: [],
    global: { defaultTools: ['read'], blockedTools: [], indexBudgetChars: 4000, summaryChars: 80 },
    workspace: { default: ['mcp__mail__send'], blocked: ['web_search'], indexBudgetChars: null, summaryChars: null },
    counts: { total: 5, default: 3, discoverable: 0, blocked: 2 },
    // 注入消耗（Host 数据面）：面板据此提示「这套索引大概占多少上下文」。
    injection: {
      available: true,
      tools: 64,
      budgetChars: 4000,
      truncated: true,
      section: { chars: 1200, approxTokens: 400, tools: 12 },
      message: { chars: 86, approxTokens: 40 },
      guiList: { chars: 1500, tools: 64 },
      totalApproxTokens: 440,
    },
    admission: { installed: true },
    tools: [
      { name: 'read', bucket: 'default', origin: 'global', summary: '读文件', source: { id: 'core', kind: 'local', label: '内核' } },
      { name: 'mcp__mail__send', bucket: 'default', origin: 'workspace', summary: '发信', source: { id: 'mcp:mail', kind: 'mcp', server: 'mail', label: 'MCP · mail' } },
      // 本插件自己的工具，归自己的供应商「工具发现」——2026-12-07 用户报告：
      // 它此前被塞进「内核」，那与宿主内核毫无关系。
      { name: 'tool_discovery', bucket: 'default', origin: 'global', summary: '按需发现并激活工具', source: { id: 'tool-discovery', kind: 'local', label: '工具发现' } },
      { name: 'web_search', bucket: 'blocked', origin: 'workspace', summary: '检索公开网页', source: { id: 'web', kind: 'local', label: '官方 web' } },
      // 内核组补一个工具：下面「混档后提示消失」的断言需要组内至少两项才说得通。
      { name: 'bash', bucket: 'default', origin: 'global', summary: '执行命令', source: { id: 'core', kind: 'local', label: '内核' } },
    ],
  }
}

/**
 * 造一个桩上下文，拿到插件暴露的两个面板组件。
 * @returns `{ globalPanel, workspacePanel }`。
 */
function loadPanels() {
  const source = readFileSync(clientPath, 'utf8')
  let moduleDefinition
  const fakeWindow = { __ModuleLoader__: { load: (definition) => { moduleDefinition = definition } } }
  // client.js 是 classic script（IIFE），用 Function 构造给它一个 `window` 形参。
  new Function('window', source)(fakeWindow)
  assert.ok(moduleDefinition !== undefined, 'client.js 调用了 __ModuleLoader__.load')

  const stub = makeReactStub()
  const plugin = moduleDefinition.factory((name) => (name === 'react' ? stub.React : {}))
  const panels = { globalPanel: undefined, workspacePanel: undefined }
  const fakeCtx = {
    effect(fn) { const disposer = fn(); return typeof disposer === 'function' ? disposer : () => {} },
    inject(_deps, callback) { callback(fakeCtx) },
    slots: {
      inject(_name, fn) { const out = fn(); return typeof out === 'function' ? out : () => {} },
      register(slot, component) {
        if (slot.key === 'tool-discovery-workspace') panels.workspacePanel = component
        if (slot.key === 'tool-discovery-global') panels.globalPanel = component
        return () => {}
      },
    },
    sidebarRightTabs: { register: () => () => {} },
  }
  plugin.apply(fakeCtx)
  return { ...panels, stub }
}

/**
 * 渲染一个面板并等它的后台加载落地。
 *
 * 面板在 `useEffect` 里 `void load()`，探针不跑 effect，所以这里先手动喂数据：
 * 桩 `fetch` 返回固定 fixture，再连续两次渲染（第一次拿到 undefined → 触发 setData，
 * 第二次就带着数据出树）。
 *
 * @param panel - 面板组件。
 * @param stub - React 桩。
 * @param props - 传给组件的 props。
 * @returns 渲染树。
 */
async function renderPanel(panel, stub, props) {
  // 槽位上注册的是 Slot 包装组件（`h(WorkspacePanel, {...})`），先剥到真正的面板。
  let target = panel
  let targetProps = props
  for (let depth = 0; depth < 3; depth += 1) {
    const probe = stub.render(target, targetProps)
    const inner = probe.tree
    if (inner !== null && inner !== undefined && typeof inner === 'object' && !Array.isArray(inner) && typeof inner.type === 'function') {
      target = inner.type
      targetProps = inner.props ?? {}
      continue
    }
    break
  }
  // 首轮真正的面板渲染会提前 return（data 还是 undefined），此时注册的 effect 就是 `void load()`。
  const first = stub.render(target, targetProps)
  for (const effect of first.effects) effect()
  // 等桩 fetch 的 promise 落地，再做第二轮渲染（这时 data 已就绪）。
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
  return { tree: stub.render(target, targetProps).tree, panel: target, props: targetProps }
}

// ---------------------------------------------------------------- 1. 面板结构
{
  const { workspacePanel, stub } = loadPanels()
  check(typeof workspacePanel === 'function', '拿得到工作区面板组件')

  globalThis.fetch = async () => ({ json: async () => fixtureData() })
  const rendered = await renderPanel(workspacePanel, stub, { sessionId: 's-probe' })
  const { tree, panel: innerPanel, props: innerProps } = rendered
  const nodes = stub.walk(tree)

  // 行：行样式的特征是 gap '12px'
  const rows = nodes.filter((node) => typeof node.props?.style === 'object' && node.props.style.padding === '9px 8px')
  check(rows.length === 5, '五个工具渲染成五行')

  // ---------------------------------------------------------------- 2. 悬停高亮
  for (const row of rows) {
    check(typeof row.props.onMouseEnter === 'function', '每行都接了 onMouseEnter')
    check(typeof row.props.onMouseLeave === 'function', '每行都接了 onMouseLeave')
    check(row.props.style.background === undefined, '未悬停的行不带底色')
  }

  // 模拟悬停到第一行：onMouseEnter 只设状态，重新渲染后该行应换成 hover 样式（带底色）。
  const firstName = rows[0].children.find((child) => child?.props?.style?.fontFamily?.includes('monospace'))?.children?.[0]
  rows[0].props.onMouseEnter()
  const hovered = stub.walk(stub.render(innerPanel, innerProps).tree)
    .filter((node) => typeof node.props?.style === 'object' && node.props.style.padding === '9px 8px')
  const hoveredRow = hovered.find((row) => row.children.find((child) => child?.props?.style?.fontFamily?.includes('monospace'))?.children?.[0] === firstName)
  check(hoveredRow?.props?.style?.background !== undefined, '悬停的那一行换成了带底色样式')
  check(
    hovered.filter((row) => row.props.style.background !== undefined).length === 1,
    '同一时刻只有一行被高亮（单值状态，不是 Map）',
  )

  // 移开后应恢复无底色。
  hoveredRow.props.onMouseLeave()
  const restored = stub.walk(stub.render(innerPanel, innerProps).tree)
    .filter((node) => typeof node.props?.style === 'object' && node.props.style.padding === '9px 8px')
  check(restored.every((row) => row.props.style.background === undefined), '鼠标移开后高亮撤销')

  // ------------------------------------------------- 2b. 悬停底色必须真能被看见（2026-11-14 回归）
  //
  // 历史 bug：悬停态用的是 `--dsw-alias-bg-layer-2`，浅色主题下该 token 解析成纯白
  // `rgb(255,255,255)`，与面板底色一模一样——用户看到的就是「悬停没效果」。
  // 这里做两层断言：① 悬停样式必须引用「交互态」token 家族，不许再退回 bg-layer；
  //              ② 用真 token 解析表（浅色 / 深色）确认它 != 面板底色，且对比度够。
  /** 从主题包的真实 CSS 里抽 token 值（`;--name:value;` 形式），避免手抄。 */
  function readThemeTokens() {
    // 主题包随 dsh 发行、装在本仓之外。按可靠性从高到低试：
    // ① 显式覆盖（DSH_THEME_CSS_PATH，调试用）；② profile 里能 resolve 到的那份；
    // ③ 本仓 node_modules（有人 link 进来时）。
    const candidates = []
    if (typeof process.env.DSH_THEME_CSS_PATH === 'string' && process.env.DSH_THEME_CSS_PATH !== '') {
      candidates.push(process.env.DSH_THEME_CSS_PATH)
    }
    const profileDir = process.env.DSH_PROFILE_DIR
    if (typeof profileDir === 'string' && profileDir !== '') {
      try {
        const req = createRequire(join(profileDir, 'package.json'))
        const pkg = req.resolve('@deepseek-ai/dsh-client-ui-theme/package.json')
        candidates.push(join(dirname(pkg), 'lib', 'client.js'))
      } catch { /* profile 没装这份，继续走后面的路 */ }
    }
    candidates.push(join(here, '..', 'node_modules', '@deepseek-ai', 'dsh-client-ui-theme', 'lib', 'client.js'))
    let css = ''
    for (const path of candidates) {
      try { css = readFileSync(path, 'utf8'); break } catch { /* 继续找 */ }
    }
    if (css === '') return undefined
    /** 取 `body{...}` 与 `body[data-ds-dark-theme]{...}` 两段里的赋值。 */
    const collect = (blockStart) => {
      const values = new Map()
      let from = css.indexOf(blockStart)
      while (from !== -1) {
        const bodyStart = css.indexOf('{', from)
        const bodyEnd = css.indexOf('}', bodyStart)
        const block = css.slice(bodyStart + 1, bodyEnd)
        // `--dsw-alias-*` 大量是 `var(--dsw-static-*)` 的别名，只收 alias 会让 resolveToken
        // 在第二跳断掉（`--dsw-alias-bg-module-platform` 就是这种），所以两族都收。
        for (const match of block.matchAll(/(--dsw-[a-z0-9-]+):([^;]+)/g)) {
          if (!values.has(match[1])) values.set(match[1], match[2].trim())
        }
        from = css.indexOf(blockStart, bodyEnd + 1)
      }
      return values
    }
    const light = collect('body{')
    const dark = collect('body[data-ds-dark-theme]{')
    return { light, dark }
  }

  /** 把 `var(--x)` 递归展开成实色；认不出来就返回 undefined。 */
  function resolveToken(raw, table, depth = 0) {
    if (typeof raw !== 'string' || depth > 6) return undefined
    const trimmed = raw.trim()
    if (/^#[0-9a-f]{3,8}$/i.test(trimmed) || trimmed.startsWith('rgb')) return trimmed
    const match = trimmed.match(/^var\((--[a-z0-9-]+)\)$/)
    if (match === null) return undefined
    return resolveToken(table.get(match[1]), table, depth + 1)
  }

  const hoverStyle = hoveredRow?.props?.style?.background ?? ''
  check(hoverStyle.includes('--dsw-alias-interactive-bg-'), '悬停底色用交互态 token（不是 bg-layer 家族）')
  check(!hoverStyle.includes('--dsw-alias-bg-layer'), '悬停底色不再引用 bg-layer（浅色主题下它等于纯白）')

  const theme = readThemeTokens()
  if (theme === undefined) {
    check(true, '主题包不在本仓 node_modules，跳过实色对比（非失败）')
  } else {
    const panelBg = resolveToken(theme.light.get('--dsw-alias-bg-base'), theme.light)
    const hoverToken = hoverStyle.match(/var\((--[a-z0-9-]+)/)?.[1]
    check(typeof hoverToken === 'string', '悬停底色能取到 token 名')
    const hoverLight = resolveToken(theme.light.get(hoverToken), theme.light)
    const hoverDark = resolveToken(theme.dark.get(hoverToken), theme.dark)
    check(hoverLight !== undefined && hoverDark !== undefined, '悬停 token 在浅色/深色两套主题里都有定义')
    check(hoverLight !== panelBg, '浅色主题下悬停底色与面板底色不同（真能看见）')
    // 主题 token 覆盖时 `rgb(255,255,255)` 这类「等于底色」的退化必须被抓住。
    check(!/^rgba?\(255,\s*255,\s*255(,\s*1)?\)$/.test(hoverLight ?? ''), '浅色主题下悬停底色不是纯白')
  }

  // ---------------------------------------------------------------- 3. 分组头悬停
  const groupHeads = nodes.filter((node) => node.props?.role === 'button' && node.props['aria-expanded'] !== undefined)
  check(groupHeads.length > 0, '渲染出供应商分组头')
  for (const head of groupHeads) {
    check(typeof head.props.onMouseEnter === 'function', '分组头也接了 onMouseEnter')
  }

  // 分组计数药丸：底色不能跟分组头常态底同色，否则数字糊在分组头里看不见。
  const countPills = groupHeads
    .map((head) => head.children.find((child) => typeof child?.children?.[0] === 'number'))
    .filter((pill) => pill !== undefined)
  check(countPills.length > 0, '分组头渲染出计数药丸')
  check(
    countPills.every((pill) => String(pill.props?.style?.background ?? '').includes('--dsw-alias-interactive-bg-')),
    '计数药丸底色用交互态 token（不是与分组头同色的 bg-module-platform）',
  )
  if (theme !== undefined) {
    // 样式里带 fallback（`var(--x, rgba(...))`），所以取 token 名而不是整串喂给 resolveToken。
    const pillToken = String(countPills[0]?.props?.style?.background ?? '').match(/var\((--[a-z0-9-]+)/)?.[1]
    const headToken = String(groupHeads[0]?.props?.style?.background ?? '').match(/var\((--[a-z0-9-]+)/)?.[1]
    const pillColor = typeof pillToken === 'string' ? resolveToken(theme.light.get(pillToken), theme.light) : undefined
    const headColor = typeof headToken === 'string' ? resolveToken(theme.light.get(headToken), theme.light) : undefined
    check(pillColor !== undefined && headColor !== undefined, '计数药丸与分组头的 token 都能解析出实色')
    check(pillColor !== headColor, '浅色主题下计数药丸与分组头底色不同（数字看得见）')
  } else {
    check(true, '主题包缺席，跳过计数药丸实色对比（非失败）')
    check(true, '主题包缺席，跳过计数药丸实色对比②（非失败）')
  }

  // ---------------------------------------------------------------- 4. 档位文案
  const bucketButtons = nodes.filter((node) => typeof node.props?.['aria-label'] === 'string' && node.props['aria-label'].includes('设为'))
  const labels = new Set(bucketButtons.map((button) => button.children?.[0]))
  check(labels.has('默认可用'), '档位文案含「默认可用」')
  check(labels.has('可发现'), '档位文案含「可发现」')
  check(labels.has('屏蔽'), '档位文案含「屏蔽」')
  check(!labels.has('默认'), '旧文案「默认」已被「默认可用」取代')
  check(bucketButtons.every((button) => typeof button.props.title === 'string' && button.props.title.length > 0), '每个档位按钮都有 tooltip')

  // 屏蔽档的 tooltip 要说明「不注入提示词」
  const blockedButton = bucketButtons.find((button) => button.children?.[0] === '屏蔽')
  check(blockedButton?.props?.title?.includes('不注入提示词') === true, '屏蔽档 tooltip 说明「不注入提示词」')

  // ---------------------------------------------------------------- 5. 来源角标
  const badges = nodes.filter((node) => typeof node.props?.['aria-label'] === 'string' && node.props['aria-label'].startsWith('档位来源'))
  const badgeLabels = badges.map((badge) => badge.children?.[0]).sort()
  check(badges.length === 5, '每行一枚来源角标')
  check(badgeLabels.includes('继承全局'), '角标含「继承全局」')
  check(badgeLabels.includes('本工作区'), '角标含「本工作区」')
  check(!badgeLabels.includes('固定'), '不再有「固定」角标（入口工具现在允许屏蔽，来源如实报继承/本工作区）')
  const ownBadge = badges.find((badge) => badge.children?.[0] === '本工作区')
  check(ownBadge?.props?.style?.border?.includes('--dsw-alias-state-business-primary') === true, '本工作区角标用强调色（业务主色 token）')

  // ---------------------------------------------------------------- 6. 入口工具两档可选
  //
  // 2026-12-04 用户拍板：tool_discovery 允许被「屏蔽」，但不允许设成「可发现」
  // （它一旦不进声明，模型就没有任何入口去激活别的工具）。所以那行渲染
  // 「默认可用 / 屏蔽」两档 + 一枚「入口」说明，「可发现」开关不出现。
  const entryRow = rows.find((row) => row.children.find((child) => child?.props?.style?.fontFamily?.includes('monospace'))?.children?.[0] === 'tool_discovery')
  const entryButtons = entryRow === undefined ? [] : stub.walk(entryRow).filter((node) => typeof node?.props?.['aria-label'] === 'string' && node.props['aria-label'].includes('设为'))
  const entryLabels = entryButtons.map((button) => button.children?.[0])
  check(entryLabels.includes('默认可用'), '入口工具可以设为「默认可用」')
  check(entryLabels.includes('屏蔽'), '入口工具可以设为「屏蔽」')
  check(!entryLabels.includes('可发现'), '入口工具不提供「可发现」档（否则它自己就调不到了）')
  const entryMark = entryRow === undefined
    ? undefined
    : stub.walk(entryRow).find((node) => node?.children?.[0] === '入口')
  check(entryMark !== undefined, '入口工具旁挂一枚「入口」说明')
  check(entryMark?.props?.title?.includes('不能设为可发现') === true, '「入口」说明的 tooltip 讲清为什么不能可发现')

  // ---------------------------------------------------------------- 7. 计数栏
  const counts = nodes.find((node) => typeof node.children?.[0] === 'string' && node.children[0].startsWith('共 '))
  check(counts?.children?.[0]?.includes('默认可用') === true, '计数栏用「默认可用」措辞')

  // ---------------------------------------------------------------- 7c. 注入消耗提示
  //
  // 用户要求：工作区面板要给出「注入的大致消耗」提示——完整清单与提示词段落各占多少，
  // 合计每轮多少。数字按 Host 给的粗估渲染，标明「（粗估）」与「≈」。
  const cost = nodes.find((node) => typeof node.children?.[0] === 'string' && node.children[0].startsWith('注入消耗'))
  const costText = cost?.children?.[0] ?? ''
  check(cost !== undefined, '工作区面板给出注入消耗提示')
  check(costText.includes('（粗估）') && costText.includes('≈'), '消耗提示标明是粗估')
  check(costText.includes('提示词段落 1.2 KB') && costText.includes('≈400 tokens'), '列出提示词段落的字符与 token 粗估')
  check(costText.includes('已按 indexBudgetChars 截断，只列 12/64 个'), '段落被预算截断时说明只列了多少个')
  check(costText.includes('注入正文 86 字') && costText.includes('≈40 tokens'), '列出注入正文（模型可见的那句）的消耗')
  check(costText.includes('合计 ≈440 tokens/轮'), '合计只算进模型的两段')
  check(costText.includes('完整清单（64 个名字）只放在 source 字段里供这里查看，不进模型上下文'), '讲清完整清单放在 source、不进模型')
  check(!costText.includes('9.8 KB'), '不再把完整清单算作上下文开销')
  check(cost?.props?.title?.includes('仅作量级参考') === true, '消耗提示的 tooltip 讲清粗估口径')

  // 老 Host 没有 injection 字段时不渲染这一行（面板比 Host 新也不能报错）。
  const { workspacePanel: wpLegacy, stub: stubLegacy } = loadPanels()
  globalThis.fetch = async () => {
    const data = fixtureData()
    delete data.injection
    return { json: async () => data }
  }
  const legacyTree = (await renderPanel(wpLegacy, stubLegacy, { sessionId: 's-probe' })).tree
  const legacyCost = stubLegacy.walk(legacyTree)
    .find((node) => typeof node.children?.[0] === 'string' && node.children[0].startsWith('注入消耗'))
  check(legacyCost === undefined, '数据面没有 injection 字段时不渲染消耗提示（老 Host 兼容）')

  // ------------------------------------------------- 7b. 分组档位一致提示
  //
  // 用户要求：分组内工具档位一致时，在分组头给一枚「全部默认可用」这样的提示；
  // 混档不挂。提示按草稿算，所以点三档开关后要立刻跟着变。
  const statePills = (t) => stub.walk(t).filter((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('分组状态：'))
  const headsOf = (t) => stub.walk(t).filter((node) => node.props?.role === 'button' && node.props['aria-expanded'] !== undefined)
  const headLabel = (head) => head.children.find((child) => child?.props?.style?.fontWeight === 700)?.children?.[0]
  const pillMap = (t) => new Map(statePills(t)
    .map((pill) => [headLabel(headsOf(t).find((head) => head.children.includes(pill))), pill]))

  const initialPills = pillMap(tree)
  check(statePills(tree).length === 4, '四组各挂一枚状态提示（每组一枚）')
  // 2026-12-07 用户报告：tool_discovery 是本插件自己的工具，却被归进「内核」。
  // 面板必须按 Host 给的 source.label 分组——它现在落在「工具发现」组。
  check(initialPills.get('工具发现')?.children?.[0] === '全部默认可用', 'tool_discovery 归「工具发现」组（不再混进内核）')
  check(initialPills.has('内核') === true, '内核组仍然存在（还有其他宿主内核工具）')
  check(initialPills.get('内核')?.children?.[0] === '全部默认可用', '内核组两项都默认可用 → 提示「全部默认可用」')
  check(initialPills.get('官方 web')?.children?.[0] === '全部屏蔽', 'web 组唯一工具是屏蔽 → 提示「全部屏蔽」')
  check(initialPills.get('MCP · mail')?.children?.[0] === '全部默认可用', 'MCP 组单项默认可用 → 也挂提示')
  check(initialPills.get('内核')?.props?.title?.includes('2 个工具全部为「默认可用」') === true, '提示 tooltip 带组大小与档位')
  check(String(initialPills.get('内核')?.props?.style?.border ?? '').includes('--dsw-alias-state-success-primary'), '默认可用提示用成功色 token')
  check(String(initialPills.get('官方 web')?.props?.style?.border ?? '').includes('--dsw-alias-state-error-primary'), '屏蔽提示用错误色 token')

  // 把内核组的 read 改成可发现 → 组内混档 → 提示消失；其余两组不受影响。
  const readToDiscoverable = stub.walk(tree).find((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('read 设为可发现：'))
  check(readToDiscoverable !== undefined, 'read 行有「设为可发现」按钮')
  readToDiscoverable.props.onClick()
  const mixedTree = stub.render(innerPanel, innerProps).tree
  const mixedPills = pillMap(mixedTree)
  check(mixedPills.has('内核') === false, '改成混档后内核组不再挂状态提示')
  check(mixedPills.get('官方 web')?.children?.[0] === '全部屏蔽', '内核组改档不影响 web 组提示')
  check(mixedPills.get('MCP · mail')?.children?.[0] === '全部默认可用', '内核组改档不影响 MCP 组提示')

  // 改回默认 → 提示恢复。
  const readToDefault = stub.walk(mixedTree).find((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('read 设为默认可用：'))
  readToDefault.props.onClick()
  const restoredTree = stub.render(innerPanel, innerProps).tree
  check(pillMap(restoredTree).get('内核')?.children?.[0] === '全部默认可用', '档位改回一致后提示恢复')

  // 整组快捷开关同样要刷新提示：MCP 组整组设可发现 → 提示变「全部可发现」，深灰底白字。
  const mcpHead = headsOf(restoredTree).find((head) => headLabel(head) === 'MCP · mail')
  const mcpQuick = stub.walk(mcpHead).find((node) => node.props?.['aria-label'] === '把本供应商全部工具设为可发现')
  check(mcpQuick !== undefined, 'MCP 组有「全部设为可发现」快捷开关')
  mcpQuick.props.onClick({ stopPropagation() {} })
  const discoverableTree = stub.render(innerPanel, innerProps).tree
  const mcpPill = pillMap(discoverableTree).get('MCP · mail')
  check(mcpPill?.children?.[0] === '全部可发现', '整组设可发现后提示实时更新为「全部可发现」')
  const discoverableBg = String(mcpPill?.props?.style?.background ?? '')
  const discoverableFg = String(mcpPill?.props?.style?.color ?? '')
  check(discoverableBg.includes('--dsw-alias-brand-primary-invert'), '可发现档提示底色用反转色 token')
  check(discoverableFg.includes('--dsw-alias-label-primary-foreground'), '可发现档提示文字用反转前景 token')
  if (theme !== undefined) {
    /** 取 hex/rgb 的感知亮度，用来断言「深灰底 + 白字」而不是只对比 token 名。 */
    const luminance = (c) => {
      const hex = String(c).match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
      if (hex !== null) {
        // 主题包里白色常写成 `#fff` 这种三位缩写，先展开再算亮度。
        const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join('') : hex[1]
        const n = parseInt(digits, 16)
        return ((n >> 16 & 255) * 299 + (n >> 8 & 255) * 587 + (n & 255) * 114) / 1000
      }
      const rgb = String(c).match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/)
      return rgb === null ? undefined : ((+rgb[1]) * 299 + (+rgb[2]) * 587 + (+rgb[3]) * 114) / 1000
    }
    const bgToken = discoverableBg.match(/var\((--[a-z0-9-]+)/)?.[1]
    const fgToken = discoverableFg.match(/var\((--[a-z0-9-]+)/)?.[1]
    const bg = resolveToken(theme.light.get(bgToken), theme.light)
    const fg = resolveToken(theme.light.get(fgToken), theme.light)
    check(bg !== undefined && fg !== undefined, '反转色 token 在浅色主题里能解析出实色')
    check(luminance(bg) !== undefined && luminance(bg) < 100, '浅色主题下可发现档底色是深灰（亮度 < 100）')
    check(luminance(fg) !== undefined && luminance(fg) > 200, '浅色主题下可发现档文字是白色（亮度 > 200）')
  } else {
    check(true, '主题包缺席，跳过可发现档实色对比（非失败）')
  }

  // ------------------------------------------------- 7c. 分组头「本工作区」提示
  //
  // 行内来源角标之外，分组头还要挂一枚「本工作区 N」，N = 本组 origin 为 workspace 的工具数。
  const groupOriginPills = (t) => stub.walk(t).filter((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('分组来源：本工作区'))
  const originPillMap = (t) => new Map(groupOriginPills(t)
    .map((pill) => [headLabel(headsOf(t).find((head) => head.children.includes(pill))), pill]))
  const originMap = originPillMap(tree)
  check(groupOriginPills(tree).length === 2, '两组挂了分组级「本工作区」提示（内核组与工具发现组没有）')
  check(originMap.has('内核') === false, '内核组全是继承/固定 → 分组头不挂本工作区提示')
  check(originMap.get('官方 web')?.children?.[0] === '本工作区 1', 'web 组有 1 个本工作区工具 → 提示带数量')
  check(originMap.get('MCP · mail')?.children?.[0] === '本工作区 1', 'MCP 组同样挂数量提示')
  check(originMap.get('官方 web')?.props?.title?.includes('1 个工具由当前工作区策略单独设定') === true, '分组来源提示 tooltip 带说明')
  check(String(originMap.get('官方 web')?.props?.style?.border ?? '').includes('--dsw-alias-state-business-primary'), '分组来源提示沿用本工作区强调色')

  // ------------------------------------------------- 7d. 顶部全部收起/展开
  const toggleAll = (t) => stub.walk(t).find((node) => typeof node.props?.['aria-label'] === 'string'
    && (node.props['aria-label'] === '收起所有分组' || node.props['aria-label'] === '展开所有分组'))
  const rowsOf = (t) => stub.walk(t).filter((node) => node.props?.style?.padding === '9px 8px')
  const collapseBtn = toggleAll(tree)
  check(collapseBtn?.children?.[0] === '全部收起', '顶部默认显示「全部收起」')
  check(collapseBtn?.props?.disabled !== true, '有分组时顶部按钮可点')
  collapseBtn.props.onClick()
  const collapsedTree = stub.render(innerPanel, innerProps).tree
  check(headsOf(collapsedTree).every((head) => head.props['aria-expanded'] === false), '点「全部收起」后所有分组头折叠')
  check(rowsOf(collapsedTree).length === 0, '收起后不渲染工具行')
  const expandBtn = toggleAll(collapsedTree)
  check(expandBtn?.children?.[0] === '全部展开', '全收起后按钮变「全部展开」')
  expandBtn.props.onClick()
  const expandedTree = stub.render(innerPanel, innerProps).tree
  check(headsOf(expandedTree).every((head) => head.props['aria-expanded'] === true), '点「全部展开」后所有分组头展开')
  check(rowsOf(expandedTree).length === 5, '展开后五行工具回来')
  check(toggleAll(expandedTree)?.children?.[0] === '全部收起', '全展开后按钮回到「全部收起」')
  // 单个分组折叠只影响那一行组内，不应让顶部按钮误判为「全部展开」。
  headsOf(expandedTree)[0].props.onClick()
  const oneCollapsedTree = stub.render(innerPanel, innerProps).tree
  check(toggleAll(oneCollapsedTree)?.children?.[0] === '全部收起', '只收起一个分组时顶部仍是「全部收起」')
}

// ---------------------------------------------------------------- 8. 全局面板不挂角标
{
  // 全局面板走 `policyForGlobal()`，数据面照样带 origin，但 UI 约定是不显示角标。
  const { globalPanel, stub } = loadPanels()
  globalThis.fetch = async () => ({
    json: async () => ({
      ...fixtureData(),
      sessionId: null,
      workspacePath: null,
      tools: fixtureData().tools.map((tool) => ({ ...tool, origin: 'global' })),
    }),
  })
  const { tree } = await renderPanel(globalPanel, stub, {})
  const nodes = stub.walk(tree)
  const badges = nodes.filter((node) => typeof node.props?.['aria-label'] === 'string' && node.props['aria-label'].startsWith('档位来源'))
  check(badges.length === 0, '全局面板不渲染来源角标')
  const rows = nodes.filter((node) => typeof node.props?.style === 'object' && node.props.style.padding === '9px 8px')
  check(rows.length === 5, '全局面板照样渲染五行')
  check(rows.every((row) => typeof row.props.onMouseEnter === 'function'), '全局面板同样有悬停高亮')
  const statePills = nodes.filter((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('分组状态：'))
  check(statePills.length === 4, '全局面板同样渲染分组状态提示')
  const groupOriginPills = nodes.filter((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('分组来源：本工作区'))
  check(groupOriginPills.length === 0, '全局面板不渲染分组级「本工作区」提示')
  const toggleAll = nodes.find((node) => typeof node.props?.['aria-label'] === 'string'
    && (node.props['aria-label'] === '收起所有分组' || node.props['aria-label'] === '展开所有分组'))
  check(toggleAll?.children?.[0] === '全部收起', '全局面板顶部同样有「全部收起」按钮')
  const globalCost = nodes.find((node) => typeof node.children?.[0] === 'string' && node.children[0].startsWith('注入消耗'))
  check(globalCost !== undefined, '全局面板同样给出注入消耗提示')
}

// ---------------------------------------------------------------- 9. 关闭自动发现开关
{
  // 需求（2026-12-05，2026-12-07 改语义）：项目级开关「关闭自动发现」。
  // **语义是「本插件整体退出」**（等价于没装它），所以关闭态下：
  //   - 面板不能再画三档开关（那仍然是用插件的方式描述工具），行上只挂「未参与」；
  //   - 分组头的「全部X」状态药丸与整组设档按钮整排不出现；
  //   - 计数行不再报三档，只说「本插件已不参与档位」；
  //   - 保存照常可用，但名单一律回写磁盘原样（不吃界面上的任何合成结果）。
  const { workspacePanel, stub } = loadPanels()
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url, body: options?.body === undefined ? undefined : JSON.parse(options.body) })
    return { json: async () => fixtureData() }
  }
  const rendered = await renderPanel(workspacePanel, stub, { sessionId: 's-probe' })
  const innerPanel = rendered.panel
  const innerProps = rendered.props

  /** 取开关那一行（按 aria-label 认）。 */
  const switchButton = (t) => stub.walk(t).find((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('切换关闭自动发现'))
  const offBanner = (t) => stub.walk(t).find((node) => typeof node.children?.[0] === 'string'
    && node.children[0].startsWith('自动发现已关闭：'))

  const button = switchButton(rendered.tree)
  check(button !== undefined, '面板顶部有「关闭自动发现」开关')
  check(button?.children?.[0] === '已开启', '默认状态下开关显示「已开启」')
  const stateText = stub.walk(rendered.tree).find((node) => typeof node.children?.[0] === 'string'
    && node.children[0].startsWith('开启中：'))
  check(stateText !== undefined, '默认状态下开关旁说明「开启中」及其效果')
  check(stateText?.props?.title?.includes('本插件整体退出') === true, '开关说明讲清关闭 = 本插件整体退出')
  check(stateText?.props?.title?.includes('只有 tool_discovery 自己随之消失') === true, '开关说明讲清只有入口工具会消失')
  check(offBanner(rendered.tree) === undefined, '默认状态不显示关闭提示条')
  // 行内档位按钮（排除分组头的「把本供应商全部工具设为…」快捷开关）。
  const bucketButtons = (t) => stub.walk(t).filter((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].includes('设为')
    && !node.props['aria-label'].startsWith('把本供应商'))
  check(bucketButtons(rendered.tree).every((item) => item.props.disabled !== true), '开启时档位按钮可点')

  // 点开关 → 草稿变「关」：标题挂角标、说明条出现、档位列表锁住。
  button.props.onClick()
  const offTree = stub.render(innerPanel, innerProps).tree
  check(switchButton(offTree)?.children?.[0] === '已关闭', '点开关后显示「已关闭」')
  const offState = stub.walk(offTree).find((node) => typeof node.children?.[0] === 'string'
    && node.children[0].startsWith('已关闭'))
  check(offState?.props?.title?.includes('不再生成可发现索引') === true, '关闭态的说明给出后果')
  check(offBanner(offTree) !== undefined, '关闭态显示提示条')
  check(offBanner(offTree).children[0].includes('本插件整体退出'), '提示条讲清关闭 = 插件整体退出')
  check(offBanner(offTree).children[0].includes('所有已注册工具都完整进声明'), '提示条讲清工具全部直通进声明')
  check(offBanner(offTree).children[0].includes('此前屏蔽过的'), '提示条讲清连屏蔽名单也不再生效')
  check(!offBanner(offTree).children[0].includes('按「屏蔽」显示'), '提示条不再声称可发现工具被改成屏蔽')
  // 提示条里讲「列表此刻什么形态」的那句必须跟**数据面**（rowsLocked）对齐，不能跟草稿：
  // 只拨开关还没保存时列表照旧可编辑，说成「已不可编辑」就是骗人。
  check(!offBanner(offTree).children[0].includes('不再显示档位，也不可编辑'), '草稿态提示条不谎称列表已锁定')
  check(offBanner(offTree).children[0].includes('保存后下面的列表会切到「未参与」形态'), '草稿态提示条说明保存后才切形态')
  const offTitleMark = stub.walk(offTree).find((node) => node.children?.[0] === '自动发现已关闭')
  check(offTitleMark !== undefined, '关闭态标题栏挂一枚「自动发现已关闭」角标')
  // 只拨开关、还没保存时，磁盘上的状态仍是「开」，列表照旧可编辑（保存后重新拉数据才锁）。
  const quickButtons = (t) => stub.walk(t).filter((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('把本供应商全部工具设为'))
  check(bucketButtons(offTree).every((item) => item.props.disabled !== true), '草稿态关闭时档位仍可编辑（磁盘未保存）')
  check(quickButtons(offTree).every((item) => item.props.disabled !== true), '草稿态关闭时整组快捷设档仍可编辑')
  const stillOffTree = offTree

  // 保存：请求体带上 autoDiscover:false，名单照常带。
  const saveButton = stub.walk(stillOffTree).find((node) => typeof node.children?.[0] === 'string'
    && (node.children[0] === '保存' || node.children[0] === '保存中…'))
  check(saveButton !== undefined, '有关闭态下的保存按钮')
  saveButton.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
  const posted = requests.filter((item) => item.body !== undefined).pop()
  check(posted?.body?.scope === 'workspace', '保存发到工作区作用域')
  check(posted?.body?.value?.autoDiscover === false, '保存请求体带上 autoDiscover:false')
  check(Array.isArray(posted?.body?.value?.default) && posted.body.value.default.includes('mcp__mail__send'), '同一份请求仍带档位名单')

  // 数据面说「已关闭」（比如另一个会话刚关掉、或刷新后）：行锁住 + 状态文案说明是谁关的。
  const closedData = () => ({
    ...fixtureData(),
    autoDiscover: { enabled: false, origin: 'workspace', global: true, workspace: false },
    // 关闭 = 插件整体退出：没有可发现索引，消耗为 0（面板要如实说「不注入」）。
    injection: {
      available: false,
      tools: 0,
      budgetChars: 4000,
      truncated: false,
      section: { chars: 0, approxTokens: 0, tools: 0 },
      message: { chars: 0, approxTokens: 0 },
      guiList: { chars: 0, tools: 0 },
      totalApproxTokens: 0,
    },
    // 关闭态的数据面按新语义给出：除了入口工具仍报 blocked + origin=auto-discover
    // （它随插件退出一起摘掉），其余一律直通报 default + origin=none。
    //
    // `later_tool` 是**磁盘屏蔽名单里没有**的一行（原本可发现、关闭后直通）：保存时
    // 若拿界面上看到的档位推导名单，它就会被误写进 blocked（工作区屏蔽只能加不能解，
    // 这条污染是永久的）。它同时钉住「关闭态保存必须回写磁盘原样」。
    tools: [
      { ...fixtureData().tools[0], bucket: 'default', origin: 'none' },
      { ...fixtureData().tools[1], bucket: 'default', origin: 'none' },
      { ...fixtureData().tools[2], bucket: 'blocked', origin: 'auto-discover' },
      { ...fixtureData().tools[3], bucket: 'default', origin: 'none' },
      { name: 'later_tool', bucket: 'default', origin: 'none', summary: '原本可发现，关闭后直通', source: { id: 'other', kind: 'local', label: '其他' } },
    ],
  })
  const { workspacePanel: wp2, stub: stub2 } = loadPanels()
  globalThis.fetch = async () => ({ json: async () => closedData() })
  const closed = await renderPanel(wp2, stub2, { sessionId: 's-probe' })
  check(switchButton(closed.tree)?.children?.[0] === '已关闭', '数据面报告已关闭时开关显示「已关闭」')
  const closedState = stub2.walk(closed.tree).find((node) => typeof node.children?.[0] === 'string'
    && node.children[0].startsWith('已关闭（'))
  check(closedState?.children?.[0]?.includes('本工作区关闭') === true, '数据面关闭来源是工作区时说明「本工作区关闭」')
  // 数据面已关闭时，提示条里那句必须说「已锁定」，不能再画「保存后切换」的大饼。
  const closedBanner = offBanner(closed.tree)
  check(closedBanner !== undefined, '数据面已关闭时显示提示条')
  check(closedBanner.children[0].includes('不再显示档位，也不可编辑'), '数据面已关闭时提示条说明列表已锁定')
  const closedCost = stub2.walk(closed.tree).find((node) => typeof node.children?.[0] === 'string'
    && node.children[0].startsWith('注入消耗'))
  check(closedCost?.children?.[0]?.includes('没有可发现工具') === true, '关闭态消耗提示如实说「不注入索引」')
  // 关闭态下三档开关整排**不渲染**：那仍然是用插件的方式描述工具，而关闭后
  // 工具就是原样全量进声明，没有档位可言（2026-12-07 语义）。
  check(bucketButtons(closed.tree).length === 0, '数据面已关闭时行内不再渲染三档开关')
  const closedQuick = (t) => stub2.walk(t).filter((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('把本供应商全部工具设为'))
  check(closedQuick(closed.tree).length === 0, '数据面已关闭时整组设档按钮整排不渲染')
  // 每行 + 每个分组头各挂一枚「未参与」，tooltip 讲清「插件没处理这个工具」。
  const offBadges = stub2.walk(closed.tree).filter((node) => node.children?.[0] === '未参与')
  check(offBadges.length >= 5, '关闭态每个工具行都挂「未参与」说明')
  check(offBadges.every((node) => node.props?.title?.includes('本插件不再处理这个工具') === true), '「未参与」tooltip 讲清插件不参与')
  // 分组头的「全部X」状态药丸在关闭态不挂：那时档位不是本插件算出来的。
  const statePills = stub2.walk(closed.tree).filter((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('分组状态：'))
  check(statePills.length === 0, '关闭态分组头不挂「全部X」状态药丸')
  // 计数行不再报三档。
  const closedCounts = stub2.walk(closed.tree).find((node) => typeof node.children?.[0] === 'string'
    && node.children[0].startsWith('共 '))
  check(closedCounts?.children?.[0]?.includes('本插件已不参与档位') === true, '关闭态计数行不再报三档')
  check(closedCounts?.children?.[0]?.includes('可发现 ') === false, '关闭态计数行不出现「可发现」')
  const autoPill = stub2.walk(closed.tree).find((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'].startsWith('档位来源：自动发现已关闭'))
  check(autoPill !== undefined, '入口工具仍挂「自动发现已关闭」来源角标（它随插件退出摘掉）')
  check(String(autoPill?.props?.style?.border ?? '').includes('--dsw-alias-state-error-primary'), '「自动发现已关闭」角标用错误色（与真屏蔽名单区分）')
  const nonePill = stub2.walk(closed.tree).find((node) => typeof node.props?.['aria-label'] === 'string'
    && node.props['aria-label'] === '档位来源：继承全局')
  check(nonePill === undefined, '直通的行不再挂「继承全局」角标（插件没参与）')

  // 关闭态下保存：屏蔽名单必须回写磁盘原样，不能把「因开关而显示成屏蔽」的工具写进去。
  const closedRequests = []
  globalThis.fetch = async (url, options) => {
    closedRequests.push({ url, body: options?.body === undefined ? undefined : JSON.parse(options.body) })
    return { json: async () => closedData() }
  }
  const { workspacePanel: wp3, stub: stub3 } = loadPanels()
  const closed2 = await renderPanel(wp3, stub3, { sessionId: 's-probe' })
  const closedSave = stub3.walk(closed2.tree).find((node) => typeof node.children?.[0] === 'string'
    && (node.children[0] === '保存' || node.children[0] === '保存中…'))
  check(closedSave !== undefined, '关闭态下仍有保存按钮')
  closedSave.props.onClick()
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  const closedPosted = closedRequests.filter((item) => item.body !== undefined).pop()
  check(Array.isArray(closedPosted?.body?.value?.blocked), '关闭态保存照常带 blocked 名单')
  check(closedPosted.body.value.blocked.includes('web_search'), '磁盘上真写过的屏蔽照常保留')
  check(!closedPosted.body.value.blocked.includes('later_tool'), '关闭后直通的工具不会被写进屏蔽名单（不吃界面合成结果）')
  check(closedPosted.body.value.default.length === 1 && closedPosted.body.value.default[0] === 'mcp__mail__send', '关闭态保存回写磁盘原样的默认名单（不按界面推导）')
  // 用户没动开关（关闭是数据面来的）时不写这个字段：Host 侧沿用磁盘原值，
  // 不会把「跟随全局关闭」的工作区钉成显式关闭。
  check(closedPosted.body.value.autoDiscover === undefined, '没动开关时不写 autoDiscover（不把跟随全局钉成显式值）')
}

console.log(`client probe: ${passed} 项全部通过`)
