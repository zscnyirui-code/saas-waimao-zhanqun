import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildContextPack, checkJ2Contract, lockTests, verifyReview, verifyTests } from '../collab.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test('J2-01 唯一规格来源：manifest 中所有模块在 docs/spec/modules 或 docs/spec/later 下都有对应模块卡', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/spec/manifest.json'), 'utf8'))
  assert.ok(Array.isArray(manifest.modules) && manifest.modules.length >= 60)
  const modFiles = fs.readdirSync(path.join(ROOT, 'docs/spec/modules'))
  const laterFiles = fs.existsSync(path.join(ROOT, 'docs/spec/later')) ? fs.readdirSync(path.join(ROOT, 'docs/spec/later')) : []
  const allFiles = [...modFiles, ...laterFiles]
  for (const mod of manifest.modules) {
    const prefix = `${String(mod.id).toUpperCase()}-`
    assert.ok(
      allFiles.some((f) => f.startsWith(prefix) && f.endsWith('.md')),
      `缺少模块 ${mod.id} 的规格卡`,
    )
  }
})

test('J2-02 任务卡模板与工程任务字段齐备：含模块编号、改动目录、输入输出、验收测试与禁碰范围', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'docs/engineering/templates/task-card.md'), 'utf8')
  for (const field of ['模块与功能点编号', '要改的目录', '不许碰的范围', '输入与输出', '验收测试']) {
    assert.ok(tpl.includes(field), `任务卡模板缺少：${field}`)
  }
  const res = spawnSync(process.execPath, ['tools/eng/cli.mjs', 'task', 'show', 'M-J2', '--json'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(res.status, 0)
  const parsed = JSON.parse(res.stdout)
  assert.equal(parsed.data.task.fps.length, 9)
})

test('J2-03 先写验收测试：锁定测试指纹后可检测篡改且拒绝越界路径', () => {
  const tmpDir = fs.mkdtempSync(path.join(ROOT, '.eng/runtime/j2-test-'))
  try {
    const fakeTest = path.join(tmpDir, 'sample.test.mjs')
    const manifestRel = path.relative(ROOT, path.join(tmpDir, 'lock.json'))
    fs.writeFileSync(fakeTest, 'import assert from "node:assert/strict";\nassert.equal(1, 1);\n', 'utf8')

    // ENG-11：锁定清单不许写进被忽略的 .eng/runtime/（eng11-handoff-sync.test.mjs F 组）。
    // 这里只验证指纹与篡改检测：清单由测试自己写到临时目录，不经 lockTests 的输出参数。
    const locked = lockTests([path.relative(ROOT, fakeTest)])
    fs.writeFileSync(path.join(ROOT, manifestRel), `${JSON.stringify(locked, null, 2)}\n`, 'utf8')
    assert.equal(locked.files.length, 1)
    assert.equal(verifyTests(manifestRel).ok, true)

    // 模拟实现者偷偷修改测试以迁就错误实现
    fs.writeFileSync(fakeTest, 'import assert from "node:assert/strict";\nassert.equal(1, 2);\n', 'utf8')
    const tampered = verifyTests(manifestRel)
    assert.equal(tampered.ok, false)
    assert.equal(tampered.mismatches.length, 1)
    assert.match(tampered.mismatches[0].reason, /sha256 不一致/)

    // 拒绝仓库根目录之外的路径
    assert.throws(() => lockTests(['/etc/passwd']), /项目根目录内/)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('J2-04 交叉评审：必查六维清单齐全且拒绝实现者自审', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j2-review-'))
  try {
    const tpl = fs.readFileSync(path.join(ROOT, 'docs/engineering/templates/cross-review.md'), 'utf8')
    const validPath = path.join(ROOT, '.eng/runtime/j2-valid-review.md')
    const selfReviewPath = path.join(ROOT, '.eng/runtime/j2-self-review.md')

    const validText = tpl
      .replace('`<claude | codex | gemini>`', '`claude`')
      .replace('`<必须不同于实现作者>`', '`gemini`')
      .replace('`APPROVED` / `CHANGES_REQUESTED`', '`APPROVED`')
    fs.writeFileSync(validPath, validText, 'utf8')
    assert.equal(verifyReview(path.relative(ROOT, validPath)).ok, true)

    const selfText = tpl
      .replace('`<claude | codex | gemini>`', '`claude`')
      .replace('`<必须不同于实现作者>`', '`claude`')
      .replace('`APPROVED` / `CHANGES_REQUESTED`', '`APPROVED`')
    fs.writeFileSync(selfReviewPath, selfText, 'utf8')
    const res = verifyReview(path.relative(ROOT, selfReviewPath))
    assert.equal(res.ok, false)
    assert.ok(res.problems.some((p) => p.includes('不能相同')))

    fs.rmSync(validPath, { force: true })
    fs.rmSync(selfReviewPath, { force: true })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('J2-05 分歧处理：docs/ADR/0000-模板.md 包含模型主张、选项取舍与所有者裁定字段', () => {
  const adr = fs.readFileSync(path.join(ROOT, 'docs/ADR/0000-模板.md'), 'utf8')
  for (const marker of ['需要所有者裁定', '选项与取舍', '谁主张（模型或角色）', 'J2-05']) {
    assert.ok(adr.includes(marker), `ADR 模板缺少：${marker}`)
  }
})

test('J2-06 上下文包：只包含模块规格、共用规范与接口入口，排除历史讨论目录', () => {
  const pack = buildContextPack('A1')
  assert.equal(pack.module, 'A1')
  assert.ok(pack.files.includes('docs/spec/modules/A1-注册与登录.md'))
  assert.ok(pack.files.includes('docs/spec/00-共用规范.md'))
  assert.ok(pack.files.includes('docs/spec/rulings.md'))
  for (const dir of ['claude', 'gpt', 'gemini', 'Claude outputs']) {
    assert.equal(
      pack.files.some((f) => f === dir || f.startsWith(`${dir}/`)),
      false,
      `上下文包不得混入只读历史目录 ${dir}`,
    )
  }
})

test('J2-07 合并门禁：统一验收脚本与独立多视角评审脚本存在且检查工作流通过', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'tools/accept/run.mjs')))
  assert.ok(fs.existsSync(path.join(ROOT, '.claude/workflows/independent-review.js')))
  const wf = spawnSync(process.execPath, ['tools/accept/check-workflows.mjs'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(wf.status, 0, wf.stderr)
})

test('J2-08 不给真实数据：密钥扫描器存在且多模型规程明确禁止未经同意的真实商户数据', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'tools/accept/secret-scan.mjs')))
  const doc = fs.readFileSync(path.join(ROOT, 'docs/engineering/MULTI-MODEL-COLLAB.md'), 'utf8')
  assert.ok(doc.includes('严禁接触未经书面同意的真实商户资料与真实买家 PII'))
})

test('J2-09 方案汇总：历史目录只读约束明确，且 M-J2 规程全量契约自检通过', () => {
  const res = checkJ2Contract()
  assert.equal(res.ok, true, JSON.stringify(res.checks, null, 2))
  assert.equal(res.checks.length, 9)
  const cli = spawnSync(process.execPath, ['tools/eng/collab.mjs', 'check-j2', '--json'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(cli.status, 0, cli.stdout + cli.stderr)
})
