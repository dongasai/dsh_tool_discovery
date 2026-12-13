/**
 * @module @dongasai/dsh-tool-discovery/client
 *
 * **工具发现 —— 浏览器半边**：在右侧栏注册两个页签。
 *
 * - 「工具·全局」：管所有工作区都继承的底（默认可用名单、全局屏蔽、索引预算）。
 * - 「工具发现·工作区」：只管理当前会话所在工作区的覆盖（追加默认可用 / 追加屏蔽），
 *   页签正文绑定 `sidebar.right.pane.tab` 槽位传入的 `sessionId`，不提供工作区切换。
 *
 * ## 数据与约束
 *
 * - 读：`GET /tool-discovery/data[?sessionId=|?workspacePath=]`，Host 按
 *   全局 → 工作区 → 会话激活 合成后给出每个工具的档位。
 * - 写：`POST /tool-discovery/policy`（全局写 `$DSH_HOME/tool-discovery/global.json`，
 *   工作区写 `<workspace>/<workspacePolicyFile>`）。
 * - 整个文件包在 IIFE 里、不 import 任何 Harness 包：宿主把所有 client bundle 拼成
 *   一个 classic script，顶层同名 `const` 会连带整条 combo 挂掉。
 */
;(() => {
  /** 插件包名：`__ModuleLoader__.load` 的 id，与 package.json 的 name 逐字一致。 */
  const PACKAGE_NAME = '@dongasai/dsh-tool-discovery'

  /** 全局面板页签 id。 */
  const TAB_GLOBAL = 'tool-discovery-global'

  /** 工作区面板页签 id。 */
  const TAB_WORKSPACE = 'tool-discovery-workspace'

  /** Host 半边数据路由。 */
  const DATA_PATH = '/tool-discovery/data'

  /** Host 半边写入路由。 */
  const POLICY_PATH = '/tool-discovery/policy'

  /**
   * **不允许落到「可发现」档**的工具名：Host 半边（`index.js` 的 `NEVER_DISCOVERABLE`）
   * 会把它们的可发现档改写成默认可用。面板这边要同步——不给它们渲染「可发现」开关，
   * 否则用户点了、保存看似成功，实际会被 Host 改写，界面与生效结果对不上。
   *
   * 注意：**屏蔽是允许的**（用户明说不想要按需发现入口时可以关掉它）。
   * 改 Host 的 NEVER_DISCOVERABLE 时这里必须同步。
   */
  const NEVER_DISCOVERABLE = new Set(['tool_discovery'])

  /** 入口工具旁那枚提示的 tooltip 文案。 */
  const ENTRY_HINT = '该工具是插件入口：可以是默认可用或屏蔽，但不能设为可发现（不进声明就没人能调它）'

  /**
   * 「关闭自动发现」开关的说明：关掉会发生什么，讲清楚给用户看。
   *
   * 语义是**插件整体退出**（等价于没装它），不是「换一套规则继续裁」：
   * 所有已注册工具都完整进声明，连此前写进屏蔽名单的名字也直通；
   * 唯一消失的是本插件自己的入口 `tool_discovery`。
   */
  const AUTO_DISCOVER_HINT = '关闭后本插件整体退出，等价于没装它：不再生成可发现索引、'
    + '不再对任何工具做档位处理（所有已注册工具都完整进声明，含你此前屏蔽过的），'
    + '只有 tool_discovery 自己随之消失'

  /**
   * 「注入消耗」提示的 tooltip：讲清粗估口径，以及两段都在每轮请求里。
   *
   * 口径必须写明是粗估——不同模型分词器差异不小，面板给的是量级参考。
   */
  const INJECTION_COST_HINT = '粗估口径：中文约 1.5 字/token，英文与符号约 4 字符/token，仅作量级参考。'
    + '「完整清单」是会话里的上下文注入标记（每个会话只投一次，但每轮都会随历史重发）；'
    + '「提示词段落」每步现算、受 indexBudgetChars 截断。两者都计入每轮请求的固定开销。'

  /** 字符数的人类可读写法。 */
  const formatChars = (chars) => (chars < 1000 ? `${chars} 字` : `${(chars / 1000).toFixed(1)} KB`)

  /** token 数的人类可读写法（带 ≈ 的粗估由调用方补）。 */
  const formatTokens = (tokens) => (tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(1)}k`)

  /** 关闭态下工具行右侧那枚说明：讲清「没被处理」而不是「被设成了某一档」。 */
  const AUTO_OFF_BADGE = '未参与'
  const AUTO_OFF_BADGE_HINT = '自动发现已关闭，本插件不再处理这个工具：它按宿主原本的方式'
    + '完整进声明，这里不显示档位'

  /**
   * 三档的展示顺序、文案与一句话说明。
   *
   * 文案按「模型能拿到什么」来写，而不是内部枚举名：
   * - 默认可用：完整定义进声明，模型可直接调用；
   * - 可发现：不进声明，只在系统提示词的索引里留一行摘要，调 tool_discovery 激活后才可用；
   * - 屏蔽：不注入提示词（声明与索引里都没有它），模型看不到也调不到。
   */
  const BUCKETS = [
    { id: 'default', label: '默认可用', hint: '完整定义进声明，模型可直接调用' },
    { id: 'discoverable', label: '可发现', hint: '不进声明，只在提示词索引里留一行摘要；调 tool_discovery 激活后才可用' },
    { id: 'blocked', label: '屏蔽', hint: '不注入提示词：声明与索引里都没有它，模型看不到也调不到' },
  ]

  /**
   * 档位来源角标的文案与说明（工作区面板用）。
   * `session` 只在 Host 算会话级激活时出现，工作区面板一般看不到它，但语义要补齐。
   */
  const ORIGINS = {
    workspace: { label: '本工作区', hint: '这一档由当前工作区的策略文件单独设定' },
    session: { label: '会话', hint: '本会话里被 tool_discovery 激活，临时提到默认可用' },
    global: { label: '继承全局', hint: '这一档继承全局策略，当前工作区没有单独设置' },
    none: { label: '继承全局', hint: '全局与本工作区都没有显式设置它，落在默认可发现档' },
    'auto-discover': { label: '自动发现已关闭', hint: '自动发现已关闭，本插件的入口工具随插件退出一起消失（不是任何屏蔽名单写的）' },
  }

  /**
   * 整组档位一致时那枚提示药丸的语义色：默认可用偏绿、屏蔽偏红、可发现**深灰底白字**。
   *
   * 可发现档用一对「反转色」token：`--dsw-alias-brand-primary-invert` 浅色下是深灰
   * `#0f1115`、深色下翻成 `#f9fafb`；`--dsw-alias-label-primary-foreground` 浅色下是
   * 白 `#fff`、深色下翻成近黑。两个都实测存在（主题包 2026-11-21 核实），
   * 这样浅色主题拿到用户要的深灰底白字，深色主题自动反转仍保住对比度。
   * 其余两档只改边框/文字色，底色沿用 `S.groupState` 的交互态叠加色。
   */
  const GROUP_STATE_STYLE = {
    default: {
      border: '1px solid var(--dsw-alias-state-success-primary, rgba(59,165,93,.8))',
      color: 'var(--dsw-alias-state-success-primary, rgba(59,165,93,.8))',
    },
    discoverable: {
      border: '1px solid var(--dsw-alias-brand-primary-invert, #3f3f46)',
      background: 'var(--dsw-alias-brand-primary-invert, #3f3f46)',
      color: 'var(--dsw-alias-label-primary-foreground, #fff)',
    },
    blocked: {
      border: '1px solid var(--dsw-alias-state-error-primary, rgba(220,80,80,.8))',
      color: 'var(--dsw-alias-state-error-primary, rgba(220,80,80,.8))',
    },
  }

  window.__ModuleLoader__.load({
    id: PACKAGE_NAME,
    /**
     * 客户端模块工厂。
     * @param require - 客户端模块加载器（`react` 由它解析）。
     * @returns 客户端插件对象。
     */
    factory(require) {
      const React = require('react')
      const h = React.createElement

      /** 内联样式：只用主题 token，主题改名最多是外观退化。 */
      const S = {
        root: {
          display: 'flex', flexDirection: 'column', gap: '12px', padding: '16px',
          height: '100%', boxSizing: 'border-box', minHeight: 0, fontSize: '14px', color: 'inherit',
        },
        head: { display: 'flex', alignItems: 'center', gap: '8px', flex: 'none' },
        title: { margin: '0', fontSize: '16px', fontWeight: 600 },
        counts: { fontSize: '13px', opacity: 0.65 },
        spacer: { flex: '1 1 auto' },
        button: {
          fontSize: '13px', padding: '5px 12px', borderRadius: '5px', cursor: 'pointer',
          border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
          background: 'transparent', color: 'inherit',
        },
        buttonPrimary: {
          fontSize: '13px', padding: '5px 14px', borderRadius: '5px', cursor: 'pointer',
          border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
          background: 'var(--dsw-alias-bg-module-platform, rgba(127,127,127,.1))', color: 'inherit',
        },
        toolbar: { display: 'flex', alignItems: 'center', gap: '6px', flex: 'none' },
        input: {
          fontSize: '13px', padding: '5px 8px', borderRadius: '5px', flex: '1 1 auto', minWidth: 0,
          border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
          background: 'transparent', color: 'inherit',
        },
        note: { margin: '0', fontSize: '13px', lineHeight: 1.6, opacity: 0.7 },
        cost: { margin: '2px 0 0', fontSize: '12px', lineHeight: 1.5, opacity: 0.7 },
        error: {
          margin: '0', padding: '8px 10px', borderRadius: '6px', fontSize: '13px', lineHeight: 1.6,
          border: '1px solid var(--dsw-alias-state-error-primary, rgba(220,80,80,.8))',
          whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        },
        ok: {
          margin: '0', padding: '8px 10px', borderRadius: '6px', fontSize: '13px', lineHeight: 1.6,
          border: '1px solid var(--dsw-alias-state-success-primary, rgba(59,165,93,.8))',
        },
        list: { display: 'flex', flexDirection: 'column', gap: '6px', overflow: 'auto', minHeight: 0 },
        row: {
          display: 'flex', alignItems: 'center', gap: '12px', padding: '9px 8px', borderRadius: '5px',
          transition: 'background-color .12s ease',
        },
        /**
         * 鼠标悬停的行：用 Harness 自己的悬停色（半透明叠加，浅色/深色主题都可见）。
         *
         * 注意**不要**用 `--dsw-alias-bg-layer-1/2/3`：那是一组「容器分层底色」，
         * 浅色主题下三者都解析成纯白 `rgb(255,255,255)`，与面板底色完全相同，
         * 画上去等于没画（2026-11-14 用户报「悬停无效果」的根因）。
         * 亮色下 accent ≈ rgba(38,49,72,.14)，深色下 ≈ rgba(255,255,255,.24)，
         * 对比度足够，且不会像实色那样在深色主题里糊成一块。
         */
        rowHover: {
          display: 'flex', alignItems: 'center', gap: '12px', padding: '9px 8px', borderRadius: '5px',
          background: 'var(--dsw-alias-interactive-bg-hover-accent, rgba(127,127,127,.16))',
          transition: 'background-color .12s ease',
        },
        name: {
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '13px',
          fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: '0 0 34%',
        },
        summary: {
          fontSize: '13px', opacity: 0.65, whiteSpace: 'nowrap', overflow: 'hidden',
          textOverflow: 'ellipsis', flex: '1 1 auto', minWidth: 0,
        },
        seg: { display: 'inline-flex', gap: '3px', flex: 'none' },
        segOn: {
          fontSize: '12px', padding: '3px 10px', borderRadius: '999px', cursor: 'pointer',
          border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.45))',
          background: 'var(--dsw-alias-interactive-bg-active, rgba(127,127,127,.12))', color: 'inherit',
        },
        pinned: {
          display: 'inline-flex', alignItems: 'center', flex: 'none', opacity: 0.6,
          fontSize: '12px', padding: '3px 10px', borderRadius: '999px',
          border: '1px dashed var(--dsw-alias-border-l2, rgba(127,127,127,.45))',
          whiteSpace: 'nowrap',
        },
        segOff: {
          fontSize: '12px', padding: '3px 10px', borderRadius: '999px', cursor: 'pointer',
          border: '1px solid transparent', background: 'transparent', color: 'inherit', opacity: 0.55,
        },
        groupHead: {
          display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 8px',
          cursor: 'pointer', userSelect: 'none', flex: 'none', position: 'sticky', top: 0,
          transition: 'background-color .12s ease',
          background: 'var(--dsw-alias-bg-module-platform, rgba(127,127,127,.06))',
          borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.2))',
          zIndex: 1,
        },
        /**
         * 鼠标悬停的分组头：底色调亮一档（sticky 背景本来就有色，只加深不改布局）。
         * 同样避开 `bg-layer-3`（浅色主题解析成纯白，反而比常态更亮）。
         */
        groupHeadHover: {
          display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 8px',
          cursor: 'pointer', userSelect: 'none', flex: 'none', position: 'sticky', top: 0,
          background: 'var(--dsw-alias-interactive-bg-hover-accent, rgba(127,127,127,.16))',
          borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.2))',
          transition: 'background-color .12s ease',
          zIndex: 1,
        },
        groupLabel: { fontSize: '13px', fontWeight: 700, opacity: 0.8, whiteSpace: 'nowrap', flex: '0 0 auto' },
        groupCount: {
          fontSize: '12px', padding: '0 8px', borderRadius: '999px', lineHeight: '18px',
          // 常态底与分组头同色（`bg-module-platform`）会糊成一片，改用交互态叠加色做药丸底。
          background: 'var(--dsw-alias-interactive-bg-active, rgba(127,127,127,.15))', opacity: 0.7, flex: '0 0 auto',
        },
        /** 分组状态药丸：整组档位一致时才挂；边框/文字色按档位给语义色。 */
        groupState: {
          fontSize: '11px', lineHeight: '16px', padding: '0 7px', borderRadius: '999px',
          background: 'var(--dsw-alias-interactive-bg-active, rgba(127,127,127,.12))',
          whiteSpace: 'nowrap', flex: '0 0 auto',
        },
        chevron: {
          fontSize: '11px', opacity: 0.45, flex: 'none', display: 'inline-block',
          transition: 'transform .12s ease',
        },
        quick: {
          fontSize: '12px', padding: '2px 9px', borderRadius: '999px', cursor: 'pointer', flex: 'none',
          border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.4))',
          background: 'transparent', color: 'inherit', opacity: 0.85,
        },
        groupBody: { display: 'flex', flexDirection: 'column', gap: '1px' },
        /** 顶部「关闭自动发现」开关那一行：常驻，与保存按钮同一视觉层级。 */
        switchRow: {
          display: 'flex', alignItems: 'center', gap: '8px', flex: 'none', padding: '8px 10px',
          borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))',
          background: 'var(--dsw-alias-bg-module-platform, rgba(127,127,127,.06))',
        },
        switchLabel: { fontSize: '13px', fontWeight: 600, whiteSpace: 'nowrap', flex: '0 0 auto' },
        switchState: { fontSize: '13px', opacity: 0.75, flex: '1 1 auto', minWidth: 0 },
        switchOn: {
          fontSize: '12px', padding: '3px 12px', borderRadius: '999px', cursor: 'pointer', flex: 'none',
          border: '1px solid var(--dsw-alias-state-error-primary, rgba(220,80,80,.8))',
          background: 'transparent', color: 'inherit', opacity: 0.9,
        },
        switchOff: {
          fontSize: '12px', padding: '3px 12px', borderRadius: '999px', cursor: 'pointer', flex: 'none',
          border: '1px solid transparent', background: 'transparent', color: 'inherit', opacity: 0.5,
        },
        /** 自动发现已关闭时的提示条：整段索引与发现入口都没了，别让用户以为是坏了。 */
        autoOff: {
          margin: '0', padding: '8px 10px', borderRadius: '6px', fontSize: '13px', lineHeight: 1.6,
          border: '1px solid var(--dsw-alias-state-error-primary, rgba(220,80,80,.8))',
          whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        },
        /** 档位来源角标：小、圆角、虚线边，不抢档位开关的注意力。 */
        origin: {
          display: 'inline-flex', alignItems: 'center', flex: 'none',
          fontSize: '11px', lineHeight: '16px', padding: '0 7px', borderRadius: '999px',
          border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.4))',
          opacity: 0.62, whiteSpace: 'nowrap',
        },
        /**
         * 「因为总开关关掉才落到屏蔽」的那一行：用错误色边框 + 虚线，与真正写进
         * 屏蔽名单的行区分开（后者是实心语义色角标，走 originOwn）。
         */
        originAuto: {
          display: 'inline-flex', alignItems: 'center', flex: 'none',
          fontSize: '11px', lineHeight: '16px', padding: '0 7px', borderRadius: '999px',
          border: '1px dashed var(--dsw-alias-state-error-primary, rgba(220,80,80,.8))',
          color: 'var(--dsw-alias-state-error-primary, rgba(220,80,80,.8))',
          whiteSpace: 'nowrap',
        },
        /** 本工作区单独设置的那一档：给一点强调色，好和「继承」区分开。 */
        originOwn: {
          display: 'inline-flex', alignItems: 'center', flex: 'none',
          fontSize: '11px', lineHeight: '16px', padding: '0 7px', borderRadius: '999px',
          border: '1px solid var(--dsw-alias-state-business-primary, rgba(65,118,230,.9))',
          color: 'var(--dsw-alias-state-business-primary, rgba(65,118,230,.9))',
          background: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.1))',
          whiteSpace: 'nowrap',
        },
      }

      /**
       * 造一个面板组件。
       * @param mode - `global` 或 `workspace`。
       * @returns React 组件。
       */
      function createPanel(mode) {
        const isGlobal = mode === 'global'

        return function ToolDiscoveryPanel({ sessionId }) {
          const [data, setData] = React.useState(undefined)
          const [draft, setDraft] = React.useState(undefined)
          const [error, setError] = React.useState('')
          const [notice, setNotice] = React.useState('')
          const [loading, setLoading] = React.useState(false)
          const [saving, setSaving] = React.useState(false)
          const [query, setQuery] = React.useState('')
          const [collapsed, setCollapsed] = React.useState(() => new Set())
          /**
           * 「关闭自动发现」开关的草稿：`undefined` = 没动过（跟数据面走）；
           * 布尔值 = 用户点过、但还没保存。与档位草稿一起保存、一起取消。
           */
          const [autoDraft, setAutoDraft] = React.useState(undefined)
          /**
           * 当前鼠标悬停的行/分组键。只存一个字符串：
           * 值是工具名或 `g:<供应商 id>`，null 表示没悬停任何东西。
           * 用单值而不是 Map 可以保证同一时刻最多一个高亮。
           */
          const [hover, setHover] = React.useState(null)
          const alive = React.useRef(true)
          React.useEffect(() => {
            alive.current = true
            return () => { alive.current = false }
          }, [])

          /**
           * 拉一次数据。工作区面板只认当前会话：`sessionId` 由
           * `sidebar.right.pane.tab` 槽位传入；全局面板不带任何参数。
           * @returns 无。
           */
          const load = React.useCallback(async () => {
            const params = new URLSearchParams()
            if (!isGlobal && sessionId !== undefined && sessionId !== '') params.set('sessionId', sessionId)
            const suffix = params.toString() === '' ? '' : `?${params}`
            setLoading(true)
            setError('')
            try {
              const response = await fetch(`${DATA_PATH}${suffix}`, { headers: { accept: 'application/json' } })
              const body = await response.json()
              if (body?.ok !== true) throw new Error(body?.message ?? '读取工具表失败')
              if (!alive.current) return
              setData(body)
              setDraft(Object.fromEntries(body.tools.map((tool) => [tool.name, tool.bucket])))
              // 重新拉数据后开关草稿归零：数据面就是当前的生效值。
              setAutoDraft(undefined)
            } catch (failure) {
              if (alive.current) setError(failure instanceof Error ? failure.message : String(failure))
            } finally {
              if (alive.current) setLoading(false)
            }
          }, [sessionId, isGlobal])

          React.useEffect(() => { void load() }, [load])

          /**
           * 保存草稿：默认可用与屏蔽两个名单直接落盘。
           * @returns 无。
           */
          const save = async () => {
            if (draft === undefined) return
            /**
             * 自动发现处于关闭态时，本插件不参与任何工具的档位——此时界面上根本没有档位可言。
             * 保存只能**回写磁盘上的原始名单**（外加开关本身的变化），绝不能拿界面上的
             * 任何东西反推名单：工作区 blocked 只能加不能解，一次误写就是永久污染。
             */
            const dataAutoOff = data?.autoDiscover?.enabled === false
            const rawDefaults = isGlobal
              ? (data?.global?.defaultTools ?? [])
              : (data?.workspace?.default ?? [])
            const rawBlocked = isGlobal
              ? (data?.global?.blockedTools ?? [])
              : (data?.workspace?.blocked ?? [])
            const defaults = dataAutoOff
              ? [...rawDefaults]
              : Object.entries(draft).filter(([, bucket]) => bucket === 'default').map(([toolName]) => toolName)
            const blocked = dataAutoOff
              ? [...rawBlocked]
              : Object.entries(draft).filter(([, bucket]) => bucket === 'blocked').map(([toolName]) => toolName)
            const workspacePath = data?.workspacePath
            if (!isGlobal && (workspacePath === undefined || workspacePath === null || workspacePath === '')) {
              if (alive.current) setError('当前会话没有工作区目录，无法保存工作区策略。')
              return
            }
            const autoDiscover = autoDraft
            const value = isGlobal
              ? {
                  defaultTools: defaults,
                  blockedTools: blocked,
                  ...(autoDiscover === undefined ? {} : { autoDiscover }),
                }
              : {
                  default: defaults,
                  blocked,
                  ...(autoDiscover === undefined ? {} : { autoDiscover }),
                }
            setSaving(true)
            setError('')
            setNotice('')
            try {
              const response = await fetch(POLICY_PATH, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  scope: isGlobal ? 'global' : 'workspace',
                  workspacePath: isGlobal ? undefined : workspacePath,
                  value,
                }),
              })
              const body = await response.json()
              if (body?.ok !== true) throw new Error(body?.message ?? '保存失败')
              if (alive.current) setNotice(`已保存（${body.path}）。下一轮请求生效。`)
              await load()
            } catch (failure) {
              if (alive.current) setError(failure instanceof Error ? failure.message : String(failure))
            } finally {
              if (alive.current) setSaving(false)
            }
          }

          /**
           * 改一个工具的档位。
           * @param toolName - 工具名。
           * @param bucket - 目标档位。
           * @returns 无。
           */
          const setBucket = (toolName, bucket) => {
            // 自动发现关闭期间档位由开关决定（非默认可用一律按屏蔽），逐个改档没有意义。
            if (rowsLocked) return
            // 入口工具只能「默认可用 / 屏蔽」两档：点「可发现」直接忽略（Host 侧也会改写成默认）。
            if (NEVER_DISCOVERABLE.has(toolName) && bucket === 'discoverable') return
            setDraft((current) => (current === undefined ? current : { ...current, [toolName]: bucket }))
          }

          if (data === undefined) {
            return h('div', { style: S.root },
              h('p', { style: S.note }, loading ? '正在读取工具表…' : '没有读到工具表。'),
              error === '' ? null : h('p', { style: S.error, role: 'alert' }, error))
          }

          const filtered = data.tools.filter((tool) => query === '' || tool.name.toLowerCase().includes(query.toLowerCase()))
          const counters = { default: 0, discoverable: 0, blocked: 0 }
          for (const bucket of Object.values(draft ?? {})) counters[bucket] += 1
          /* 注意：关闭态下 counters 不参与展示（见标题栏计数行）——那时三档没有意义。 */

          const sourceLabel = (source) => {
            if (!source) return '其他'
            if (source.kind === 'mcp' || String(source.id).startsWith('mcp:')) {
              return source.server ? `MCP · ${source.server}` : (source.label || source.id)
            }
            if (source.id === 'core') return '内核'
            if (source.id === 'other') return '其他'
            if (source.id.startsWith('plugin:')) return source.label || source.id.slice('plugin:'.length)
            return source.label || source.id
          }
          /**
           * 取一个工具的档位来源角标。Host 侧 `originOf` 报的是「谁定了这一档」，
           * 这里把它翻成展示用的 `{ label, hint, own }`。
           * @param tool - 数据面给的工具行（带 `origin`）。
           * @returns `{ label, hint, own }` 或 `undefined`（取不到就不挂角标）。
           */
          const originOf = (tool) => {
            const origin = tool.origin
            if (typeof origin !== 'string' || origin === '') return undefined
            const meta = ORIGINS[origin]
            if (meta === undefined) return undefined
            return { ...meta, own: origin === 'workspace', auto: origin === 'auto-discover' }
          }
          /** 供应商展示顺序：与 Host 半边 VENDOR_RULES 表同序，未知供应商排后。 */
          const VENDOR_ORDER = [
            'core', 'tool-discovery', 'web', 'web-search-free', 'gitea-task-issues', 'sidebar-terminal',
            'cron', 'debug-web', 'setting-pro', 'qbittorrent', 'mcp-resources', 'cordis', 'teams',
            'subagent', 'schedule', 'goal',
          ]
          const groupRank = (id) => {
            const known = VENDOR_ORDER.indexOf(id)
            if (known >= 0) return known
            if (id.startsWith('mcp:')) return 200
            if (id === 'other') return 999
            return 500
          }
          const groups = new Map()
          for (const tool of filtered) {
            const id = tool.source?.id || 'other'
            if (!groups.has(id)) groups.set(id, { id, source: tool.source, items: [] })
            groups.get(id).items.push(tool)
          }
          const ordered = [...groups.values()].sort((a, b) => {
            const ra = groupRank(a.id)
            const rb = groupRank(b.id)
            if (ra !== rb) return ra - rb
            return sourceLabel(a.source).localeCompare(sourceLabel(b.source))
          })
          const toggleGroup = (id) => {
            setCollapsed((current) => {
              const next = new Set(current)
              if (next.has(id)) next.delete(id)
              else next.add(id)
              return next
            })
          }
          /**
           * 顶部「全部收起 / 全部展开」只作用于当前可见（过滤后）的分组：
           * 只要还有一个可见分组是展开的，按钮就是「全部收起」；全部收起后才变「全部展开」。
           * 收起时合并进已有 collapsed，避免把被过滤掉的分组的折叠状态冲掉。
           */
          const allCollapsed = ordered.length > 0 && ordered.every((group) => collapsed.has(group.id))
          const toggleAllGroups = () => {
            if (allCollapsed) {
              setCollapsed(new Set())
            } else {
              setCollapsed((current) => new Set([...current, ...ordered.map((group) => group.id)]))
            }
          }

          /**
           * 给一个供应商整组设档。
           * @param group - 当前供应商分组。
           * @param bucket - 目标档位。
           * @returns 无。
           */
          const setBucketForGroup = (group, bucket) => {
            if (rowsLocked) return
            setDraft((current) => {
              if (current === undefined) return current
              const next = { ...current }
              // 入口工具只能默认可用 / 屏蔽：整组设「可发现」时把它们跳过（否则落到死档）。
              for (const tool of group.items) {
                if (NEVER_DISCOVERABLE.has(tool.name) && bucket === 'discoverable') continue
                next[tool.name] = bucket
              }
              return next
            })
          }

          /**
           * 整组档位一致时返回那个档位 id，否则 undefined（混档 / 空组不挂提示）。
           *
           * 按草稿算而非 `tool.bucket`：草稿含用户点开关但还没保存的改动，
           * 这样整组设档或逐个改档后，分组头的提示会立刻跟着变，所见即所得。
           *
           * @param group - 当前供应商分组。
           * @returns 档位 id 或 undefined。
           */
          const uniformBucketOf = (group) => {
            if (group.items.length === 0) return undefined
            const first = draft?.[group.items[0].name] ?? group.items[0].bucket
            for (const tool of group.items) {
              if ((draft?.[tool.name] ?? tool.bucket) !== first) return undefined
            }
            return first
          }

          /**
           * 「关闭自动发现」的生效值：草稿优先，其次数据面。数据面缺这个字段
           * （老版本 Host）时按「开着」处理，不会因为面板比 Host 新而误报关闭。
           */
          const autoOff = (autoDraft ?? data.autoDiscover?.enabled ?? true) === false
          /**
           * 行内档位是否可编辑：**按数据面（磁盘上的生效状态）判**，不跟草稿。
           *
           * 磁盘上已经是「关」时，列表里的屏蔽是开关合成的、不是用户写的；这时逐个改档
           * 没有意义（保存也只会回写原始名单）。用户刚把开关拨到「开」但还没保存时同理——
           * 得先保存、重新拉到开着的数据面，档位才恢复可编辑。
           */
          const rowsLocked = data.autoDiscover?.enabled === false
          /** 关掉时这行要说明是谁关的：本工作区单独关的，还是跟着全局底关的。 */
          const autoOriginText = autoOff
            ? (data.autoDiscover?.origin === 'workspace' ? '本工作区关闭' : '跟随全局设置关闭')
            : ''

          return h('div', { style: S.root },
            h('div', { style: S.head },
              h('h3', { style: S.title }, isGlobal ? '工具自动发现' : '工具发现·工作区'),
              autoOff ? h('span', { style: S.pinned, title: AUTO_DISCOVER_HINT }, '自动发现已关闭') : null,
              h('span', { style: S.counts },
                autoOff
                  ? `共 ${data.counts.total} · 本插件已不参与档位（全部完整进声明）`
                  : `共 ${data.counts.total} · 默认可用 ${counters.default} · 可发现 ${counters.discoverable} · 屏蔽 ${counters.blocked}`),
              h('span', { style: S.spacer }),
              h('button', {
                style: S.button,
                type: 'button',
                disabled: ordered.length === 0,
                title: allCollapsed ? '展开当前所有可见分组' : '收起当前所有可见分组',
                'aria-label': allCollapsed ? '展开所有分组' : '收起所有分组',
                onClick: toggleAllGroups,
              }, allCollapsed ? '全部展开' : '全部收起'),
              h('button', { style: S.button, type: 'button', disabled: loading, onClick: () => void load() }, '刷新'),
              h('button', { style: S.buttonPrimary, type: 'button', disabled: saving, onClick: () => void save() }, saving ? '保存中…' : '保存')),
            // 「关闭自动发现」总开关：常驻在标题栏下。关掉后整套按需发现停用，
            // 保存后下一轮请求生效（与档位名单一起落盘）。
            h('div', { style: S.switchRow },
              h('span', { style: S.switchLabel }, '关闭自动发现'),
              h('span', { style: S.switchState, title: AUTO_DISCOVER_HINT },
                autoOff
                  ? `已关闭（${autoOriginText}）：本插件整体退出，工具全部完整进声明，仅入口工具消失`
                  : '开启中：可发现工具在提示词索引里留一行，调 tool_discovery 激活'),
              h('button', {
                type: 'button',
                style: autoOff ? S.switchOn : S.switchOff,
                title: AUTO_DISCOVER_HINT,
                'aria-label': `切换关闭自动发现（当前${autoOff ? '已关闭' : '开启'}）`,
                // 草稿存的是「开启」语义：当前是关的就写 true，当前开的写 false。
                onClick: () => setAutoDraft(autoOff),
              }, autoOff ? '已关闭' : '已开启')),
            // 注入消耗（粗估）：让用户一眼看到这套索引大概占多少上下文。
            // 数据面没这个字段（老 Host）时不渲染，避免面板比 Host 新时报错。
            data.injection === undefined
              ? null
              : h('p', { style: S.cost, title: INJECTION_COST_HINT },
                data.injection.available === false
                  ? '注入消耗：当前没有可发现工具，提示词里不注入索引。'
                  : `注入消耗（粗估）：提示词段落 ${formatChars(data.injection.section?.chars ?? 0)} · ≈${formatTokens(data.injection.section?.approxTokens ?? 0)} tokens`
                    + (data.injection.truncated === true
                      ? `（已按 indexBudgetChars 截断，只列 ${data.injection.section?.tools ?? 0}/${data.injection.tools ?? 0} 个）`
                      : '')
                    + ` + 注入正文 ${formatChars(data.injection.message?.chars ?? 0)} · ≈${formatTokens(data.injection.message?.approxTokens ?? 0)} tokens`
                    + `；合计 ≈${formatTokens(data.injection.totalApproxTokens ?? 0)} tokens/轮。`
                    + `完整清单（${data.injection.guiList?.tools ?? 0} 个名字）只放在 source 字段里供这里查看，不进模型上下文`),
            autoOff
              ? h('p', { style: S.autoOff, role: 'status' },
                '自动发现已关闭：本插件整体退出，等价于没装它——所有已注册工具都完整进声明'
                + '（含你此前屏蔽过的名字，关闭期间本插件不再收窄任何工具），'
                + '提示词里也不再有可发现工具索引；只有 tool_discovery 自己随之消失。'
                // 下面这句说的是**列表此刻的形态**，所以要跟 rowsLocked（数据面）而不是 autoOff
                // （草稿）对齐：只拨开关还没保存时列表照旧可编辑，别在提示条里先把它说死。
                + (rowsLocked
                  ? '下面的列表仅作参考，不再显示档位，也不可编辑。保存后下一轮请求生效。'
                  : '保存后下面的列表会切到「未参与」形态，下一轮请求随之生效。'))
              : null,
            h('p', { style: S.note }, isGlobal
              ? '这里的名单是所有工作区的底；工作区只能在此基础上追加屏蔽，不能解屏蔽。'
              : `只管理当前会话所在工作区。当前目标：${data.workspacePath ?? '（未选择）'}。`
                + '每行右侧角标（及分组头的「本工作区 N」）说明这一档的来源：'
                + '「本工作区」= 这份工作区策略单独设的，「继承全局」= 跟随全局策略（这里没动过）。'),
            h('div', { style: S.toolbar },
              h('input', {
                style: S.input,
                placeholder: '按工具名过滤…',
                value: query,
                onChange: (event) => setQuery(event.target.value),
              })),
            error === '' ? null : h('p', { style: S.error, role: 'alert' }, error),
            notice === '' ? null : h('p', { style: S.ok }, notice),
            h('div', { style: S.list },
              ordered.flatMap((group) => {
                const isCollapsed = collapsed.has(group.id)
                const groupKey = 'g:' + group.id
                const headHover = hover === groupKey
                /**
                 * 整组同一档时，在分组头挂一枚提示药丸（如「全部默认可用」）；
                 * 混档或空组不挂——没有「一致的档位」可说。文案取档位的展示名，
                 * 与行内三档开关保持同一套措辞。
                 */
                // 关闭态下本插件不参与，分组头也不能再报「本组全部为某一档」——
                // 那时档位是插件退出后宿主原本的样子，不是本插件算出来的。
                const uniformBucket = rowsLocked ? undefined : uniformBucketOf(group)
                const uniformLabel = uniformBucket === undefined
                  ? undefined
                  : BUCKETS.find((bucket) => bucket.id === uniformBucket)?.label
                const statePill = uniformLabel === undefined ? null : h('span', {
                  key: 'gstate:' + group.id,
                  style: { ...S.groupState, ...GROUP_STATE_STYLE[uniformBucket] },
                  title: `本组 ${group.items.length} 个工具全部为「${uniformLabel}」档`,
                  'aria-label': `分组状态：全部${uniformLabel}`,
                }, `全部${uniformLabel}`)
                /**
                 * 「本工作区」提示也挂到分组头：显示本组有几个工具的档位是当前工作区
                 * 策略单独设定的（读 Host 的 `origin`）。全局面板不挂——那里没有
                 * 「本工作区」这回事，与行内来源角标保持一致。
                 */
                const workspaceCount = rowsLocked
                  ? 0
                  : group.items.filter((tool) => tool.origin === 'workspace').length
                const groupOriginPill = isGlobal || workspaceCount === 0 ? null : h('span', {
                  key: 'gorigin:' + group.id,
                  style: S.originOwn,
                  title: `本组有 ${workspaceCount} 个工具由当前工作区策略单独设定`,
                  'aria-label': `分组来源：本工作区 ${workspaceCount}`,
                }, `本工作区 ${workspaceCount}`)
                const groupHead = h('div', {
                  key: groupKey,
                  style: headHover ? S.groupHeadHover : S.groupHead,
                  onClick: () => toggleGroup(group.id),
                  onMouseEnter: () => setHover(groupKey),
                  onMouseLeave: () => setHover((current) => (current === groupKey ? null : current)),
                  role: 'button',
                  'aria-expanded': !isCollapsed,
                },
                h('span', { style: { ...S.chevron, transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' } }, '▾'),
                h('span', { style: S.groupLabel }, sourceLabel(group.source)),
                h('span', { style: S.groupCount }, group.items.length),
                statePill,
                groupOriginPill,
                h('span', { style: S.spacer }),
                // 关闭态下整组设档按钮整排不渲染：插件不参与，没有「档」可设。
                rowsLocked
                  ? h('span', { style: S.pinned, title: AUTO_OFF_BADGE_HINT }, AUTO_OFF_BADGE)
                  : h('span', { style: { display: 'inline-flex', gap: '4px' } },
                    BUCKETS.map((bucket) => h('button', {
                      key: bucket.id,
                      type: 'button',
                      style: S.quick,
                      title: `${bucket.hint}（点此把本组全部工具设为「${bucket.label}」）`,
                      'aria-label': `把本供应商全部工具设为${bucket.label}`,
                      onClick: (event) => {
                        event.stopPropagation()
                        setBucketForGroup(group, bucket.id)
                      },
                    }, `全部设为${bucket.label}`))))
                const rows = isCollapsed ? [] : group.items.map((tool) => {
                  // 每个工具算一次来源角标，别在 JSX 里重复调用。
                  const origin = originOf(tool)
                  const isHover = hover === tool.name
                  return h('div', {
                    key: tool.name,
                    style: isHover ? S.rowHover : S.row,
                    onMouseEnter: () => setHover(tool.name),
                    onMouseLeave: () => setHover((current) => (current === tool.name ? null : current)),
                  },
                    h('span', { style: S.name, title: tool.name }, tool.name),
                    h('span', { style: S.summary, title: tool.summary }, tool.summary),
                    // 磁盘上已关闭时，本插件**不再处理**任何工具（等价于没装它）：
                    // 这时不能再画三档开关——那仍然是在「按插件的方式描述工具」，
                    // 而关闭态下工具就是原样全量进声明，没有档位可言。
                    // 只挂一枚「未参与」，点击无效、tooltip 讲清为什么。
                    rowsLocked
                      ? h('span', { style: S.pinned, title: AUTO_OFF_BADGE_HINT }, AUTO_OFF_BADGE)
                      // 入口工具（tool_discovery）不渲染「可发现」那一档：它一旦不进声明，
                      // 模型就没有任何入口去激活别的工具，可发现对它等于调不到的死档。
                      // 其余两档（默认可用 / 屏蔽）照常可选，旁边挂一枚说明。
                      : (NEVER_DISCOVERABLE.has(tool.name)
                      ? h('span', { style: S.seg },
                        BUCKETS.filter((bucket) => bucket.id !== 'discoverable').map((bucket) => h('button', {
                          key: bucket.id,
                          type: 'button',
                          disabled: rowsLocked,
                          title: rowsLocked ? AUTO_DISCOVER_HINT : bucket.hint,
                          'aria-label': `${tool.name} 设为${bucket.label}：${bucket.hint}`,
                          style: (draft?.[tool.name] ?? tool.bucket) === bucket.id ? S.segOn : S.segOff,
                          onClick: () => setBucket(tool.name, bucket.id),
                        }, bucket.label)),
                        h('span', { style: S.pinned, title: ENTRY_HINT }, '入口'))
                      : h('span', { style: S.seg },
                        BUCKETS.map((bucket) => h('button', {
                          key: bucket.id,
                          type: 'button',
                          disabled: rowsLocked,
                          title: rowsLocked ? AUTO_DISCOVER_HINT : bucket.hint,
                          'aria-label': `${tool.name} 设为${bucket.label}：${bucket.hint}`,
                          style: (draft?.[tool.name] ?? tool.bucket) === bucket.id ? S.segOn : S.segOff,
                          onClick: () => setBucket(tool.name, bucket.id),
                        }, bucket.label)))),
                    // 档位来源角标：工作区面板才显示（全局面板里没有「继承」这回事）。
                    // 关闭态下直通的行（`none`）不挂角标——插件没参与，说「继承全局」是错的；
                    // 只有入口工具那枚 `auto-discover` 保留，用来说明它是随插件退出摘掉的。
                    isGlobal || origin === undefined || (rowsLocked && origin.auto !== true) ? null : h('span', {
                      style: origin.own ? S.originOwn : (origin.auto ? S.originAuto : S.origin),
                      title: origin.hint,
                      'aria-label': `档位来源：${origin.label}`,
                    }, origin.label))
                })
                return [groupHead, ...rows]
              }),
              filtered.length === 0 ? h('p', { style: S.note }, '没有匹配的工具。') : null))
        }
      }

      /**
       * 指南卡片图标。
       * @returns React 元素。
       */
      function GuideIcon() {
        return h('svg', { width: 20, height: 20, viewBox: '0 0 18 18', fill: 'none', 'aria-hidden': 'true' },
          h('rect', { x: 2.5, y: 3.5, width: 13, height: 11, rx: 2, stroke: 'currentColor', strokeWidth: 1.3 }),
          h('path', { d: 'M5.5 7.5h7M5.5 10.5h4.5', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }))
      }

      /** 左侧栏全局面板图标。 */
      function GlobalIcon({ size }) {
        return h('svg', {
          width: size ?? 18,
          height: size ?? 18,
          viewBox: '0 0 18 18',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '1.4',
          strokeLinecap: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
          h('circle', { cx: 9, cy: 9, r: 6.5 }),
          h('path', { d: 'M9 2.5v13M2.5 9h13' }))
      }

      return {
        name: 'tool-discovery',
        inject: ['slots', 'sidebarRightTabs'],
        /**
         * 注册全局面板（左侧栏）与工作区页签（右侧栏）。
         * @param ctx - 浏览器端插件上下文。
         * @returns 无。
         */
        apply(ctx) {
          const GlobalPanel = createPanel('global')
          const WorkspacePanel = createPanel('workspace')

          function GlobalPanelSlot() {
            return h(GlobalPanel)
          }

          /** 右侧栏页签正文：`sidebar.right.pane.tab` 槽位会把当前会话 id 作为 prop 传进来。 */
          function WorkspacePanelSlot(props) {
            return h(WorkspacePanel, { sessionId: props?.sessionId })
          }

          // 全局管理：左侧栏面板（类似 gitea 的全局看板）
          ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: TAB_GLOBAL,
          }, GlobalPanelSlot)), 'tool-discovery: global main')
          ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: TAB_GLOBAL,
            order: 30,
            label: () => '工具自动发现',
          }, GlobalIcon)), 'tool-discovery: global sidebar icon')

          // 工作区管理：右侧栏页签
          ctx.effect(() => ctx.sidebarRightTabs.register({
            id: TAB_WORKSPACE,
            kind: TAB_WORKSPACE,
            priority: 'builtin',
            title: () => '工具发现·工作区',
            guide: [{
              id: `${TAB_WORKSPACE}-guide`,
              order: 31,
              title: () => '工具发现·工作区',
              description: () => '管理当前工作区的默认可用与屏蔽',
              icon: GuideIcon,
            }],
          }), 'tool-discovery: workspace tab')
          ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab',
            key: TAB_WORKSPACE,
          }, WorkspacePanelSlot)), 'tool-discovery: workspace panel')
        },
      }
    },
  })
})()
