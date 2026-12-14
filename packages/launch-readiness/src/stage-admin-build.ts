// Offline J4 preparation only. Both workspaces and their installed code must be
// trusted, quiescent, synthetic and private. There is no activation or rollback here.
import { execFile, spawn } from 'node:child_process'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const repo = resolve(import.meta.dirname, '../../..')
const env = {
  PATH: dirname(process.execPath),
  NODE_ENV: 'production',
  APP_PROFILE: 'local',
  NEXT_TELEMETRY_DISABLED: '1',
  TURBO_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1',
  TSX_DISABLE_CACHE: '1',
  CI: '1',
}

function check(value: unknown): asserts value {
  if (!value) throw new Error('invalid candidate')
}

function directory(input: string) {
  check(input.trim() && !input.split(sep).includes('..'))
  const path = resolve(input)
  check(realpathSync.native(path) === path && lstatSync(path).isDirectory())
  return path
}

function unpublished(root: string) {
  check(!lstatSync(join(root, '.deployed-commit'), { throwIfNoEntry: false }))
}

// The child runs the installed Next CLI, not a shell command. Build chatter
// must never be mistaken for a successful candidate receipt.
async function build(admin: string, executable: string, signal: AbortSignal) {
  await new Promise<void>((done, fail) => {
    // Linux: keep compiler workers in our own process group. On interruption,
    // signal only this invocation, then wait for the direct child to close.
    signal.throwIfAborted()
    const child = spawn(process.execPath, [executable, 'build'], { cwd: admin, env, stdio: 'ignore', detached: true })
    let timer: NodeJS.Timeout | undefined
    function stop(reason: NodeJS.Signals) {
      if (!child.pid || child.pid <= 1 || child.exitCode !== null || child.signalCode !== null) return
      try {
        process.kill(-child.pid, reason)
      } catch {
        // A concurrent exit may have already removed this process group.
        child.kill(reason)
      }
    }
    function cancel() {
      stop('SIGTERM')
      timer = setTimeout(() => stop('SIGKILL'), 3000)
    }
    signal.addEventListener('abort', cancel, { once: true })
    child.once('error', fail)
    child.once('close', (code, reason) => {
      signal.removeEventListener('abort', cancel)
      clearTimeout(timer)
      if (!signal.aborted && code === 0 && reason === null) done()
      else fail(new Error('build failed'))
    })
  })
}

// #354 expects a narrow evidence tree, not a raw Next workspace. Do not
// follow links or let copying turn shared files into apparently valid inputs.
function prepareInventory(root: string, stage: string) {
  let entries = 10_000
  let remaining = 512 * 1024 * 1024
  function copy(path: string) {
    const src = join(root, path)
    check(realpathSync.native(src) === src)
    cpSync(src, join(stage, path), {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter(file) {
        const info = lstatSync(file)
        check(--entries >= 0)
        if (info.isDirectory()) return true
        check(info.isFile() && info.nlink === 1 && info.size <= 32 * 1024 * 1024)
        remaining -= info.size
        check(remaining >= 0)
        return true
      },
    })
  }
  copy('pnpm-lock.yaml')
  copy('packages/db/migrations')
  for (const name of ['BUILD_ID', 'build-manifest.json', 'routes-manifest.json', 'prerender-manifest.json', 'required-server-files.json', 'server', 'static']) {
    const path = join('apps/admin/.next', name)
    copy(path)
    if (name.endsWith('.json')) {
      const parsed = JSON.parse(readFileSync(join(stage, path), 'utf8'))
      check(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed))
    }
  }
}

async function stageBuild(args: string[], signal: AbortSignal) {
  check(process.platform === 'linux')
  const [old, target, commit] = args
  check(args.length === 3 && old && target && commit && /^[0-9a-f]{40}$/.test(commit) && !/^0+$/.test(commit))
  const previous = directory(old)
  const candidate = directory(target)
  check(!candidate.startsWith(previous + sep) && !previous.startsWith(candidate + sep) && previous !== candidate)
  const priorBuild = directory(join(previous, 'apps/admin/.next'))
  const priorId = join(priorBuild, 'BUILD_ID')
  const prior = lstatSync(priorId)
  check(prior.isFile() && prior.size <= 129 && /^[A-Za-z0-9_-]{1,128}\n?$/.test(readFileSync(priorId, 'utf8')))
  const admin = directory(join(candidate, 'apps/admin'))
  // Next loads these files independently of the child's environment.
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
    check(!lstatSync(join(admin, name), { throwIfNoEntry: false }))
  }
  const executable = realpathSync.native(join(admin, 'node_modules/next/dist/bin/next'))
  check(executable.startsWith(candidate + sep) && lstatSync(executable).isFile())
  unpublished(candidate)
  const artifact = join(admin, '.next')
  // Exclusive reservation. Never remove or reuse an earlier candidate, even
  // after an interrupted build. Next accepts an initially empty distDir.
  mkdirSync(artifact, { mode: 0o700 })
  await build(admin, executable, signal)
  signal.throwIfAborted()
  directory(artifact)
  unpublished(candidate)
  const stage = mkdtempSync(join(candidate, '.j4-inventory-'))
  try {
    prepareInventory(candidate, stage)
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'infra/deploy/release-manifest.mjs', 'create', stage, commit], {
      cwd: repo,
      env,
      signal,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
    })
    const receipt = JSON.parse(stdout)
    check(receipt.schema === 1 && receipt.commit === commit && typeof receipt.buildId === 'string')
    return { commit, buildId: receipt.buildId, artifact }
  } finally {
    // Only this invocation's private evidence copy is disposable.
    rmSync(stage, { force: true, recursive: true })
  }
}

const interruption = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => interruption.abort())
try {
  const result = await stageBuild(process.argv.slice(2), interruption.signal)
  interruption.signal.throwIfAborted()
  process.stdout.write(JSON.stringify(result) + '\n')
} catch {
  console.error('无法确认隔离后台候选构建。保留原版；请核对输入并使用新的独立工作树。')
  process.exitCode = 1
}
