import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') {
  console.log('Skipping native toast helper build: macOS only.')
  process.exit(0)
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'native', 'overlay.swift')
const output = join(root, 'native', 'dsh-notify-toast')
const scratch = mkdtempSync(join(tmpdir(), 'dsh-task-notify-'))
const arm64 = join(scratch, 'dsh-notify-toast-arm64')
const x86_64 = join(scratch, 'dsh-notify-toast-x86_64')

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

try {
  run('swiftc', ['-O', '-target', 'arm64-apple-macos11', '-o', arm64, source])
  run('swiftc', ['-O', '-target', 'x86_64-apple-macos11', '-o', x86_64, source])
  run('lipo', ['-create', '-output', output, arm64, x86_64])
  chmodSync(output, 0o755)
  console.log(`Built universal native toast helper: ${output}`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
