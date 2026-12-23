// Host half: on macOS Desktop, show a real desktop-level toast at the bottom-right
// corner of the active display. The Client half delegates to this path there; on
// other platforms it keeps using the browser/OS notification APIs.
import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const inject = ['agents']

const NOTIFY_DURATION_MS = 8000
const HELPER_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'dsh-notify-toast')

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function isSubagent(agent) {
  return agent?.session?.header?.origin === 'subagent'
}

/** Track Agent running→idle transitions without notifying for already-idle history. */
export function createCompletionTracker() {
  let running = new Set()
  return {
    seed(agents) {
      running = new Set()
      for (const agent of agents ?? []) {
        if (agent?.status === 'running' && !isSubagent(agent)) running.add(agent.session.id)
      }
    },
    handle(agent, status) {
      if (agent?.session === undefined || isSubagent(agent)) return null
      const id = agent.session.id
      if (status === 'running') {
        running.add(id)
        return null
      }
      if (status !== 'idle' || !running.has(id)) return null
      running.delete(id)
      return agent
    },
  }
}

/** Title used by the desktop toast, mirroring the Client list's title fallbacks. */
export function taskTitleFor(agent, sessionTitle) {
  const session = agent?.session
  if (session === undefined) return '未命名任务'
  let title = ''
  try {
    title = cleanText(sessionTitle?.get?.(session)?.title)
  } catch {
    // The title service is optional; fall through to cwd and id.
  }
  if (title !== '') return title
  const cwd = cleanText(session.header?.cwd)
  if (cwd !== '') {
    const base = cleanText(cwd.split(/[\\/]/u).filter(Boolean).pop())
    if (base !== '') return base
  }
  return cleanText(session.id) || '未命名任务'
}

export function taskFinishedTitle(env = process.env) {
  const locale = env.DSH_TASK_NOTIFY_LOCALE || env.LC_ALL || env.LC_MESSAGES || env.LANG || ''
  if (/^[a-z]{2}/iu.test(locale) && !/^zh/iu.test(locale)) return 'Task finished'
  return '任务已结束'
}

/** True only for the macOS Desktop Host process; web and other platforms keep Client behavior. */
export function shouldUseNativeToast(env = process.env, argv = process.argv, platform = process.platform) {
  if (platform !== 'darwin') return false
  if (env.DSH_TASK_NOTIFY_NATIVE === '0') return false
  if (env.DSH_TASK_NOTIFY_NATIVE === '1') return true
  return argv.some(argument => /dsh-desktop-host[\\/](?:lib|src)[\\/]index\.(?:js|ts)$/u.test(argument)
    || argument.includes('dsh-desktop-host'))
}

function helperAvailable(helperPath = HELPER_PATH) {
  try {
    accessSync(helperPath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Own one persistent native helper process (stdin JSON lines). A helper is
 * started lazily and restarted on the next completion if it ever exits.
 */
export function createNativeToastSender(options = {}) {
  const helperPath = options.helperPath ?? HELPER_PATH
  const spawnImpl = options.spawn ?? spawn
  const warn = options.warn ?? ((...args) => console.warn(...args))
  let child = null
  let disposed = false

  function start() {
    if (disposed) return null
    if (!helperAvailable(helperPath)) {
      warn(`[task-notify] Native desktop toast helper is missing or not executable: ${helperPath}`)
      return null
    }
    try {
      const proc = spawnImpl(helperPath, [], { stdio: ['pipe', 'ignore', 'pipe'] })
      let stderr = ''
      proc.on?.('error', (error) => {
        warn('[task-notify] Native desktop toast helper failed to start.', error)
        if (child === proc) child = null
      })
      proc.on?.('exit', (code, signal) => {
        if (stderr !== '') warn(`[task-notify] Native desktop toast helper exited (${signal ?? code}): ${stderr.slice(-400)}`)
        stderr = ''
        if (child === proc) child = null
      })
      proc.stderr?.on?.('data', (chunk) => {
        stderr = (stderr + String(chunk)).slice(-2000)
      })
      proc.stdin?.on?.('error', (error) => {
        warn('[task-notify] Native desktop toast helper input failed.', error)
      })
      child = proc
      return proc
    } catch (error) {
      warn('[task-notify] Native desktop toast helper could not be spawned.', error)
      return null
    }
  }

  return {
    show({ title, body, durationMs = NOTIFY_DURATION_MS }) {
      if (disposed) return false
      const proc = child ?? start()
      if (proc?.stdin === undefined || proc.stdin === null || proc.stdin.destroyed || proc.stdin.writable === false) return false
      try {
        proc.stdin.write(`${JSON.stringify({ title, body, durationMs })}\n`)
        return true
      } catch (error) {
        warn('[task-notify] Native desktop toast could not be sent.', error)
        if (child === proc) child = null
        return false
      }
    },
    dispose() {
      disposed = true
      const proc = child
      child = null
      if (proc === null) return
      try {
        proc.stdin?.end?.()
      } catch {
        // The helper may already have closed its stdin.
      }
      try {
        proc.kill?.('SIGTERM')
      } catch {
        // The helper may already be gone.
      }
    },
  }
}

export function apply(ctx) {
  if (!shouldUseNativeToast()) return
  const sessionTitle = ctx.get('sessionTitle')
  const tracker = createCompletionTracker()
  try {
    tracker.seed(ctx.agents.list())
  } catch (error) {
    console.warn('[task-notify] Could not seed running desktop sessions.', error)
  }
  const sender = createNativeToastSender()
  ctx.effect(() => () => { sender.dispose() }, 'task-notify: native desktop toast helper')
  ctx.on('agent/status', ({ agent, status }) => {
    const finished = tracker.handle(agent, status)
    if (finished === null) return
    const shown = sender.show({
      title: taskFinishedTitle(),
      body: taskTitleFor(finished, sessionTitle),
      durationMs: NOTIFY_DURATION_MS,
    })
    if (!shown) console.warn('[task-notify] Native desktop toast was not shown.')
  })
}
