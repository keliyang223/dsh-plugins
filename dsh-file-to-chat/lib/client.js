// DSH Web's client-module format: register a lazy factory, not an ESM import.
// React is supplied by the browser's platform module table.
window.__ModuleLoader__.load({
  id: 'dsh-file-to-chat',
  factory(require) {
    const { createElement: h, useEffect, useRef } = require('react')
    const module = { exports: {} }
    const markdownSources = new WeakMap()
    const MAX_SOURCE_LENGTH = 2 * 1024 * 1024
    const PRELOAD_DELAY = 100

    // Prefetch on opening/reloading a preview, NEVER during right-click. The
    // toolbar action slot is a list and does not replace the built-in renderer.
    function MarkdownSourceCache({ absolutePath, sessionId }) {
      const ref = useRef(null)
      useEffect(() => {
        if (!/\.(?:md|markdown)$/iu.test(absolutePath || '')) return undefined
        const preview = ref.current?.closest?.('[data-textpreview-url]')
        if (!preview) return undefined
        const body = preview.querySelector('[data-textpreview-body]')
        if (!body) return undefined
        let active = true
        let controller = null
        let timer = null
        let sequence = 0
        let lastMarkdown = body.querySelector('[data-document-markdown]')
        let lastContent = lastMarkdown?.textContent
        const load = () => {
          const revision = ++sequence
          controller?.abort()
          controller = typeof AbortController === 'function' ? new AbortController() : null
          markdownSources.delete(preview)
          const path = preview.querySelector('[data-textpreview-path]')?.getAttribute('title') || absolutePath
          if (!path || typeof fetch !== 'function') return
          try {
            const url = new URL(`api/file?path=${encodeURIComponent(path)}`, document.baseURI)
            fetch(url.href, controller ? { signal: controller.signal } : undefined).then(async (response) => {
              if (!response.ok || Number(response.headers?.get?.('content-length')) > MAX_SOURCE_LENGTH) return
              const text = await response.text()
              if (active && revision === sequence && text.length <= MAX_SOURCE_LENGTH) {
                markdownSources.set(preview, { path, text })
              }
            }).catch(() => {})
          } catch (_) { /* source unavailable: never guess a line */ }
        }
        const schedule = () => {
          // A preview re-render can replace text without changing its path.
          // Invalidate immediately; delayed reload coalesces streaming pages.
          markdownSources.delete(preview)
          ++sequence
          controller?.abort()
          if (timer !== null) clearTimeout(timer)
          timer = setTimeout(() => { timer = null; load() }, PRELOAD_DELAY)
        }
        load()
        // The preview can receive more pages or reload without changing path.
        // Only content mutations invalidate; the toolbar lives outside body.
        const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => {
          const next = body.querySelector('[data-document-markdown]')
          const content = next?.textContent
          if (next !== lastMarkdown || content !== lastContent) {
            lastMarkdown = next
            lastContent = content
            schedule()
          }
        }) : null
        observer?.observe(body, { childList: true, characterData: true, subtree: true })
        return () => {
          active = false
          ++sequence
          if (timer !== null) clearTimeout(timer)
          controller?.abort()
          observer?.disconnect()
          markdownSources.delete(preview)
        }
      }, [absolutePath])
      return h('span', {
        ref, hidden: true, 'data-file-to-chat-source': '', 'data-session-id': sessionId || '',
      })
    }

    // Insert a plain path (not an @file reference) into the conversation.
    // Never append a line suffix to the path itself.
    function pathForFile(path, kind = 'file') {
      if (typeof path !== 'string' || path.length === 0) return undefined
      const normalized = path.replace(/\\/g, '/')
      const target = kind === 'directory' && !normalized.endsWith('/') ? `${normalized}/` : normalized
      if (/[\u0000-\u001f\u007f-\u009f]/u.test(target)) return undefined
      return target
    }

    // A visible block is matched only against a UNIQUE complete source span.
    // This conservative subset covers ordinary headings, paragraphs and list
    // items; tables, footnotes or repeated text fall back to a path, not a guess.
    function normalizeSourceText(value) {
      return value
        .replace(/^(?: {0,3}#{1,6}[ \t]+|[ \t]*>[ \t]?|[ \t]*[-+*][ \t]+|[ \t]*\d+[.)][ \t]+)/gmu, '')
        .replace(/!?\[([^\]]+)\]\([^)]*\)/gu, '$1')
        .replace(/(`+)(.*?)\1/gu, '$2')
        .replace(/[*_~]/gu, '')
        .replace(/<[^>]+>/gu, '')
        .replace(/\\([\\`*_[\](){}/>#+.!-])/gu, '$1')
        .replace(/\s+/gu, ' ')
        .trim()
    }

    function sourceFor(preview) {
      const cached = markdownSources.get(preview)
      const pathNode = preview.querySelector('[data-textpreview-path]')
      const path = pathNode?.getAttribute('title') || pathNode?.textContent?.trim()
      return cached && cached.path === path ? cached.text : null
    }

    function blockFor(node, markdown) {
      const element = node?.nodeType === 3 ? node.parentElement : node
      const block = element?.closest?.(BLOCK_SELECTOR)
      return block && markdown.contains(block) ? block : null
    }

    // Triple-click (or dragging to a line end) often puts the range end at
    // offset 0 of the NEXT element, e.g. the following code block. Use the
    // last block that actually contributes selected text instead.
    function lastSelectedBlock(range, markdown, first) {
      const last = blockFor(range.endContainer, markdown)
      if (last && (last === first || range.endOffset !== 0)) return last
      const blocks = [...(markdown.querySelectorAll?.(BLOCK_SELECTOR) ?? [])]
        .filter((block) => block !== last && range.intersectsNode?.(block))
      return blocks.length ? blocks[blocks.length - 1] : last
    }

    // Rendered text has already lost its Markdown markers. Re-running the
    // source prefix stripping on it would turn a heading like "7. Example"
    // into "Example" and never match the source line "## 7. Example".
    function normalizeRenderedText(value) {
      return value
        .replace(/<[^>]+>/gu, '')
        .replace(/[*_~]/gu, '')
        .replace(/\s+/gu, ' ')
        .trim()
    }

    const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th'

    function sourceBlock(source, block) {
      const text = normalizeRenderedText(block.textContent || '')
      if (!text || text.length < 3 || /^(?:td|th)$/iu.test(block.tagName || '')) return null
      const lines = source.split(/\r\n|\r|\n/u)
      const matches = []
      for (let start = 0; start < lines.length; start++) {
        if (!normalizeSourceText(lines[start])) continue
        let chunk = ''
        for (let end = start; end < lines.length && end < start + 128; end++) {
          chunk += `${end === start ? '' : '\n'}${lines[end]}`
          const candidate = normalizeSourceText(chunk)
          if (candidate === text) {
            matches.push({ start: start + 1, end: end + 1 })
            break
          }
          if (candidate.length > text.length + 128) break
        }
        if (matches.length > 1) return null
      }
      return matches.length === 1 ? matches[0] : null
    }

    function sourceLinesForSelection(preview, range, markdown) {
      const source = sourceFor(preview)
      if (source === null || !range.toString().trim()) return null
      const first = blockFor(range.startContainer, markdown)
      const last = first && lastSelectedBlock(range, markdown, first)
      if (!first || !last) return null
      const start = sourceBlock(source, first)
      const end = first === last ? start : sourceBlock(source, last)
      if (!start || !end || start.start > end.end) return null
      return { start: start.start, end: end.end }
    }

    function sourceLinesForMarkdownCode(preview, code, range) {
      const source = sourceFor(preview)
      const rendered = code.querySelector('pre')?.textContent?.replace(/\r\n/gu, '\n')
      const selectedText = range.toString().replace(/\r\n/gu, '\n').trim()
      if (source === null || !rendered || !selectedText) return null
      const renderedLines = rendered.replace(/\n$/u, '').split('\n')
      const selectedLines = selectedText.split('\n').map((line) => line.trim())
      const offsets = []
      for (let i = 0; i <= renderedLines.length - selectedLines.length; i++) {
        if (selectedLines.every((line, offset) => renderedLines[i + offset].trim() === line)) offsets.push(i)
      }
      if (offsets.length !== 1) return null
      const lines = source.split(/\r\n|\r|\n/u)
      const matches = []
      for (let i = 0; i < lines.length; i++) {
        const open = /^( {0,3})(`{3,}|~{3,})[^\n]*$/u.exec(lines[i])
        if (!open) continue
        const close = new RegExp(`^ {0,3}${open[2][0]}{${open[2].length},}\\s*$`, 'u')
        let end = i + 1
        while (end < lines.length && !close.test(lines[end])) end++
        if (end < lines.length) {
          const body = lines.slice(i + 1, end).map((line) => line.slice(open[1].length).trim())
          if (body.length === renderedLines.length && body.every((line, index) => line === renderedLines[index].trim())) matches.push(i + 2)
        }
        i = end
      }
      return matches.length === 1 ? { start: matches[0] + offsets[0], end: matches[0] + offsets[0] + selectedLines.length - 1 } : null
    }

    function selectedLines(preview, selection = window.getSelection?.()) {
      const body = preview?.querySelector('[data-textpreview-body]')
      if (!body || !selection || selection.isCollapsed || selection.rangeCount === 0) return null
      const range = selection.getRangeAt(0)
      if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return null
      const lineNumber = (node) => {
        for (const name of ['data-textpreview-line', 'data-source-line', 'data-line', 'data-code-line', 'data-line-number']) {
          const value = Number(node.getAttribute?.(name))
          if (Number.isSafeInteger(value) && value > 0) return value
        }
        return null
      }
      const selectedRange = (nodes) => {
        let start = Infinity
        let end = 0
        nodes.forEach((node) => {
          if (!range.intersectsNode(node)) return
          const number = lineNumber(node)
          if (number !== null) { start = Math.min(start, number); end = Math.max(end, number) }
        })
        return end ? { start, end } : null
      }
      const markdown = body.querySelector('[data-document-markdown]')
      if (markdown) {
        const endsAtStartOf = (node) => range.endOffset === 0 && node.contains(range.endContainer) && !node.contains(range.startContainer)
        const code = [...markdown.querySelectorAll('[data-code-block-content]')]
          .find((node) => !endsAtStartOf(node) && (node.contains(range.startContainer) || node.contains(range.endContainer) || range.intersectsNode(node)))
        // Markdown prose has no line metadata; map its selected text to source.
        return code ? sourceLinesForMarkdownCode(preview, code, range) : sourceLinesForSelection(preview, range, markdown)
      }
      const code = body.querySelector('[data-code-preview] [data-code-block-content]')
      const codeNodes = [...(code?.querySelectorAll('.line') ?? [])]
      if (codeNodes.some((node) => range.intersectsNode(node))) {
        const selected = codeNodes.flatMap((node, index) => range.intersectsNode(node) ? [index + 1] : [])
        return { start: selected[0], end: selected[selected.length - 1] }
      }
      const plainSelection = selectedRange([...body.querySelectorAll('[data-textpreview-line]')])
      if (plainSelection) return plainSelection
      try {
        const prefix = document.createRange()
        prefix.selectNodeContents(body)
        prefix.setEnd(range.startContainer, range.startOffset)
        const selectedText = range.toString()
        const start = prefix.toString().split('\n').length
        const end = (prefix.toString() + selectedText).split('\n').length
        return selectedText ? { start, end: Math.max(start, end) } : null
      } catch {
        return null
      }
    }

    function lineText(lines) {
      return lines ? ` 第 ${lines.start}${lines.end === lines.start ? '' : `–${lines.end}`} 行` : ''
    }

    // The insertion face is published by the conversation slot for each open
    // Session. Keep every mounted face (several conversations can be mounted
    // at once) and let an apply-lifetime menu contribution pick the right one.
    const inputsBySession = new Map()

    function inputActionsFor(sessionId) {
      const entries = inputsBySession.get(sessionId)
      return entries === undefined ? undefined : entries.keys().next().value
    }

    function retainInput(sessionId, actions) {
      let entries = inputsBySession.get(sessionId)
      if (entries === undefined) { entries = new Map(); inputsBySession.set(sessionId, entries) }
      entries.set(actions, (entries.get(actions) ?? 0) + 1)
      return () => {
        const count = (entries.get(actions) ?? 0) - 1
        if (count > 0) { entries.set(actions, count); return }
        entries.delete(actions)
        if (entries.size === 0 && inputsBySession.get(sessionId) === entries) inputsBySession.delete(sessionId)
      }
    }

    function InputActionsBridge({ inputActions, sessionId }) {
      useEffect(() => {
        if (!inputActions || !sessionId) return undefined
        return retainInput(sessionId, inputActions)
      }, [inputActions, sessionId])
      return null
    }

    function InsertPathIcon() {
      return h('svg', {
        'aria-hidden': true, viewBox: '0 0 24 24', width: 16, height: 16,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        style: { flex: '0 0 16px', color: 'var(--dsw-alias-label-secondary, #666)' },
      }, h('path', { d: 'M8 10h8m-8 4h5M5 20l3.5-3H17a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v10a3 3 0 0 0 1 3Z' }))
    }

    module.exports.inject = ['slots', 'contextMenus']
    module.exports.apply = function apply(ctx) {
      ctx.slots.inject('conversation.input.dock', () =>
        ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'dsh-file-to-chat-input-bridge',
        }, InputActionsBridge),
      )
      ctx.slots.inject('contextMenu.icon', () =>
        ctx.slots.register({ name: 'contextMenu.icon', key: 'file-to-chat.insert' }, InsertPathIcon),
      )
      ctx.slots.inject('sidebar.right.tab.document.actions', () =>
        ctx.slots.register({
          name: 'sidebar.right.tab.document.actions',
          id: 'dsh-file-to-chat-source-cache',
        }, MarkdownSourceCache),
      )

      // The shared file/directory menu is registered for the plugin lifetime.
      // Resolving per target Session avoids duplicate contribution ids when
      // several conversations are mounted at once.
      function actionsFor(target, kind) {
        if (target === null || typeof target !== 'object') return []
        const mention = pathForFile(target.path, kind)
        if (mention === undefined) return []
        const line = kind === 'file' && Number.isSafeInteger(target.line) && target.line > 0
          ? target.line : null
        const suffix = line === null ? '' : ` 第 ${line} 行`
        const available = inputActionsFor(target.sessionId) !== undefined
        return [{
          id: 'insertPath',
          label: `插入路径到对话框${suffix}`,
          icon: { key: 'file-to-chat.insert' },
          separatorBefore: true,
          disabled: !available,
          failureLabel: '无法插入到对话框草稿，请重新聚焦输入框后重试',
          run: () => {
            const current = inputActionsFor(target.sessionId)
            if (current === undefined || !current.insertText(`${mention}${suffix} `, current.captureInsertion())) {
              throw new Error('无法插入到对话框')
            }
          },
        }]
      }

      // The preview body has no shared trigger. Give a text selection its own
      // target family so that menu contains only the selected-lines action,
      // while the shared file menu stays untouched.
      function selectionActions(value) {
        if (value === null || typeof value !== 'object') return []
        const mention = pathForFile(value.path)
        if (mention === undefined) return []
        const suffix = value.lines ? lineText(value.lines) : ''
        const label = value.lines ? '加入选中行到对话框' : '插入路径到对话框'
        const available = inputActionsFor(value.sessionId) !== undefined
        return [{
          id: 'insertSelection',
          label,
          icon: { key: 'file-to-chat.insert' },
          disabled: !available,
          failureLabel: '无法插入到对话框草稿，请重新聚焦输入框后重试',
          run: () => {
            const current = inputActionsFor(value.sessionId)
            if (current === undefined || !current.insertText(`${mention}${suffix} `, current.captureInsertion())) {
              throw new Error('无法插入到对话框')
            }
          },
        }]
      }

      ctx.effect(() => ctx.contextMenus.register({
        id: 'file-to-chat.file', target: 'file', order: 350,
        resolve: (target) => actionsFor(target, 'file'),
      }), 'file-to-chat: file menu')
      ctx.effect(() => ctx.contextMenus.register({
        id: 'file-to-chat.directory', target: 'directory', order: 350,
        resolve: (target) => actionsFor(target, 'directory'),
      }), 'file-to-chat: directory menu')
      ctx.effect(() => ctx.contextMenus.register({
        id: 'file-to-chat.selection', target: 'fileToChatSelection', order: 0, resolve: selectionActions,
      }), 'file-to-chat: selection menu')

      // The shared trigger does not fire inside preview documents. Open the same
      // file menu for a text selection there. Only the body is ours: the path
      // header, links, and other nested triggers keep their own menus.
      ctx.effect(() => {
        function onContextMenu(event) {
          if (event.defaultPrevented) return
          const target = event.target
          const body = target?.closest?.('[data-textpreview-body]')
          if (!body) return
          if (target.closest?.('a[href], button, input, textarea, select, [role="button"], [contenteditable="true"]')) return
          const preview = body.closest?.('[data-textpreview-url]')
          if (!preview) return
          const selection = window.getSelection?.()
          if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
          const range = selection.getRangeAt(0)
          if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return
          const titleNode = preview.querySelector('[data-textpreview-path]')
          const path = titleNode?.getAttribute('title') || titleNode?.textContent?.trim()
          if (pathForFile(path) === undefined) return
          const sessionId = preview.querySelector('[data-file-to-chat-source]')?.getAttribute('data-session-id')
          if (!sessionId) return
          event.preventDefault()
          event.stopPropagation()
          // Synchronous: no fetch or pending promise on right-click.
          // Unready or ambiguous source gets a path without invented lines.
          ctx.contextMenus.open({
            kind: 'fileToChatSelection',
            value: { sessionId, path, lines: selectedLines(preview) },
          }, { x: event.clientX, y: event.clientY })
        }
        document.addEventListener('contextmenu', onContextMenu, true)
        return () => document.removeEventListener('contextmenu', onContextMenu, true)
      }, 'file-to-chat: preview selection menu')
    }
    return module.exports
  },
})
