import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  createCompletionTracker,
  createNativeToastSender,
  shouldUseNativeToast,
  taskFinishedTitle,
  taskTitleFor,
} from '../lib/index.js'

function agent(id, { status = 'idle', origin, cwd } = {}) {
  return {
    status,
    session: {
      id,
      header: { ...(origin === undefined ? {} : { origin }), ...(cwd === undefined ? {} : { cwd }) },
    },
  }
}

test('Host tracker records running agents at load and reports one completion per running interval', () => {
  const tracker = createCompletionTracker()
  const active = agent('s1', { status: 'running' })
  const idle = agent('s2', { status: 'idle' })
  const helper = agent('sub', { status: 'running', origin: 'subagent' })
  tracker.seed([active, idle, helper])

  assert.equal(tracker.handle(active, 'idle'), active)
  assert.equal(tracker.handle(active, 'idle'), null, 'idle stays silent until running again')
  assert.equal(tracker.handle(idle, 'idle'), null, 'already idle history does not notify')
  assert.equal(tracker.handle(helper, 'idle'), null, 'subagent completion is ignored')
  assert.equal(tracker.handle(helper, 'running'), null)

  assert.equal(tracker.handle(active, 'running'), null)
  assert.equal(tracker.handle(active, 'idle'), active)
  assert.equal(tracker.handle(idle, 'running'), null)
  assert.equal(tracker.handle(idle, 'idle'), idle, 'tasks started after load are tracked')
})

test('Host title mirrors the list fallbacks and selects localized heading', () => {
  const session = agent('session-42', { cwd: '/Users/zyb/projects/demo' })
  assert.equal(taskTitleFor(session, { get: () => ({ title: '  生成周报  ' }) }), '生成周报')
  assert.equal(taskTitleFor(session, { get: () => undefined }), 'demo')
  assert.equal(taskTitleFor(agent('session-9'), { get: () => ({ title: '' }) }), 'session-9')
  assert.equal(taskTitleFor({ session: { id: '', header: {} } }, undefined), '未命名任务')
  assert.equal(taskFinishedTitle({ LANG: 'zh_CN.UTF-8' }), '任务已结束')
  assert.equal(taskFinishedTitle({ LANG: 'en_US.UTF-8' }), 'Task finished')
})

test('native toast mode is limited to the macOS Desktop Host', () => {
  assert.equal(shouldUseNativeToast({}, ['node', 'dsh'], 'darwin'), false)
  assert.equal(shouldUseNativeToast({}, ['node', '/app/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'], 'darwin'), true)
  assert.equal(shouldUseNativeToast({}, ['node', '/app/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'], 'win32'), false)
  assert.equal(shouldUseNativeToast({ DSH_TASK_NOTIFY_NATIVE: '0' }, ['node', 'dsh-desktop-host'], 'darwin'), false)
  assert.equal(shouldUseNativeToast({ DSH_TASK_NOTIFY_NATIVE: '1' }, ['node', 'dsh'], 'darwin'), true)
})

class FakeProcess extends EventEmitter {
  constructor() {
    super()
    this.writes = []
    this.ended = false
    this.killed = null
    this.stdin = {
      writable: true,
      destroyed: false,
      writes: this.writes,
      on() {},
      write: chunk => { this.writes.push(chunk); return true },
      end: () => { this.ended = true; this.stdin.writable = false },
    }
    this.stderr = new EventEmitter()
  }
  kill(signal) { this.killed = signal }
}

test('native toast sender keeps one helper process and disposes it cleanly', () => {
  const processes = []
  const warnings = []
  const sender = createNativeToastSender({
    spawn: () => {
      const proc = new FakeProcess()
      processes.push(proc)
      return proc
    },
    warn: (...args) => { warnings.push(args) },
  })

  assert.equal(sender.show({ title: '任务已结束', body: '生成周报', durationMs: 8000 }), true)
  assert.equal(sender.show({ title: '任务已结束', body: '修复登录' }), true)
  assert.equal(processes.length, 1)
  assert.deepEqual(processes[0].writes, [
    '{"title":"任务已结束","body":"生成周报","durationMs":8000}\n',
    '{"title":"任务已结束","body":"修复登录","durationMs":8000}\n',
  ])
  assert.deepEqual(warnings, [])

  sender.dispose()
  assert.equal(processes[0].ended, true)
  assert.equal(processes[0].killed, 'SIGTERM')
  assert.equal(sender.show({ title: '任务已结束', body: '关闭后不再显示' }), false)
  assert.equal(processes.length, 1)

  const restarted = []
  const second = createNativeToastSender({
    spawn: () => {
      const proc = new FakeProcess()
      restarted.push(proc)
      return proc
    },
    warn: () => {},
  })
  second.show({ title: '任务已结束', body: '第一次' })
  restarted[0].emit('exit', 0, null)
  second.show({ title: '任务已结束', body: '第二次' })
  assert.equal(restarted.length, 2, 'a helper that exited is restarted on the next completion')
  second.dispose()
})
