import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

const REQUIRED_DOCS = [
  'docs/PRD.md',
  'docs/ARCHITECTURE.md',
  'docs/API.md',
  'docs/DATABASE.md',
  'docs/SECURITY.md',
  'docs/TESTING.md',
  'docs/DEPLOYMENT.md',
  'ACCEPTANCE.md',
]

test('ENG-09 八份持久化工程文档全部存在且为非空中文文档', () => {
  for (const rel of REQUIRED_DOCS) {
    const abs = path.join(ROOT, rel)
    assert.ok(fs.existsSync(abs), `缺少工程文档：${rel}`)
    const text = fs.readFileSync(abs, 'utf8')
    assert.ok(text.trim().length > 200, `工程文档内容过短：${rel}`)
  }
})

test('ENG-09 docs/API.md 列出的 @platform/core 子模块与实际源码导出一致', () => {
  const apiDoc = fs.readFileSync(path.join(ROOT, 'docs/API.md'), 'utf8')
  const coreIndex = fs.readFileSync(path.join(ROOT, 'packages/core/src/index.ts'), 'utf8')
  const exportedModules = [...coreIndex.matchAll(/export\s+\*\s+from\s+'\.\/([a-z0-9-]+)\.ts'/g)].map((m) => m[1])
  assert.ok(exportedModules.length >= 9)
  for (const mod of exportedModules) {
    assert.ok(apiDoc.includes(`\`${mod}\``), `docs/API.md 未列出 @platform/core 已导出的模块：${mod}`)
  }
})

test('ENG-09 docs/API.md 与 docs/ARCHITECTURE.md 记录的已实现路径在仓库真实存在', () => {
  const apiDoc = fs.readFileSync(path.join(ROOT, 'docs/API.md'), 'utf8')
  assert.ok(apiDoc.includes('GET /api/health'))
  assert.ok(fs.existsSync(path.join(ROOT, 'apps/admin/src/app/api/health/route.ts')))

  const archDoc = fs.readFileSync(path.join(ROOT, 'docs/ARCHITECTURE.md'), 'utf8')
  for (const rel of [
    'packages/db/src/index.ts',
    'packages/core/src/index.ts',
    'packages/sitespec/src/index.ts',
    'packages/i18n/src/index.ts',
    'apps/admin/package.json',
    'tools/eng/cli.mjs',
    'tools/eng/collab.mjs',
    'tools/accept/run.mjs',
    '.claude/workflows/module-pipeline.js',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `ARCHITECTURE.md 声明的已实现路径缺失：${rel}`)
  }
  assert.ok(archDoc.includes('collab.mjs'))
})

test('ENG-09 docs/PRD.md 模块清单与 docs/spec/manifest.json 模块全集对齐', () => {
  const prd = fs.readFileSync(path.join(ROOT, 'docs/PRD.md'), 'utf8')
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/spec/manifest.json'), 'utf8'))
  for (const mod of manifest.modules) {
    const id = String(mod.id).toUpperCase()
    assert.ok(prd.includes(`| ${id} |`), `docs/PRD.md 模块表遗漏模块：${id}`)
  }
})

test('ENG-09 工程文档全仓相对链接可达且无断链', () => {
  const r = spawnSync(process.execPath, ['tools/accept/check-links.mjs'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
})
