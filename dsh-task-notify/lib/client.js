// DSH Web client-module format: register a lazy factory, not an ESM import.
window.__ModuleLoader__.load({
  id: 'dsh-task-notify',
  factory(require) {
    const React = require('react')
    const module = { exports: {} }
    const NAMESPACE = 'taskNotify'
    const FALLBACK_TTL_MS = 8000
    const FALLBACK_LIMIT = 3
    const dictionaries = {
      zh: {
        title: '任务已结束',
        untitled: '未命名任务',
        fallbackNote: '系统通知不可用，已改为应用内提醒',
        openSession: '打开会话',
        dismiss: '关闭',
      },
      en: {
        title: 'Task finished',
        untitled: 'Untitled task',
        fallbackNote: 'System notifications are unavailable; shown in-app instead.',
        openSession: 'Open session',
        dismiss: 'Dismiss',
      },
    }

    function cleanText(value) {
      return typeof value === 'string' ? value.trim() : ''
    }

    function isMacPlatform() {
      try {
        const nav = globalThis.navigator
        return /Mac/iu.test(nav?.platform || nav?.userAgent || '')
      } catch {
        return false
      }
    }

    // macOS Desktop delegates completion alerts to the Host half, which shows
    // a native always-on-top card at the desktop's bottom-right even while
    // other apps are frontmost. Avoid a duplicate in-page card in that case.
    function nativeDesktopOverlayOwnedByHost() {
      try {
        return isMacPlatform() && globalThis.window?.dshDesktop !== undefined
      } catch {
        return false
      }
    }

    // macOS suppresses an app's own notification banners while that app is
    // frontmost. In the browser Web UI (or a non-macOS build) a focused page
    // still gets an in-app reminder instead of relying on a banner the OS may
    // route silently to Notification Center.
    function pageIsForeground() {
      try {
        const doc = globalThis.document
        return doc !== undefined
          && doc.visibilityState === 'visible'
          && typeof doc.hasFocus === 'function'
          && doc.hasFocus()
      } catch {
        return false
      }
    }

    function notificationBody(row, t) {
      return cleanText(row.title) || cleanText(row.displayTitle) || t('untitled')
    }

    // The Session list is the only Host-maintained feed needed here. Its rows
    // carry the running state and display title of every listed Session, so a
    // true -> false transition reports a finished task without subscribing to
    // each conversation or reading its messages.
    function createCompletionWatcher(onFinish) {
      let running = new Set()
      return function update(list) {
        const nextRunning = new Set()
        for (const id of list?.ids ?? []) {
          const row = list.byId?.[id]
          // Internal subagent turns would otherwise multiply one user task
          // into several notifications. Only top-level and user-facing rows
          // are tracked; the list's extra fallback rows are not in `ids`.
          if (row === undefined || row.origin === 'subagent') continue
          if (row.running) nextRunning.add(id)
          else if (running.has(id)) onFinish(row)
        }
        running = nextRunning
      }
    }

    function warn(message, detail) {
      if (detail === undefined) console.warn(`[task-notify] ${message}`)
      else console.warn(`[task-notify] ${message}`, detail)
    }

    function focusWindow() {
      try {
        window.focus()
      } catch (error) {
        warn('The window could not be focused from the notification.', error)
      }
    }

    function openSession(ctx, sessionId) {
      let workspace
      try {
        workspace = ctx.get('uiWorkspace')
      } catch (error) {
        warn('The workspace navigation service is unavailable; open the session from the sidebar.', error)
        return
      }
      if (typeof workspace?.openSession !== 'function') {
        warn('The workspace navigation service is unavailable; open the session from the sidebar.')
        return
      }
      try {
        const opening = workspace.openSession(sessionId)
        if (opening !== null && typeof opening === 'object' && typeof opening.then === 'function') {
          opening.then(undefined, (error) => {
            warn('The completed session could not be opened from the notification.', error)
          })
        }
      } catch (error) {
        warn('The completed session could not be opened from the notification.', error)
      }
    }

    // System notifications are the primary presentation. This bounded,
    // dismissible in-app stack is only used when they are unavailable, refused,
    // or report a failure, so a finished task never fails silently.
    function createFallbackStore() {
      let notices = []
      let nextId = 1
      let disposed = false
      const listeners = new Set()
      const timers = new Map()

      const publish = () => {
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (error) {
            warn('An in-app notification listener failed.', error)
          }
        }
      }
      const cancelTimer = (id) => {
        if (!timers.has(id)) return
        if (typeof clearTimeout === 'function') clearTimeout(timers.get(id))
        timers.delete(id)
      }
      const remove = (id) => {
        cancelTimer(id)
        if (!notices.some((notice) => notice.id === id)) return
        notices = notices.filter((notice) => notice.id !== id)
        publish()
      }

      return {
        subscribe(listener) {
          if (disposed) return () => {}
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        getSnapshot() {
          return notices
        },
        push(fields) {
          if (disposed) return
          if (notices.length >= FALLBACK_LIMIT) {
            cancelTimer(notices[0].id)
            notices = notices.slice(1)
          }
          const id = nextId++
          notices = [...notices, { ...fields, id }]
          if (typeof setTimeout === 'function' && typeof clearTimeout === 'function') {
            timers.set(id, setTimeout(() => { remove(id) }, FALLBACK_TTL_MS))
          }
          publish()
        },
        dismiss(id) {
          if (!disposed) remove(id)
        },
        dispose() {
          disposed = true
          if (typeof clearTimeout === 'function') {
            for (const timer of timers.values()) clearTimeout(timer)
          }
          timers.clear()
          notices = []
          listeners.clear()
        },
      }
    }

    function createToastStack(ctx, store) {
      const h = React.createElement
      const layerStyle = {
        position: 'fixed',
        right: '24px',
        bottom: '24px',
        zIndex: 1000,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: '10px',
        width: 'min(360px, calc(100vw - 48px))',
        pointerEvents: 'none',
      }
      const toastStyle = {
        pointerEvents: 'auto',
        boxSizing: 'border-box',
        width: '100%',
        padding: '14px 16px',
        borderRadius: '12px',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderLeft: '3px solid var(--dsw-alias-brand-primary)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
      }
      const buttonStyle = {
        height: '28px',
        padding: '0 10px',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '6px',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
      }
      return function TaskNotifyToastStack() {
        const notices = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
        if (notices.length === 0) return null
        return h('div', {
          'data-dsh-task-notify-layer': '',
          style: layerStyle,
        }, notices.map((notice) => h('div', {
          key: notice.id,
          'data-dsh-task-notify-fallback': notice.id,
          style: toastStyle,
        },
        h('div', { role: 'status' },
          h('div', { style: { fontSize: '14px', fontWeight: 600, lineHeight: '20px', overflowWrap: 'anywhere' } }, notice.title),
          h('div', { style: { marginTop: '4px', fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' } }, notice.body),
          notice.note
            ? h('div', { style: { marginTop: '6px', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' } }, notice.note)
            : null),
        h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px' } },
          h('button', {
            type: 'button',
            'data-dsh-task-notify-open': '',
            style: { ...buttonStyle, borderColor: 'var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)' },
            onClick: () => {
              openSession(ctx, notice.sessionId)
              store.dismiss(notice.id)
            },
          }, notice.openLabel),
          h('button', {
            type: 'button',
            'data-dsh-task-notify-dismiss': '',
            'aria-label': notice.dismissLabel,
            style: buttonStyle,
            onClick: () => { store.dismiss(notice.id) },
          }, notice.dismissLabel)))))
      }
    }

    function present(ctx, task, NativeNotification, fail) {
      try {
        const notification = new NativeNotification(task.title, {
          body: task.body,
          silent: false,
        })
        notification.onclick = () => {
          focusWindow()
          openSession(ctx, task.sessionId)
          try {
            notification.close()
          } catch {
            // Closing is best-effort; the system may already own the toast.
          }
        }
        notification.onerror = (event) => {
          fail('The system notification failed to display. Showing an in-app notice instead.', event?.error ?? event)
        }
      } catch (error) {
        fail('The system notification could not be shown. Showing an in-app notice instead.', error)
      }
    }

    function createNotifier(ctx, t, showNotice, isDisposed) {
      return function notify(row) {
        if (isDisposed()) return
        const task = {
          sessionId: row.id,
          title: t('title'),
          body: notificationBody(row, t),
        }
        // Watching DSH while the task finishes must still produce a visible
        // reminder, even though an OS banner may be suppressed in the
        // foreground (notably on macOS).
        if (isMacPlatform() && pageIsForeground()) {
          showNotice(task, '')
          return
        }
        let fellBack = false
        const fail = (message, error) => {
          if (isDisposed() || fellBack) return
          fellBack = true
          warn(message, error)
          showNotice(task, t('fallbackNote'))
        }
        const NativeNotification = globalThis.Notification
        if (typeof NativeNotification !== 'function' || NativeNotification.permission === 'denied') {
          fail('System notifications are unavailable or disabled for this app. Showing an in-app notice instead.')
          return
        }
        if (NativeNotification.permission === 'default'
          && typeof NativeNotification.requestPermission === 'function') {
          let request
          try {
            request = NativeNotification.requestPermission()
          } catch (error) {
            fail('Notification permission could not be requested. Showing an in-app notice instead.', error)
            return
          }
          Promise.resolve(request).then((permission) => {
            if (isDisposed()) return
            if (permission === 'granted') present(ctx, task, NativeNotification, fail)
            else fail('Notification permission was not granted. Showing an in-app notice instead.')
          }, (error) => {
            fail('Notification permission could not be requested. Showing an in-app notice instead.', error)
          })
          return
        }
        present(ctx, task, NativeNotification, fail)
      }
    }

    module.exports.inject = ['sessions', 'locale', 'slots']
    module.exports.apply = function apply(ctx) {
      if (nativeDesktopOverlayOwnedByHost()) return
      ctx.effect(
        () => ctx.locale.register(NAMESPACE, dictionaries),
        'task-notify: dictionaries',
      )
      const t = ctx.locale.bind(NAMESPACE)
      const fallbackStore = createFallbackStore()
      let disposed = false
      ctx.effect(() => () => {
        disposed = true
        fallbackStore.dispose()
      }, 'task-notify: in-app fallback')

      const update = createCompletionWatcher(createNotifier(ctx, t, (task, note) => {
        if (disposed) return
        fallbackStore.push({
          sessionId: task.sessionId,
          title: task.title,
          body: task.body,
          note,
          openLabel: t('openSession'),
          dismissLabel: t('dismiss'),
        })
      }, () => disposed))

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'dsh-task-notify-fallback',
        order: 100,
      }, createToastStack(ctx, fallbackStore)))

      ctx.effect(() => {
        const source = ctx.sessions.list
        const sync = () => { update(source.getSnapshot()) }
        const unsubscribe = source.subscribe(sync)
        // Seed the baseline from the current list. Sessions already running at
        // plugin load are remembered, while already-idle history stays silent.
        sync()
        return unsubscribe
      }, 'task-notify: completion watcher')
    }
    return module.exports
  },
})
