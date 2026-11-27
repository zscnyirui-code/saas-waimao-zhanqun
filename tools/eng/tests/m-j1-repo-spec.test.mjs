import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

function listWorkspacePkgs() {
  const dirs = []
  for (const group of ['packages', 'apps']) {
    const base = path.join(ROOT, group)
    if (!fs.existsSync(base)) continue
    for (const name of fs.readdirSync(base)) {
      const pkgJson = path.join(base, name, 'package.json')
      if (fs.existsSync(pkgJson)) {
        dirs.push({ group, name, dir: path.join(base, name), pkg: JSON.parse(fs.readFileSync(pkgJson, 'utf8')) })
      }
    }
  }
  return dirs
}

test('M-J1 TypeScript 基础配置开启严格类型检查与不可擦除/显式模块语法', () => {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.base.json'), 'utf8'))
  const opts = base.compilerOptions
  assert.equal(opts.strict, true)
  assert.equal(opts.noUncheckedIndexedAccess, true)
  assert.equal(opts.noImplicitOverride, true)
  assert.equal(opts.verbatimModuleSyntax, true)
  assert.equal(opts.isolatedModules, true)
  assert.equal(opts.noEmit, true)
})

test('M-J1 工作区包规范：均设 private/ESM、具备 typecheck 或 test 脚本，且 tsconfig 继承基线', () => {
  const pkgs = listWorkspacePkgs()
  assert.ok(pkgs.length >= 5)
  for (const item of pkgs) {
    assert.equal(item.pkg.private, true, `${item.group}/${item.name} 必须设 private: true`)
    assert.equal(item.pkg.type, 'module', `${item.group}/${item.name} 必须设 type: "module"`)
    const scripts = item.pkg.scripts ?? {}
    assert.ok(scripts.typecheck || scripts.test, `${item.group}/${item.name} 缺少 typecheck/test 脚本`)
    const tsconfigPath = path.join(item.dir, 'tsconfig.json')
    assert.ok(fs.existsSync(tsconfigPath), `${item.group}/${item.name} 缺少 tsconfig.json`)
    const tsconfig = JSON.parse(fs.readFileSync(tsconfigPath, 'utf8'))
    assert.ok(String(tsconfig.extends || '').includes('tsconfig.base.json'), `${item.group}/${item.name} 未继承 tsconfig.base.json`)
  }
})

test('M-J1 模块边界：@platform/core 保持领域纯净，不反向依赖 @platform/db', () => {
  const corePkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages/core/package.json'), 'utf8'))
  const deps = { ...(corePkg.dependencies ?? {}), ...(corePkg.devDependencies ?? {}) }
  assert.equal(Object.hasOwn(deps, '@platform/db'), false, '@platform/core 不得依赖 @platform/db')

  const coreSrcDir = path.join(ROOT, 'packages/core/src')
  for (const file of fs.readdirSync(coreSrcDir)) {
    if (!file.endsWith('.ts')) continue
    const code = fs.readFileSync(path.join(coreSrcDir, file), 'utf8')
    assert.equal(/@platform\/db/.test(code), false, `packages/core/src/${file} 不得导入 @platform/db`)
  }
})

test('M-J1 单仓工具链与规范文档：turbo、biome、accept 门禁与 REPO-CONVENTIONS.md 齐备', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  for (const script of ['build', 'typecheck', 'test', 'lint', 'accept', 'gate:license', 'gate:secrets']) {
    assert.ok(rootPkg.scripts?.[script], `根 package.json 缺少脚本：${script}`)
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'turbo.json')))
  assert.ok(fs.existsSync(path.join(ROOT, 'biome.json')))
  const doc = fs.readFileSync(path.join(ROOT, 'docs/engineering/REPO-CONVENTIONS.md'), 'utf8')
  assert.ok(doc.includes('合并队列') && doc.includes('pnpm accept'))
})
