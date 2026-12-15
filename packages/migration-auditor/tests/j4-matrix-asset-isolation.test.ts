// J4-MATRIX-ASSET-ISOLATION · S2。只用本机锁定依赖、临时目录、合成路由；不启动服务或接触数据库。
// #354 的清单约束不变。小型 Next 构建只核对守卫入口，不把它当成完整后台或恢复证明。
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'

const root = resolve(import.meta.dirname, '../../..')
const auditor = join(root, 'packages/migration-auditor')

function scratch() {
  const runtime = join(root, '.eng/runtime')
  mkdirSync(runtime, { recursive: true })
  const dir = mkdtempSync(join(runtime, 'j4-matrix-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function put(file: string, content: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, { flag: 'wx' })
}

function run(cwd: string, args: string[]) {
  const child = spawnSync(process.execPath, args, {
    cwd,
    stdio: 'ignore',
    timeout: 120000,
    env: {
      PATH: dirname(process.execPath),
      HOME: cwd,
      CI: '1',
      NODE_ENV: 'production',
      APP_PROFILE: 'local',
      NEXT_TELEMETRY_DISABLED: '1',
      TURBO_TELEMETRY_DISABLED: '1',
      TSX_DISABLE_CACHE: '1',
      RAYON_NUM_THREADS: '2',
    },
  })
  expect(child.error).toBeUndefined()
  expect(child.signal).toBeNull()
  expect(child.status).toBe(0)
}

it('独立包可从异目录导入；只有读取时才使用包所在根目录的矩阵，不能回退到工作目录', () => {
  const dir = scratch()
  const repo = join(dir, 'matrix 空格 #1')
  const pkg = join(repo, 'packages/migration-auditor')
  const cwd = join(dir, 'other')
  const matrix = 'infra/environments/environments.json'
  cpSync(join(auditor, 'src'), join(pkg, 'src'), { recursive: true })
  cpSync(join(auditor, 'package.json'), join(pkg, 'package.json'))
  symlinkSync(join(auditor, 'node_modules'), join(pkg, 'node_modules'), 'dir')
  const sample = JSON.parse(readFileSync(join(root, matrix), 'utf8'))
  sample.canaryPolicy.maxP95LatencyMs = 2719
  put(join(cwd, matrix), JSON.stringify(sample))
  mkdirSync(dirname(join(repo, matrix)), { recursive: true })
  put(
    join(cwd, 'read.mjs'),
    `
    import assert from 'node:assert/strict'
    import { readFileSync, writeFileSync } from 'node:fs'
    import { createEnvAndReleaseGovernanceService, productionProfileProblem } from ${JSON.stringify(pathToFileURL(join(pkg, 'src/env-and-release.ts')).href)}
    const service = createEnvAndReleaseGovernanceService({db: {}})
    assert.equal(productionProfileProblem({NODE_ENV:'production', APP_PROFILE:'local'}), null)
    assert.throws(() => service.loadEnvironmentMatrix())
    const matrix = JSON.parse(readFileSync('${matrix}', 'utf8'))
    matrix.canaryPolicy.maxP95LatencyMs = 3721
    writeFileSync(${JSON.stringify(join(repo, matrix))}, JSON.stringify(matrix), {flag:'wx'})
    assert.deepEqual(service.loadEnvironmentMatrix(), matrix)
  `,
  )
  run(cwd, ['--import', 'tsx', 'read.mjs'])
}, 150000)

it('真实默认 Next 构建执行启动守卫，不复制包入口为服务端或静态资源，也不留下相应资源引用', () => {
  const app = scratch()
  const modules = join(app, 'node_modules')
  mkdirSync(join(modules, '@platform'), { recursive: true })
  for (const name of ['next', 'react', 'react-dom', '@platform/migration-auditor']) {
    symlinkSync(realpathSync(join(root, 'apps/admin/node_modules', name)), join(modules, name), 'dir')
  }
  put(join(app, 'package.json'), '{"name":"j4-guard-proof","private":true,"type":"module"}')
  put(
    join(app, 'next.config.mjs'),
    `export default {
    turbopack: { root: ${JSON.stringify(root)} },
    transpilePackages: ['@platform/core', '@platform/migration-auditor'],
    experimental: { cpus: 1 }
  }`,
  )
  put(
    join(app, 'app/probe/route.js'),
    `
    import { productionProfileProblem } from '@platform/migration-auditor/env-and-release'
    export const dynamic = 'force-static'
    export function GET() {
      const denied = productionProfileProblem({ NODE_ENV: 'production' })
      const allowed = productionProfileProblem({ NODE_ENV: 'production', APP_PROFILE: 'local' })
      if (!denied || allowed !== null) throw new Error('guard unavailable')
      return new Response('guard-ok')
    }
  `,
  )
  run(app, [join(modules, 'next/dist/bin/next'), 'build'])
  const dist = join(app, '.next')
  expect(readFileSync(join(dist, 'BUILD_ID'), 'utf8').trim()).not.toBe('')
  expect(readFileSync(join(dist, 'server/app/probe.body'), 'utf8') === 'guard-ok').toBe(true)
  const entry = readFileSync(join(auditor, 'src/index.ts'))
  expect(entry.length).toBeGreaterThan(0)
  for (const tree of ['server', 'static']) {
    let scripts = 0
    let copies = 0
    let references = 0
    for (const item of readdirSync(join(dist, tree), { recursive: true, withFileTypes: true })) {
      if (!item.isFile()) continue
      const bytes = readFileSync(join(item.parentPath, item.name))
      if (bytes.equals(entry)) copies++
      if (item.name.endsWith('.js') && bytes.length) scripts++
      if (/\.(?:js|json)$/.test(item.name) && /(?:server\/assets|static\/media)\/index\.[^/\s"']+\.ts\b/.test(bytes.toString())) references++
    }
    expect(scripts).toBeGreaterThan(0)
    expect.soft({ tree, copies, references }).toEqual({ tree, copies: 0, references: 0 })
  }
}, 150000)
