import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const readText = relative => readFileSync(join(root, relative), 'utf8')
const readJson = relative => JSON.parse(readText(relative))

test('package manifest exports the runtime, locales, icon, patch, and client metadata', () => {
  const manifest = readJson('package.json')
  assert.equal(manifest.name, 'dsh-task-notify')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.main, './lib/index.js')
  assert.equal(manifest.icon, './icon.svg')
  assert.equal(manifest.private, true)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.deepEqual(manifest.dsh.client.inject, [
    '@deepseek-ai/dsh-api-session-controller',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-renderer',
  ])
  assert.equal(manifest.dsh.client.immediately, undefined, 'only stage-one shell packages are immediate')

  for (const target of Object.values(manifest.exports)) {
    if (target.includes('*')) continue
    assert.equal(existsSync(join(root, target)), true, `missing export target ${target}`)
  }
  for (const required of ['lib/index.js', 'lib/client.js', 'native/dsh-notify-toast', 'native/overlay.swift', 'cordis.patch.yml', 'locale/*.json', 'icon.svg']) {
    assert.ok(manifest.files.includes(required), `files must include ${required}`)
  }
  for (const relative of ['locale/en.json', 'locale/zh.json', 'icon.svg', 'native/dsh-notify-toast', 'native/overlay.swift']) {
    assert.equal(existsSync(join(root, relative)), true, `missing packaged file ${relative}`)
  }
  if (process.platform === 'darwin') {
    assert.notEqual(statSync(join(root, 'native/dsh-notify-toast')).mode & 0o111, 0, 'native toast helper must be executable')
  }
})

test('bundle patch inserts one Host row for this package', () => {
  const patch = readText('cordis.patch.yml')
  assert.match(patch, /^-\s*insert:/m)
  assert.match(patch, /id:\s*ui-task-notify/)
  assert.match(patch, /name:\s*dsh-task-notify/)
  assert.equal((patch.match(/^\s*-\s*id:/gm) ?? []).length, 1)
})

test('locale resources carry the Plugin Manager display metadata in both languages', () => {
  const en = readJson('locale/en.json')
  const zh = readJson('locale/zh.json')
  assert.equal(en.meta.title, 'Task completion notifications')
  assert.equal(zh.meta.title, '任务完成通知')
  for (const resource of [en, zh]) {
    assert.equal(typeof resource.meta.title, 'string')
    assert.ok(resource.meta.title.trim().length > 0)
    assert.equal(typeof resource.meta.description, 'string')
    assert.ok(resource.meta.description.trim().length > 0)
    assert.equal(resource.meta.detail, undefined)
  }
  assert.match(en.meta.description, /system notification/i)
  assert.match(zh.meta.description, /系统通知/)
})

test('icon is a small, self-contained, original bell SVG', () => {
  const icon = readText('icon.svg')
  assert.ok(statSync(join(root, 'icon.svg')).size < 256 * 1024)
  assert.match(icon, /<svg[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/)
  assert.match(icon, /<linearGradient id="task-notify-accent"/)
  for (const forbidden of ['<script', '<style', '<image', '<foreignObject', '<text', 'onload=', 'href=', 'javascript:']) {
    assert.equal(icon.includes(forbidden), false, `icon must not contain ${forbidden}`)
  }
  assert.ok((icon.match(/<\/svg>/g) ?? []).length === 1)
})

test('Host entry is a valid ESM module and stays inert outside the macOS Desktop Host', async () => {
  const module = await import(pathToFileURL(join(root, 'lib/index.js')).href)
  assert.equal(typeof module.apply, 'function')
  assert.equal(typeof module.createCompletionTracker, 'function')
  assert.equal(module.apply(), undefined, 'Host apply stays inert outside the macOS Desktop Host')
})
