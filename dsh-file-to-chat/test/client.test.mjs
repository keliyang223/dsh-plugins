import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const script = readFileSync(join(import.meta.dirname, '..', 'lib', 'client.js'), 'utf8')

function loadPlugin(options = {}) {
  let loaded
  const components = new Map()
  const effectDisposers = []
  const listeners = new Map()
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useEffect: options.useEffect ?? (() => {}),
    useRef: options.useRef ?? ((initial) => ({ current: initial })),
  }
  const window = {
    innerWidth: 780,
    innerHeight: 927,
    navigator: options.navigator ?? {},
    getSelection: options.getSelection ?? (() => null),
    addEventListener: () => {},
    removeEventListener: () => {},
    __ModuleLoader__: { load: (entry) => { loaded = entry } },
  }
  const document = {
    baseURI: 'http://127.0.0.1:3080/',
    body: { appendChild() {} },
    createRange: options.createRange,
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== fn))
    },
  }
  const contextMenus = {
    contributions: [],
    opened: [],
    register(contribution) {
      contextMenus.contributions.push(contribution)
      return () => {
        const index = contextMenus.contributions.indexOf(contribution)
        if (index >= 0) contextMenus.contributions.splice(index, 1)
      }
    },
    open(target, point) { contextMenus.opened.push({ target, point }) },
  }
  runInNewContext(script, {
    window, document, URL, fetch: options.fetch, MutationObserver: options.MutationObserver,
    AbortController: options.AbortController, setTimeout: options.setTimeout ?? setTimeout,
    clearTimeout: options.clearTimeout ?? clearTimeout,
  })
  assert.equal(loaded.id, 'dsh-file-to-chat')
  const plugin = loaded.factory((name) => {
    if (name === 'react') return react
    throw Error(`Unexpected browser import: ${name}`)
  })
  assert.equal(Array.from(plugin.inject).join(','), 'slots,contextMenus')
  plugin.apply({
    contextMenus,
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effectDisposers.push(dispose)
      return dispose
    },
    slots: {
      inject(key, callback) {
        assert.ok(['conversation.input.dock', 'sidebar.right.tab.document.actions', 'contextMenu.icon'].includes(key))
        callback()
      },
      register(meta, render) {
        assert.ok(['conversation.input.dock', 'sidebar.right.tab.document.actions', 'contextMenu.icon'].includes(meta.name))
        const name = meta.name === 'contextMenu.icon' ? `${meta.name}:${meta.key}` : meta.name
        components.set(name, render)
        return () => {}
      },
    },
  })
  assert.equal(components.size, 3)
  assert.equal(components.has('sidebar.right.tab.document.actions'), true)
  return { components, contextMenus, listeners, effectDisposers, window, document }
}

function fire(listeners, type, event) {
  for (const fn of listeners.get(type) ?? []) fn(event)
}

function contribution(contextMenus, id) {
  return contextMenus.contributions.find((item) => item.id === id)
}

function attachSession(preview, sessionId = 'session-1') {
  const body = preview.querySelector('[data-textpreview-body]')
  if (body && typeof body.closest !== 'function') {
    body.closest = (selector) => selector === '[data-textpreview-url]' ? preview : null
  }
  const query = preview.querySelector
  preview.querySelector = (selector) => selector === '[data-file-to-chat-source]'
    ? { getAttribute: (name) => name === 'data-session-id' ? sessionId : null }
    : query(selector)
  return preview
}

function contextMenuEvent(preview, overrides = {}) {
  const body = preview.querySelector('[data-textpreview-body]')
  const event = {
    target: { closest: (selector) => selector === '[data-textpreview-body]' ? body : null },
    clientX: 70, clientY: 110, defaultPrevented: false,
    preventDefault() { event.defaultPrevented = true },
    stopPropagation() { event.stopped = true },
    ...overrides,
  }
  return event
}

function markdownPreview(path, text) {
  const paragraph = { tagName: 'P', textContent: text }
  const node = { nodeType: 3, parentElement: { closest: () => paragraph } }
  const markdown = {
    contains: (item) => item === paragraph,
    querySelectorAll: () => [],
    textContent: text,
  }
  const body = { contains: (item) => item === node, querySelector: () => markdown }
  const preview = {
    querySelector: (selector) => selector === '[data-textpreview-body]' ? body :
      selector === '[data-textpreview-path]' ? { getAttribute: () => path } : null,
  }
  attachSession(preview)
  const selection = {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => ({
      startContainer: node, endContainer: node, endOffset: 0,
      intersectsNode: () => false, toString: () => text,
    }),
  }
  return { preview, body, markdown, selection }
}


test('file context menu contribution inserts the path at the composer caret', () => {
  const effects = []
  const calls = []
  const span = { start: 4, end: 4, draftRev: 7 }
  const { components, contextMenus, effectDisposers } = loadPlugin({
    useEffect: (effect) => { effects.push(effect) },
  })
  assert.deepEqual(contextMenus.contributions.map((item) => item.id).sort(),
    ['file-to-chat.directory', 'file-to-chat.file', 'file-to-chat.selection'])
  const bridge = components.get('conversation.input.dock')
  const actions = {
    captureInsertion() { calls.push('capture'); return span },
    insertText(text, guard) { calls.push(['insert', text, guard]); return true },
  }
  assert.equal(bridge({ inputActions: actions, sessionId: 'session-1' }), null)
  assert.equal(effects.length, 1)
  effects[0]()
  const contributionFile = contribution(contextMenus, 'file-to-chat.file')
  const [action] = contributionFile.resolve({ sessionId: 'session-1', path: 'D:\\projects\\bolt\\.gitignore' })
  assert.equal(action.label, '插入路径到对话框')
  assert.equal(action.disabled, false)
  assert.equal(action.separatorBefore, true)
  assert.equal(action.icon.key, 'file-to-chat.insert')
  action.run()
  assert.equal(calls[0], 'capture')
  assert.deepEqual(calls[1], ['insert', 'D:/projects/bolt/.gitignore ', span])
  for (const dispose of effectDisposers) dispose()
  assert.equal(contextMenus.contributions.length, 0)
})

test('directory context menu contribution inserts a directory path', () => {
  const effects = []
  const calls = []
  const span = { draftRev: 9 }
  const { components, contextMenus } = loadPlugin({ useEffect: (effect) => { effects.push(effect) } })
  components.get('conversation.input.dock')({
    sessionId: 'session-1',
    inputActions: {
      captureInsertion: () => span,
      insertText: (text, captured) => { calls.push([text, captured]); return true },
    },
  })
  effects[0]()
  const directory = contribution(contextMenus, 'file-to-chat.directory')
  assert.equal(directory.target, 'directory')
  const [action] = directory.resolve({ sessionId: 'session-1', path: 'D:\\my work\\docs' })
  action.run()
  assert.deepEqual(calls[0], ['D:/my work/docs/ ', span])
})

test('context menu contribution declines unsafe paths, disables other sessions, and carries a line number', () => {
  const effects = []
  const calls = []
  const { components, contextMenus } = loadPlugin({ useEffect: (effect) => { effects.push(effect) } })
  components.get('conversation.input.dock')({
    sessionId: 'session-1',
    inputActions: { captureInsertion: () => ({}), insertText: (text) => { calls.push(text); return true } },
  })
  effects[0]()
  const file = contribution(contextMenus, 'file-to-chat.file')
  assert.equal(file.resolve({ sessionId: 'session-1', path: 'C:\\bad\npath' }).length, 0)
  const [other] = file.resolve({ sessionId: 'session-2', path: '/work/a.txt' })
  assert.equal(other.disabled, true)
  const [action] = file.resolve({ sessionId: 'session-1', path: '/work/a.txt', line: 12 })
  assert.equal(action.label, "插入路径到对话框 第 12 行")
  action.run()
  assert.deepEqual(calls, ['/work/a.txt 第 12 行 '])
})

function previewSelection(kind, selected, path = 'C:\\my work\\src\\main.go') {
  const startContainer = {}
  const endContainer = {}
  const nodes = [1, 2, 3, 4].map((number) => ({
    number,
    getAttribute: () => String(number + (kind === 'plain' ? 10 : 0)),
  }))
  const code = { querySelectorAll: (selector) => selector === '.line' ? nodes : [] }
  const body = {
    contains: (node) => node === startContainer || node === endContainer,
    querySelectorAll(selector) {
      if (selector === '[data-textpreview-line]' && kind === 'plain') return nodes
      if (selector === '[data-code-line], [data-line-number]') return []
      return []
    },
    querySelector: (selector) => selector === '[data-code-preview] [data-code-block-content]' && kind === 'code' ? code : null,
  }
  const preview = {
    querySelector: (selector) => selector === '[data-textpreview-body]' ? body :
      selector === '[data-textpreview-path]' ? { getAttribute: (attribute) => attribute === 'title' ? path : null } : null,
  }
  const selection = {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => ({
      startContainer, endContainer,
      intersectsNode: (node) => selected.includes(node.number),
      toString: () => kind === 'generic' ? 'second line\nthird line' : '',
    }),
  }
  return { preview: attachSession(preview), selection, body }
}

function publishInput(effects, components, inputActions, sessionId = 'session-1') {
  components.get('conversation.input.dock')({ inputActions, sessionId })
  effects[0]()
}

test('preview toolbar no longer registers an add-to-chat button', () => {
  const { components } = loadPlugin()
  assert.equal(components.has('sidebar.right.tab.document.actions'), true)
  assert.equal(components.has('sidebar.right.tab.document.action'), false)
  assert.equal(components.has('contextMenu.icon:file-to-chat.insert'), true)
})

test('right-click on selected code lines opens only the selection menu and inserts the selected lines', () => {
  const effects = []
  const calls = []
  const span = { draftRev: 9 }
  const { preview, selection } = previewSelection('code', [2, 3])
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => selection,
    useEffect: (effect) => { effects.push(effect) },
  })
  publishInput(effects, components, {
    captureInsertion: () => span,
    insertText: (text, captured) => { calls.push([text, captured]); return true },
  })
  const event = contextMenuEvent(preview)
  fire(listeners, 'contextmenu', event)
  assert.equal(event.defaultPrevented, true)
  assert.equal(contextMenus.opened.length, 1)
  assert.equal(contextMenus.opened[0].target.kind, 'fileToChatSelection')
  assert.equal(contextMenus.opened[0].target.value.sessionId, 'session-1')
  assert.equal(contextMenus.opened[0].target.value.path, 'C:\\my work\\src\\main.go')
  const [action] = contribution(contextMenus, 'file-to-chat.selection')
    .resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(action.label, '加入选中行到对话框')
  action.run()
  assert.deepEqual(calls[0], ['C:/my work/src/main.go 第 2–3 行 ', span])
})

test('generic text preview falls back to counting selected lines and offers insertion', () => {
  const effects = []
  const calls = []
  const { preview, selection } = previewSelection('generic', [], '/tmp/sample.txt')
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => selection,
    createRange: () => ({
      selectNodeContents() {},
      setEnd() {},
      toString: () => 'first line\n',
    }),
    useEffect: (effect) => { effects.push(effect) },
  })
  publishInput(effects, components, {
    captureInsertion: () => ({}),
    insertText: (text) => { calls.push(text); return true },
  })
  const event = contextMenuEvent(preview)
  fire(listeners, 'contextmenu', event)
  assert.equal(event.defaultPrevented, true)
  const [action] = contribution(contextMenus, 'file-to-chat.selection')
    .resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(action.label, '加入选中行到对话框')
  action.run()
  assert.deepEqual(calls, ['/tmp/sample.txt 第 2–3 行 '])
})

test('selection from outside the preview does not open the menu', () => {
  const { preview, selection, body } = previewSelection('plain', [2, 3])
  body.contains = () => false
  const { contextMenus, listeners } = loadPlugin({ getSelection: () => selection })
  const event = contextMenuEvent(preview)
  fire(listeners, 'contextmenu', event)
  assert.equal(event.defaultPrevented, false)
  assert.equal(contextMenus.opened.length, 0)
})

test('a selection right-click on a header, link or other nested trigger is left alone', () => {
  const { preview, selection } = previewSelection('code', [2, 3])
  const { contextMenus, listeners } = loadPlugin({ getSelection: () => selection })
  const event = contextMenuEvent(preview, {
    target: { closest: (selector) => selector === '[data-textpreview-body]' ? preview.querySelector('[data-textpreview-body]')
      : selector === 'a[href], button, input, textarea, select, [role="button"], [contenteditable="true"]' ? {} : null },
  })
  fire(listeners, 'contextmenu', event)
  assert.equal(event.defaultPrevented, false)
  assert.equal(contextMenus.opened.length, 0)
})

test('prefetched Markdown list source is mapped synchronously at right-click', async () => {
  const path = '/tmp/README.en.md'
  const source = '# DSH File Write\n\n## Usage\n\n- Choose **编辑源文件** (Edit source) in the viewer selector to edit text files with automatic saving. `.md` and `.markdown` files use this source editor too.\n- Right-click a **directory** for **新建文件** (New file).\n'
  const paragraph = { tagName: 'P', textContent: 'Choose 编辑源文件 (Edit source) in the viewer selector to edit text files with automatic saving. .md and .markdown files use this source editor too.' }
  const node = { nodeType: 3, parentElement: { closest: () => paragraph } }
  const markdown = { contains: (item) => item === paragraph, querySelectorAll: () => [] }
  const body = { contains: (item) => item === node, querySelector: () => markdown }
  const preview = {
    querySelector: (selector) => selector === '[data-textpreview-body]' ? body :
      selector === '[data-textpreview-path]' ? { getAttribute: () => path } : null,
  }
  attachSession(preview)
  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({
    startContainer: node, endContainer: node, toString: () => 'files with automatic saving',
  }) }
  const effects = []
  let fetches = 0
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => selection,
    useRef: () => ({ current: { closest: () => preview } }),
    useEffect: (effect) => { effects.push(effect) },
    fetch: async (url) => { fetches++; assert.match(url, /api\/file\?path=/); return {
      ok: true, headers: { get: () => null }, text: async () => source,
    } },
  })
  const sourceAction = components.get('sidebar.right.tab.document.actions')
  const marker = sourceAction({ absolutePath: path, sessionId: 'session-1' })
  assert.equal(marker.props['data-file-to-chat-source'], '')
  assert.equal(marker.props['data-session-id'], 'session-1')
  effects[0]()
  const insertions = []
  components.get('conversation.input.dock')({
    inputActions: { captureInsertion: () => ({}), insertText: (text) => insertions.push(text) },
    sessionId: 'session-1',
  })
  effects[1]()
  const rightClick = () => {
    const event = contextMenuEvent(preview)
    fire(listeners, 'contextmenu', event)
    return event
  }
  rightClick()
  assert.equal(fetches, 1)
  const selectionMenu = contribution(contextMenus, 'file-to-chat.selection')
  const [notReady] = selectionMenu.resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(notReady.label, '插入路径到对话框（源码未就绪）') // not ready, immediate fallback
  await new Promise((resolve) => setImmediate(resolve))
  rightClick()
  assert.equal(fetches, 1) // no fetch on right-click
  const [ready] = selectionMenu.resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(ready.label, '加入选中行到对话框')
  ready.run()
  assert.equal(insertions[0], `${path} 第 5 行 `)
})

test('numbered Markdown heading plus paragraph maps to source lines even when the selection ends at the next code block', async () => {
  const path = '/tmp/stage0.md'
  const source = [
    '## 6. 第四步：Close 不是 Flush', '', 'Close 本身不会导致 Flush。', '', '---', '',
    '## 7. 一个完整、可运行的阶段 0 示例', '',
    '下面的程序完成：创建数据库 → 写入 → 读取 → 关闭。', '',
    '```go', 'package main', '```', '',
  ].join('\n')
  const heading = { tagName: 'H2', textContent: '7. 一个完整、可运行的阶段 0 示例' }
  const paragraph = { tagName: 'P', textContent: '下面的程序完成：创建数据库 → 写入 → 读取 → 关闭。' }
  const startNode = { nodeType: 3, parentElement: { closest: () => heading } }
  const codeText = { nodeType: 3, parentElement: { closest: () => null } }
  const codeBlock = { contains: (node) => node === codeText, querySelector: () => ({ textContent: 'package main\n' }) }
  const markdown = {
    contains: (item) => item === heading || item === paragraph,
    querySelectorAll: (selector) => selector === '[data-code-block-content]' ? [codeBlock] : [heading, paragraph],
  }
  const body = { contains: (item) => item === startNode || item === codeText, querySelector: () => markdown }
  const preview = {
    querySelector: (selector) => selector === '[data-textpreview-body]' ? body :
      selector === '[data-textpreview-path]' ? { getAttribute: () => path } : null,
  }
  attachSession(preview)
  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({
    startContainer: startNode, startOffset: 0, endContainer: codeText, endOffset: 0,
    intersectsNode: (node) => node === heading || node === paragraph || node === codeBlock,
    toString: () => '7. 一个完整、可运行的阶段 0 示例\n下面的程序完成：创建数据库 → 写入 → 读取 → 关闭。\n',
  }) }
  const effects = []
  const insertions = []
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => selection,
    useRef: () => ({ current: { closest: () => preview } }),
    useEffect: (effect) => { effects.push(effect) },
    fetch: async () => ({ ok: true, headers: { get: () => null }, text: async () => source }),
  })
  components.get('sidebar.right.tab.document.actions')({ absolutePath: path, sessionId: 'session-1' })
  effects[0]()
  components.get('conversation.input.dock')({
    inputActions: { captureInsertion: () => ({}), insertText: (text) => insertions.push(text) },
    sessionId: 'session-1',
  })
  effects[1]()
  await new Promise((resolve) => setImmediate(resolve))
  fire(listeners, 'contextmenu', contextMenuEvent(preview))
  const [action] = contribution(contextMenus, 'file-to-chat.selection').resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(action.label, '加入选中行到对话框')
  action.run()
  assert.equal(insertions[0], `${path} 第 7–9 行 `)
})

test('ambiguous repeated Markdown blocks do not invent a source line', async () => {
  const path = '/tmp/duplicate.md'
  const paragraph = { tagName: 'P', textContent: 'Repeated paragraph' }
  const node = { nodeType: 3, parentElement: { closest: () => paragraph } }
  const markdown = { contains: (item) => item === paragraph, querySelectorAll: () => [], textContent: 'Repeated paragraph' }
  const body = { contains: (item) => item === node, querySelector: () => markdown }
  const preview = {
    querySelector: (selector) => selector === '[data-textpreview-body]' ? body :
      selector === '[data-textpreview-path]' ? { getAttribute: () => path } : null,
  }
  attachSession(preview)
  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({
    startContainer: node, endContainer: node, toString: () => 'paragraph',
  }) }
  const effects = []
  let fetches = 0
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => selection,
    useRef: () => ({ current: { closest: () => preview } }),
    useEffect: (effect) => { effects.push(effect) },
    fetch: async () => { fetches++; return {
      ok: true, headers: { get: () => null }, text: async () => 'Repeated paragraph\n\nRepeated paragraph\n',
    } },
  })
  components.get('sidebar.right.tab.document.actions')({ absolutePath: path, sessionId: 'session-1' })
  effects[0]()
  components.get('conversation.input.dock')({
    inputActions: { captureInsertion: () => ({}), insertText: () => true },
    sessionId: 'session-1',
  })
  effects[1]()
  await new Promise((resolve) => setImmediate(resolve))
  fire(listeners, 'contextmenu', contextMenuEvent(preview))
  assert.equal(fetches, 1)
  const [action] = contribution(contextMenus, 'file-to-chat.selection')
    .resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(action.label, '插入路径到对话框')
})

test('Markdown preview changes invalidate cached lines before background reload', async () => {
  const path = '/tmp/updated.md'
  const paragraph = { tagName: 'P', textContent: 'First paragraph' }
  const node = { nodeType: 3, parentElement: { closest: () => paragraph } }
  const markdown = { contains: (item) => item === paragraph, querySelectorAll: () => [], textContent: 'First paragraph' }
  const body = { contains: (item) => item === node, querySelector: () => markdown }
  const preview = {
    querySelector: (selector) => selector === '[data-textpreview-body]' ? body :
      selector === '[data-textpreview-path]' ? { getAttribute: () => path } : null,
  }
  attachSession(preview)
  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({
    startContainer: node, endContainer: node, toString: () => 'First paragraph',
  }) }
  const effects = []
  let mutation, timer, fetches = 0
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => selection,
    useRef: () => ({ current: { closest: () => preview } }),
    useEffect: (effect) => { effects.push(effect) },
    setTimeout: (fn) => { timer = fn; return 1 },
    clearTimeout: () => { timer = null },
    MutationObserver: class { constructor(fn) { mutation = fn } observe() {} disconnect() {} },
    fetch: async () => { fetches++; return {
      ok: true, headers: { get: () => null }, text: async () => 'First paragraph\n',
    } },
  })
  components.get('sidebar.right.tab.document.actions')({ absolutePath: path, sessionId: 'session-1' })
  const dispose = effects[0]()
  components.get('conversation.input.dock')({
    inputActions: { captureInsertion: () => ({}), insertText: () => true },
    sessionId: 'session-1',
  })
  effects[1]()
  const rightClick = () => fire(listeners, 'contextmenu', contextMenuEvent(preview))
  const file = contribution(contextMenus, 'file-to-chat.file')
  await new Promise((resolve) => setImmediate(resolve))
  rightClick()
  assert.equal(contribution(contextMenus, 'file-to-chat.selection')
    .resolve(contextMenus.opened.at(-1).target.value)[0].label, '加入选中行到对话框')
  markdown.textContent = 'Second paragraph'
  mutation()
  rightClick()
  assert.equal(contribution(contextMenus, 'file-to-chat.selection')
    .resolve(contextMenus.opened.at(-1).target.value)[0].label, '插入路径到对话框（源码未就绪）')
  assert.equal(fetches, 1)
  timer()
  assert.equal(fetches, 2)
  dispose()
})

test('a path-level source cache is reused by a new preview before its refresh finishes', async () => {
  const path = '/tmp/reused.md'
  const text = 'Cached paragraph'
  const first = markdownPreview(path, text)
  const second = markdownPreview(path, text)
  const previews = [first.preview, second.preview]
  const effects = []
  const insertions = []
  let fetches = 0
  let currentSelection = first.selection
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => currentSelection,
    useRef: () => ({ current: { closest: () => previews.shift() } }),
    useEffect: (effect) => { effects.push(effect) },
    fetch: async () => {
      fetches++
      if (fetches === 1) {
        return { ok: true, headers: { get: () => null }, text: async () => `${text}\n` }
      }
      return new Promise(() => {})
    },
  })
  const sourceAction = components.get('sidebar.right.tab.document.actions')
  const input = components.get('conversation.input.dock')
  sourceAction({ absolutePath: path, sessionId: 'session-1' })
  const disposeFirst = effects[0]()
  input({
    inputActions: { captureInsertion: () => ({}), insertText: (value) => insertions.push(value) },
    sessionId: 'session-1',
  })
  effects[1]()
  await new Promise((resolve) => setImmediate(resolve))
  disposeFirst()

  sourceAction({ absolutePath: path, sessionId: 'session-2' })
  const disposeSecond = effects[2]()
  currentSelection = second.selection
  fire(listeners, 'contextmenu', contextMenuEvent(second.preview))
  const [action] = contribution(contextMenus, 'file-to-chat.selection')
    .resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(action.label, '加入选中行到对话框')
  action.run()
  assert.equal(insertions.at(-1), `${path} 第 1 行 `)
  assert.equal(fetches, 2)
  disposeSecond()
})

test('a failed source request retries with backoff before succeeding', async () => {
  const path = '/tmp/retry.md'
  const item = markdownPreview(path, 'Retry paragraph')
  const effects = []
  const timers = []
  let fetches = 0
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => item.selection,
    useRef: () => ({ current: { closest: () => item.preview } }),
    useEffect: (effect) => { effects.push(effect) },
    setTimeout: (fn) => { timers.push(fn); return timers.length },
    clearTimeout: () => {},
    fetch: async () => {
      fetches++
      if (fetches < 3) throw new Error('network down')
      return { ok: true, headers: { get: () => null }, text: async () => 'Retry paragraph\n' }
    },
  })
  components.get('sidebar.right.tab.document.actions')({ absolutePath: path, sessionId: 'session-1' })
  const dispose = effects[0]()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fetches, 1)
  timers.shift()()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fetches, 2)
  timers.shift()()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fetches, 3)
  fire(listeners, 'contextmenu', contextMenuEvent(item.preview))
  const [action] = contribution(contextMenus, 'file-to-chat.selection')
    .resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(action.label, '加入选中行到对话框')
  dispose()
})

test('the selection menu reports a failed source read instead of silently falling back', async () => {
  const path = '/tmp/failed.md'
  const item = markdownPreview(path, 'Failed paragraph')
  const effects = []
  const timers = []
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => item.selection,
    useRef: () => ({ current: { closest: () => item.preview } }),
    useEffect: (effect) => { effects.push(effect) },
    setTimeout: (fn) => { timers.push(fn); return timers.length },
    clearTimeout: () => {},
    fetch: async () => { throw new Error('network down') },
  })
  components.get('sidebar.right.tab.document.actions')({ absolutePath: path, sessionId: 'session-1' })
  const dispose = effects[0]()
  await new Promise((resolve) => setImmediate(resolve))
  timers.shift()()
  await new Promise((resolve) => setImmediate(resolve))
  timers.shift()()
  await new Promise((resolve) => setImmediate(resolve))
  fire(listeners, 'contextmenu', contextMenuEvent(item.preview))
  const [action] = contribution(contextMenus, 'file-to-chat.selection')
    .resolve(contextMenus.opened.at(-1).target.value)
  assert.equal(action.label, '插入路径到对话框（源码读取失败）')
  dispose()
})

test('a selection opens its dedicated target family, so the plain file menu stays unchanged', () => {
  const effects = []
  const { preview, selection } = previewSelection('code', [2, 3])
  const path = 'C:\\my work\\src\\main.go'
  const { components, contextMenus, listeners } = loadPlugin({
    getSelection: () => selection,
    useEffect: (effect) => { effects.push(effect) },
  })
  publishInput(effects, components, { captureInsertion: () => ({}), insertText: () => true })
  fire(listeners, 'contextmenu', contextMenuEvent(preview))
  assert.equal(contextMenus.opened.length, 1)
  assert.equal(contextMenus.opened[0].target.kind, 'fileToChatSelection')
  assert.equal(contextMenus.opened[0].target.value.lines.start, 2)
  assert.equal(contextMenus.opened[0].target.value.lines.end, 3)
  assert.equal(contextMenus.contributions.filter((item) => item.target === 'fileToChatSelection').length, 1)
  const [plain] = contribution(contextMenus, 'file-to-chat.file').resolve({ sessionId: 'session-1', path })
  assert.equal(plain.label, '插入路径到对话框')
})

test('two bridge mounts for one session keep insertion available after one unmount', () => {
  const effects = []
  const { components, contextMenus } = loadPlugin({ useEffect: (effect) => { effects.push(effect) } })
  const actions = { captureInsertion: () => ({}), insertText: () => true }
  const bridge = components.get('conversation.input.dock')
  bridge({ inputActions: actions, sessionId: 'session-1' })
  bridge({ inputActions: actions, sessionId: 'session-1' })
  const releaseFirst = effects[0]()
  const releaseSecond = effects[1]()
  const file = contribution(contextMenus, 'file-to-chat.file')
  assert.equal(file.resolve({ sessionId: 'session-1', path: '/work/a.txt' })[0].disabled, false)
  releaseFirst()
  assert.equal(file.resolve({ sessionId: 'session-1', path: '/work/a.txt' })[0].disabled, false)
  releaseSecond()
  assert.equal(file.resolve({ sessionId: 'session-1', path: '/work/a.txt' })[0].disabled, true)
})

test('contains only a browser client entry and a no-op host entry', async () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'))
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.3')
  assert.match(readFileSync(join(import.meta.dirname, '..', 'cordis.patch.yml'), 'utf8'), /name: dsh-file-to-chat/)
  const host = await import('../lib/index.js')
  assert.equal(host.apply(), undefined)
})
