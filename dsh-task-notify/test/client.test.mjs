import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const clientSource = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const PLUGIN_ID = 'dsh-task-notify'

function createNotificationClass(options = {}) {
  const state = {
    permission: options.permission ?? 'granted',
    failConstruct: options.failConstruct ?? false,
    requests: 0,
  }
  const instances = []
  class FakeNotification {
    static get permission() { return state.permission }
    static requestPermission() {
      state.requests += 1
      if (options.requestPermission !== undefined) return options.requestPermission(state)
      return Promise.resolve(state.permission)
    }
    constructor(title, notificationOptions) {
      if (state.failConstruct) throw new Error('notification construction failed')
      this.title = title
      this.options = notificationOptions
      this.closed = false
      this.onclick = null
      this.onerror = null
      instances.push(this)
    }
    close() { this.closed = true }
  }
  FakeNotification.instances = instances
  FakeNotification.state = state
  return FakeNotification
}

function createReact() {
  return {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot()
    },
  }
}

function createFakeTimers() {
  let now = 0
  let nextId = 1
  const pending = new Map()
  return {
    setTimeout(callback, delay) {
      const id = nextId++
      pending.set(id, { at: now + delay, callback })
      return id
    },
    clearTimeout(id) { pending.delete(id) },
    tick(ms) {
      now += ms
      for (const [id, timer] of [...pending]) {
        if (timer.at > now) continue
        pending.delete(id)
        timer.callback()
      }
    },
    get size() { return pending.size },
  }
}

function loadPlugin(Notification, options = {}) {
  let registration
  const warnings = []
  const requested = []
  let focusCalls = 0
  const react = options.react ?? createReact()
  const timers = options.timers
  const window = {
    __ModuleLoader__: {
      load(definition) { registration = definition },
    },
    focus() { focusCalls += 1 },
    dshDesktop: options.dshDesktop,
  }
  const sandbox = {
    window,
    Notification,
    console: { warn: (...args) => { warnings.push(args.map(String).join(' ')) } },
    setTimeout: timers?.setTimeout,
    clearTimeout: timers?.clearTimeout,
    document: options.document,
    navigator: options.navigator,
  }
  vm.runInNewContext(clientSource, sandbox, { filename: 'dsh-task-notify/lib/client.js' })
  assert.equal(registration.id, PLUGIN_ID)
  const plugin = registration.factory((id) => {
    requested.push(id)
    if (id === 'react') return react
    throw new Error(`unexpected browser module ${id}`)
  })
  return {
    plugin,
    warnings,
    requested,
    get focusCalls() { return focusCalls },
    setFocus(focus) { window.focus = focus },
  }
}

function row(id, overrides = {}) {
  return {
    id,
    title: `任务 ${id}`,
    displayTitle: `任务 ${id}`,
    running: false,
    ...overrides,
  }
}

function makeList(rows, fallbackRows = {}) {
  return {
    ids: rows.map(item => item.id),
    byId: Object.fromEntries([...rows, ...Object.values(fallbackRows)].map(item => [item.id, item])),
    phase: 'ready',
  }
}

function createHarness({ initialRows = [], active = 'zh', workspace } = {}) {
  const localeDictionaries = new Map()
  const listeners = new Set()
  const disposers = []
  const slotRegistrations = []
  let list = makeList(initialRows)
  let activeLocale = active
  const ctx = {
    effect(callback, label) {
      const dispose = callback()
      disposers.push({ label, dispose })
      return dispose
    },
    locale: {
      register(namespace, dictionaries) {
        localeDictionaries.set(namespace, dictionaries)
        return () => { localeDictionaries.delete(namespace) }
      },
      bind(namespace) {
        return (key, params) => {
          const dictionaries = localeDictionaries.get(namespace)
          const dictionary = dictionaries?.[activeLocale] ?? dictionaries?.en
          let text = dictionary?.[key] ?? key
          if (params !== undefined) {
            text = text.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match)
          }
          return text
        }
      },
      getSnapshot() { return { active: activeLocale } },
    },
    sessions: {
      list: {
        getSnapshot: () => list,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      },
    },
    get(name) { return name === 'uiWorkspace' ? workspace : undefined },
    slots: {
      inject(name, callback) {
        const dispose = callback()
        if (typeof dispose === 'function') {
          disposers.push({ label: `slot ${name}`, dispose })
        }
        return dispose
      },
      register(options, component) {
        const record = { options, component, active: true }
        slotRegistrations.push(record)
        return () => { record.active = false }
      },
    },
  }
  return {
    ctx,
    localeDictionaries,
    disposers,
    listeners,
    slotRegistrations,
    emit(rows, { fallbackRows = {} } = {}) {
      list = makeList(rows, fallbackRows)
      for (const listener of [...listeners]) listener()
    },
    setLocale(locale) { activeLocale = locale },
    dispose() {
      for (const { dispose } of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
      disposers.length = 0
    },
  }
}

function createDocument({ visibilityState = 'visible', focused = true } = {}) {
  return {
    visibilityState,
    hasFocus: () => focused,
  }
}

function collectElements(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, predicate, found)
    return found
  }
  if (predicate(node)) found.push(node)
  for (const child of node.children ?? []) collectElements(child, predicate, found)
  return found
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return (node.children ?? []).map(textOf).join(' ')
}

function renderToasts(harness) {
  const registration = harness.slotRegistrations.find(
    item => item.active && item.options.name === 'shell.overlay',
  )
  assert.ok(registration, 'the in-app fallback stack must be registered on shell.overlay')
  const tree = registration.component({})
  const cards = collectElements(tree, node => node.props?.['data-dsh-task-notify-fallback'] !== undefined)
  return { tree, cards }
}

test('registers its dictionaries, seeds the baseline silently, and cleans up on dispose', () => {
  const Notification = createNotificationClass()
  const { plugin, warnings } = loadPlugin(Notification)
  const harness = createHarness({ initialRows: [row('idle')] })

  plugin.apply(harness.ctx)

  assert.deepEqual([...plugin.inject], ['sessions', 'locale', 'slots'])
  assert.equal(harness.listeners.size, 1)
  assert.equal(harness.slotRegistrations.length, 1)
  assert.equal(harness.slotRegistrations[0].options.name, 'shell.overlay')
  assert.equal(harness.slotRegistrations[0].options.id, 'dsh-task-notify-fallback')
  assert.equal(harness.slotRegistrations[0].options.order, 100)
  assert.equal(harness.slotRegistrations[0].active, true)
  assert.equal(typeof harness.slotRegistrations[0].component, 'function')
  assert.equal(harness.localeDictionaries.get('taskNotify').zh.title, '任务已结束')
  assert.equal(harness.localeDictionaries.get('taskNotify').en.title, 'Task finished')
  assert.equal(Notification.instances.length, 0, 'existing idle sessions must not notify at load')

  harness.emit([row('idle')])
  assert.equal(Notification.instances.length, 0)
  assert.deepEqual(warnings, [])

  harness.dispose()
  assert.equal(harness.listeners.size, 0)
  assert.equal(harness.localeDictionaries.size, 0)
  assert.equal(harness.slotRegistrations[0].active, false)
})

test('notifies exactly once per running-to-idle transition', () => {
  const Notification = createNotificationClass()
  const { plugin, warnings } = loadPlugin(Notification)
  const harness = createHarness({
    initialRows: [row('s1', { title: '修复登录问题', running: true })],
  })
  plugin.apply(harness.ctx)
  assert.equal(Notification.instances.length, 0)

  harness.emit([row('s1', { title: '修复登录问题', running: false })])
  assert.equal(Notification.instances.length, 1)
  assert.equal(Notification.instances[0].title, '任务已结束')
  assert.deepEqual({ ...Notification.instances[0].options }, {
    body: '修复登录问题',
    silent: false,
  })

  harness.emit([row('s1', { title: '修复登录问题', running: false })])
  harness.emit([row('s1', { title: '修复登录问题（新标题）', running: false })])
  assert.equal(Notification.instances.length, 1, 'remaining idle must not repeat the alert')

  harness.emit([row('s1', { title: '修复登录问题（新标题）', running: true })])
  assert.equal(Notification.instances.length, 1)
  harness.emit([row('s1', { title: '修复登录问题（新标题）', running: false })])
  assert.equal(Notification.instances.length, 2)
  assert.equal(Notification.instances[1].options.body, '修复登录问题（新标题）')
  assert.deepEqual(warnings, [])
})

test('tracks tasks that start later and falls back to displayTitle and the untitled label', () => {
  const Notification = createNotificationClass()
  const { plugin } = loadPlugin(Notification)
  const harness = createHarness()
  plugin.apply(harness.ctx)

  harness.emit([row('new', { title: undefined, displayTitle: 'D:\\projects\\demo', running: true })])
  assert.equal(Notification.instances.length, 0)
  harness.emit([row('new', { title: '   ', displayTitle: ' D:\\projects\\demo ', running: false })])
  assert.equal(Notification.instances.length, 1)
  assert.equal(Notification.instances[0].options.body, 'D:\\projects\\demo')

  harness.emit([row('untitled', { title: undefined, displayTitle: '  ', running: true })])
  harness.emit([row('untitled', { title: undefined, displayTitle: '', running: false })])
  assert.equal(Notification.instances.length, 2)
  assert.equal(Notification.instances[1].options.body, '未命名任务')
})

test('ignores subagent turns and rows outside the Host list, while side sessions still notify', () => {
  const Notification = createNotificationClass()
  const { plugin } = loadPlugin(Notification)
  const initial = [
    row('main', { title: '主任务', running: true }),
    row('helper', { title: '子代理', running: true, origin: 'subagent' }),
    row('side', { title: '旁支会话', running: true, origin: 'side' }),
  ]
  const harness = createHarness({ initialRows: initial })
  plugin.apply(harness.ctx)

  harness.emit([
    row('main', { title: '主任务', running: true }),
    row('helper', { title: '子代理', running: false, origin: 'subagent' }),
    row('side', { title: '旁支会话', running: false, origin: 'side' }),
  ], {
    fallbackRows: { ghost: row('ghost', { title: '未列出的行', running: false }) },
  })
  assert.equal(Notification.instances.length, 1)
  assert.equal(Notification.instances[0].options.body, '旁支会话')

  harness.emit([
    row('main', { title: '主任务', running: false }),
    row('helper', { title: '子代理', running: false, origin: 'subagent' }),
    row('side', { title: '旁支会话', running: false, origin: 'side' }),
  ], {
    fallbackRows: { ghost: row('ghost', { title: '未列出的行', running: false }) },
  })
  assert.equal(Notification.instances.length, 2)
  assert.deepEqual(Notification.instances.map(item => item.options.body), ['旁支会话', '主任务'])
})

test('notifies for every session that completes in the same update', () => {
  const Notification = createNotificationClass()
  const { plugin } = loadPlugin(Notification)
  const harness = createHarness({
    initialRows: [
      row('a', { title: 'A', running: true }),
      row('b', { title: 'B', running: true }),
      row('c', { title: 'C', running: true }),
    ],
  })
  plugin.apply(harness.ctx)

  harness.emit([
    row('a', { title: 'A', running: false }),
    row('b', { title: 'B', running: false }),
    row('c', { title: 'C', running: true }),
  ])
  assert.deepEqual(Notification.instances.map(item => item.options.body), ['A', 'B'])
})

test('clears running state when a session leaves the list or turns into a subagent', () => {
  const Notification = createNotificationClass()
  const { plugin } = loadPlugin(Notification)
  const harness = createHarness({
    initialRows: [
      row('leaving', { title: '离开列表', running: true }),
      row('demoted', { title: '转为子代理', running: true }),
    ],
  })
  plugin.apply(harness.ctx)

  harness.emit([])
  harness.emit([row('leaving', { title: '离开列表', running: false })])
  harness.emit([row('demoted', { title: '转为子代理', running: false, origin: 'subagent' })])
  assert.equal(Notification.instances.length, 0)

  harness.emit([row('leaving', { title: '离开列表', running: true })])
  harness.emit([row('leaving', { title: '离开列表', running: false })])
  assert.equal(Notification.instances.length, 1)
  assert.equal(Notification.instances[0].options.body, '离开列表')
})

test('uses the active interface locale at completion time and falls back to English', () => {
  const Notification = createNotificationClass()
  const { plugin } = loadPlugin(Notification)
  const harness = createHarness({
    active: 'en',
    initialRows: [row('s1', { title: 'Fix login', running: true })],
  })
  plugin.apply(harness.ctx)

  harness.emit([row('s1', { title: 'Fix login', running: false })])
  assert.equal(Notification.instances[0].title, 'Task finished')
  assert.equal(Notification.instances[0].options.body, 'Fix login')

  harness.setLocale('zh')
  harness.emit([row('s1', { title: '修复登录', running: true })])
  harness.emit([row('s1', { title: '修复登录', running: false })])
  assert.equal(Notification.instances[1].title, '任务已结束')
  assert.equal(Notification.instances[1].options.body, '修复登录')

  harness.setLocale('ja')
  harness.emit([row('s1', { title: undefined, displayTitle: '', running: true })])
  harness.emit([row('s1', { title: undefined, displayTitle: '', running: false })])
  assert.equal(Notification.instances[2].title, 'Task finished')
  assert.equal(Notification.instances[2].options.body, 'Untitled task')
})

test('clicking the notification focuses the window, opens the session, and closes it', () => {
  const Notification = createNotificationClass()
  const loaded = loadPlugin(Notification)
  const calls = []
  const workspace = {
    openSession(sessionId) { calls.push(['openSession', sessionId]) },
  }
  const harness = createHarness({
    workspace,
    initialRows: [row('s/42', { title: '导出报表', running: true })],
  })
  loaded.plugin.apply(harness.ctx)
  harness.emit([row('s/42', { title: '导出报表', running: false })])

  const notification = Notification.instances[0]
  assert.equal(typeof notification.onclick, 'function')
  notification.onclick()
  assert.deepEqual(calls, [['openSession', 's/42']])
  assert.equal(loaded.focusCalls, 1)
  assert.equal(notification.closed, true)
  assert.deepEqual(loaded.warnings, [])
})

test('notification clicks and display errors never throw into session updates', () => {
  const Notification = createNotificationClass()
  const { plugin, warnings, setFocus } = loadPlugin(Notification)
  setFocus(() => { throw new Error('focus refused') })
  const harness = createHarness({
    workspace: { openSession() { throw new Error('session unavailable') } },
    initialRows: [row('s1', { running: true })],
  })
  plugin.apply(harness.ctx)
  harness.emit([row('s1', { running: false })])

  const notification = Notification.instances[0]
  notification.onerror({ error: new Error('display refused') })
  assert.doesNotThrow(() => notification.onclick())
  assert.equal(notification.closed, true)
  assert.deepEqual(warnings.length, 3)
  assert.match(warnings[0], /system notification failed to display/)
  assert.match(warnings[1], /window could not be focused/)
  assert.match(warnings[2], /session could not be opened/)
})

test('denied permission shows an in-app fallback in the bottom-right with task details', () => {
  const Notification = createNotificationClass({ permission: 'denied' })
  const { plugin, warnings } = loadPlugin(Notification)
  const harness = createHarness({
    initialRows: [row('s1', { title: '生成周报', running: true })],
  })
  plugin.apply(harness.ctx)

  assert.doesNotThrow(() => harness.emit([row('s1', { title: '生成周报', running: false })]))
  assert.equal(Notification.instances.length, 0)
  assert.equal(Notification.state.requests, 0)
  assert.match(warnings[0], /unavailable or disabled/)
  assert.match(warnings[0], /Showing an in-app notice instead/)

  const { tree, cards } = renderToasts(harness)
  assert.equal(cards.length, 1)
  const text = textOf(tree)
  for (const expected of ['任务已结束', '生成周报', '系统通知不可用，已改为应用内提醒', '打开会话', '关闭']) {
    assert.ok(text.includes(expected), `in-app notice should include ${expected}`)
  }
  const layer = collectElements(tree, node => node.props?.['data-dsh-task-notify-layer'] !== undefined)[0]
  assert.equal(layer.props.style.position, 'fixed')
  assert.equal(layer.props.style.right, '24px')
  assert.equal(layer.props.style.bottom, '24px')
  const liveRegion = collectElements(cards[0], node => node.props?.role === 'status')
  assert.equal(liveRegion.length, 1)
  assert.ok(textOf(liveRegion[0]).includes('系统通知不可用，已改为应用内提醒'))
  assert.match(cards[0].props.style.background, /^var\(--dsw-alias-/)
  assert.match(cards[0].props.style.color, /^var\(--dsw-alias-/)
  assert.match(cards[0].props.style.border, /var\(--dsw-alias-/)
  harness.dispose()
})

test('requests permission when undecided, then shows the notification once granted', async () => {
  let Notification
  Notification = createNotificationClass({
    permission: 'default',
    requestPermission(state) {
      state.permission = 'granted'
      return Promise.resolve('granted')
    },
  })
  const { plugin, warnings } = loadPlugin(Notification)
  const harness = createHarness({ initialRows: [row('s1', { title: '生成周报', running: true })] })
  plugin.apply(harness.ctx)

  harness.emit([row('s1', { title: '生成周报', running: false })])
  assert.equal(Notification.instances.length, 0)
  assert.equal(Notification.state.requests, 1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(Notification.instances.length, 1)
  assert.equal(Notification.instances[0].options.body, '生成周报')

  harness.emit([row('s1', { title: '生成周报', running: true })])
  harness.emit([row('s1', { title: '生成周报', running: false })])
  assert.equal(Notification.instances.length, 2)
  assert.equal(Notification.state.requests, 1, 'granted permission is not requested again')
  assert.deepEqual(warnings, [])
})

test('refused or failing permission requests leave the task update intact', async () => {
  const refused = createNotificationClass({
    permission: 'default',
    requestPermission: () => Promise.resolve('denied'),
  })
  const first = loadPlugin(refused)
  const firstHarness = createHarness({ initialRows: [row('s1', { running: true })] })
  first.plugin.apply(firstHarness.ctx)
  firstHarness.emit([row('s1', { running: false })])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(refused.instances.length, 0)
  assert.match(first.warnings[0], /permission was not granted/)
  assert.equal(renderToasts(firstHarness).cards.length, 1)
  firstHarness.dispose()

  const failing = createNotificationClass({
    permission: 'default',
    requestPermission: () => { throw new Error('request blocked') },
  })
  const second = loadPlugin(failing)
  const secondHarness = createHarness({ initialRows: [row('s2', { running: true })] })
  second.plugin.apply(secondHarness.ctx)
  assert.doesNotThrow(() => secondHarness.emit([row('s2', { running: false })]))
  assert.equal(failing.instances.length, 0)
  assert.match(second.warnings[0], /permission could not be requested/)
  assert.equal(renderToasts(secondHarness).cards.length, 1)
  secondHarness.dispose()
})

test('shows an in-app reminder instead of relying on a system banner when the window is foreground', () => {
  const Notification = createNotificationClass({ permission: 'default' })
  const timers = createFakeTimers()
  const loaded = loadPlugin(Notification, {
    document: createDocument({ visibilityState: 'visible', focused: true }),
    navigator: { platform: 'MacIntel' },
    timers,
  })
  const harness = createHarness({
    initialRows: [row('s1', { title: '生成周报', running: true })],
  })
  loaded.plugin.apply(harness.ctx)

  harness.emit([row('s1', { title: '生成周报', running: false })])
  assert.equal(Notification.instances.length, 0, 'foreground completion does not rely on the OS banner')
  assert.equal(Notification.state.requests, 0, 'no notification permission is needed for an in-app reminder')
  assert.deepEqual(loaded.warnings, [])

  const { tree, cards } = renderToasts(harness)
  assert.equal(cards.length, 1)
  const text = textOf(tree)
  for (const expected of ['任务已结束', '生成周报', '打开会话', '关闭']) {
    assert.ok(text.includes(expected), `in-app notice should include ${expected}`)
  }
  assert.equal(text.includes('系统通知不可用'), false, 'a foreground reminder is not a failure fallback')

  timers.tick(8000)
  assert.equal(renderToasts(harness).cards.length, 0)
  harness.dispose()
})

test('re-checks window foreground state per completion and uses system notifications while blurred or hidden', () => {
  const Notification = createNotificationClass()
  const timers = createFakeTimers()
  let visibilityState = 'visible'
  let focused = false
  const loaded = loadPlugin(Notification, {
    document: {
      get visibilityState() { return visibilityState },
      hasFocus: () => focused,
    },
    navigator: { platform: 'MacIntel' },
    timers,
  })
  const harness = createHarness({
    initialRows: [row('s1', { title: '构建项目', running: true })],
  })
  loaded.plugin.apply(harness.ctx)

  harness.emit([row('s1', { title: '构建项目', running: false })])
  assert.equal(Notification.instances.length, 1, 'a blurred page uses the system notification')
  assert.equal(renderToasts(harness).cards.length, 0)

  focused = true
  harness.emit([row('s1', { title: '构建项目', running: true })])
  harness.emit([row('s1', { title: '构建项目', running: false })])
  assert.equal(Notification.instances.length, 1)
  assert.equal(renderToasts(harness).cards.length, 1, 'the now-focused window shows an in-app reminder')
  timers.tick(8000)

  visibilityState = 'hidden'
  harness.emit([row('s1', { title: '构建项目', running: true })])
  harness.emit([row('s1', { title: '构建项目', running: false })])
  assert.equal(Notification.instances.length, 2, 'a hidden page uses the system notification even if it keeps focus')
  assert.equal(renderToasts(harness).cards.length, 0)
  assert.deepEqual(loaded.warnings, [])
  harness.dispose()
})

test('macOS Desktop delegates completion alerts to the Host desktop overlay', () => {
  const Notification = createNotificationClass()
  const timers = createFakeTimers()
  const loaded = loadPlugin(Notification, {
    dshDesktop: { protocolVersion: 1 },
    navigator: { platform: 'MacIntel' },
    document: createDocument({ visibilityState: 'visible', focused: true }),
    timers,
  })
  const harness = createHarness({
    initialRows: [row('s1', { title: '生成周报', running: true })],
  })
  loaded.plugin.apply(harness.ctx)

  harness.emit([row('s1', { title: '生成周报', running: false })])
  assert.equal(Notification.instances.length, 0, 'the Client does not issue a duplicate system notification')
  assert.equal(harness.slotRegistrations.length, 0, 'the Client does not mount a duplicate in-page reminder')
  assert.deepEqual(loaded.warnings, [])
  harness.dispose()
})

test('non-macOS foreground windows keep using system notifications', () => {
  const Notification = createNotificationClass()
  const loaded = loadPlugin(Notification, {
    document: createDocument({ visibilityState: 'visible', focused: true }),
    navigator: { platform: 'Win32' },
  })
  const harness = createHarness({
    initialRows: [row('s1', { title: '构建项目', running: true })],
  })
  loaded.plugin.apply(harness.ctx)

  harness.emit([row('s1', { title: '构建项目', running: false })])
  assert.equal(Notification.instances.length, 1)
  assert.equal(renderToasts(harness).cards.length, 0)
  assert.deepEqual(loaded.warnings, [])
  harness.dispose()
})

test('notification construction failures are reported and later completions still try', () => {
  const Notification = createNotificationClass({ failConstruct: true })
  const { plugin, warnings } = loadPlugin(Notification)
  const harness = createHarness({ initialRows: [row('s1', { running: true })] })
  plugin.apply(harness.ctx)

  assert.doesNotThrow(() => harness.emit([row('s1', { running: false })]))
  assert.equal(Notification.instances.length, 0)
  assert.match(warnings[0], /could not be shown/)
  assert.match(warnings[0], /Showing an in-app notice instead/)
  assert.equal(renderToasts(harness).cards.length, 1)

  Notification.state.failConstruct = false
  harness.emit([row('s1', { running: true })])
  harness.emit([row('s1', { running: false })])
  assert.equal(Notification.instances.length, 1)
  harness.dispose()
})

test('dispose removes the subscription so later completions do not notify', () => {
  const Notification = createNotificationClass()
  const { plugin } = loadPlugin(Notification)
  const harness = createHarness({ initialRows: [row('s1', { running: true })] })
  plugin.apply(harness.ctx)

  harness.dispose()
  harness.emit([row('s1', { running: false })])
  assert.equal(Notification.instances.length, 0)
  assert.equal(harness.listeners.size, 0)
})

test('fallback notices open the session, dismiss explicitly, and expire after eight seconds', () => {
  const Notification = createNotificationClass({ permission: 'denied' })
  const timers = createFakeTimers()
  const loaded = loadPlugin(Notification, { timers })
  const calls = []
  const harness = createHarness({
    workspace: { openSession(sessionId) { calls.push(sessionId) } },
    initialRows: [row('s1', { title: '导出报表', running: true })],
  })
  loaded.plugin.apply(harness.ctx)
  assert.equal(loaded.requested.includes('react'), true)
  harness.emit([row('s1', { title: '导出报表', running: false })])
  assert.equal(timers.size, 1)
  assert.equal(renderToasts(harness).cards.length, 1)

  timers.tick(7999)
  assert.equal(renderToasts(harness).cards.length, 1)
  timers.tick(1)
  assert.equal(renderToasts(harness).cards.length, 0)
  assert.equal(timers.size, 0)

  harness.emit([row('s1', { title: '导出报表', running: true })])
  harness.emit([row('s1', { title: '导出报表', running: false })])
  let tree = renderToasts(harness).tree
  const dismiss = collectElements(tree, node => node.type === 'button' && 'data-dsh-task-notify-dismiss' in node.props)[0]
  assert.equal(dismiss.props['aria-label'], '关闭')
  dismiss.props.onClick()
  assert.equal(renderToasts(harness).cards.length, 0)
  assert.equal(timers.size, 0)

  harness.emit([row('s1', { title: '导出报表', running: true })])
  harness.emit([row('s1', { title: '导出报表', running: false })])
  tree = renderToasts(harness).tree
  const open = collectElements(tree, node => node.type === 'button' && 'data-dsh-task-notify-open' in node.props)[0]
  open.props.onClick()
  assert.deepEqual(calls, ['s1'])
  assert.equal(renderToasts(harness).cards.length, 0)
  assert.equal(timers.size, 0)
  harness.dispose()
})

test('the in-app stack keeps at most three notices and clears timers on dispose', () => {
  const Notification = createNotificationClass({ permission: 'denied' })
  const timers = createFakeTimers()
  const loaded = loadPlugin(Notification, { timers })
  const harness = createHarness({
    initialRows: ['s1', 's2', 's3', 's4'].map(id => row(id, { title: `任务${id}`, running: true })),
  })
  loaded.plugin.apply(harness.ctx)
  harness.emit(['s1', 's2', 's3', 's4'].map(id => row(id, { title: `任务${id}`, running: false })))

  const { tree, cards } = renderToasts(harness)
  assert.equal(cards.length, 3)
  assert.equal(timers.size, 3)
  const text = textOf(tree)
  assert.equal(text.includes('任务s1'), false, 'the oldest fallback is dropped first')
  for (const expected of ['任务s2', '任务s3', '任务s4']) assert.ok(text.includes(expected))

  harness.dispose()
  assert.equal(timers.size, 0)
  assert.equal(harness.slotRegistrations[0].active, false)
})

test('an open-session click without the navigation service is dismissed with a warning', () => {
  const Notification = createNotificationClass({ permission: 'denied' })
  const loaded = loadPlugin(Notification)
  const harness = createHarness({ initialRows: [row('s1', { running: true })] })
  loaded.plugin.apply(harness.ctx)
  harness.emit([row('s1', { running: false })])

  const { tree } = renderToasts(harness)
  const open = collectElements(tree, node => node.type === 'button' && 'data-dsh-task-notify-open' in node.props)[0]
  assert.doesNotThrow(() => open.props.onClick())
  assert.equal(loaded.warnings.some(message => /workspace navigation service is unavailable/.test(message)), true)
  assert.equal(renderToasts(harness).cards.length, 0)
  harness.dispose()
})

test('promises from session navigation rejections are reported without breaking the click', async () => {
  const Notification = createNotificationClass()
  const loaded = loadPlugin(Notification)
  const harness = createHarness({
    workspace: { openSession: () => Promise.reject(new Error('navigation refused')) },
    initialRows: [row('s1', { running: true })],
  })
  loaded.plugin.apply(harness.ctx)
  harness.emit([row('s1', { running: false })])
  assert.doesNotThrow(() => Notification.instances[0].onclick())
  assert.equal(Notification.instances[0].closed, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(loaded.warnings.length, 1)
  assert.match(loaded.warnings[0], /session could not be opened/)
  harness.dispose()
})

test('a rejected permission request falls back visibly after the task update', async () => {
  const Notification = createNotificationClass({
    permission: 'default',
    requestPermission: () => Promise.reject(new Error('permission service unavailable')),
  })
  const loaded = loadPlugin(Notification)
  const harness = createHarness({ initialRows: [row('s1', { title: '构建项目', running: true })] })
  loaded.plugin.apply(harness.ctx)
  harness.emit([row('s1', { title: '构建项目', running: false })])
  assert.equal(renderToasts(harness).cards.length, 0)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(Notification.instances.length, 0)
  assert.match(loaded.warnings[0], /permission could not be requested/)
  const { tree, cards } = renderToasts(harness)
  assert.equal(cards.length, 1)
  assert.ok(textOf(tree).includes('构建项目'))
  harness.dispose()
})

test('a pending permission request resolving after dispose shows neither native nor in-app notices', async () => {
  let answer
  const Notification = createNotificationClass({
    permission: 'default',
    requestPermission: () => new Promise(resolve => { answer = resolve }),
  })
  const loaded = loadPlugin(Notification)
  const harness = createHarness({ initialRows: [row('s1', { running: true })] })
  loaded.plugin.apply(harness.ctx)
  harness.emit([row('s1', { running: false })])
  assert.equal(typeof answer, 'function')
  assert.equal(Notification.state.requests, 1)

  harness.dispose()
  answer('granted')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(Notification.instances.length, 0)
  assert.deepEqual(loaded.warnings, [])
  assert.equal(harness.slotRegistrations[0].active, false)
})
