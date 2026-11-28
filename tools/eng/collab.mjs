#!/usr/bin/env node
// 多模型协作规程（M-J2）辅助工具：
// - context-pack <module>                生成 J2-06 最小上下文包文件清单
// - lock-tests <files...> --out <file>   生成 J2-03 独立测试 SHA-256 锁定清单
// - verify-tests <manifest>              校验独立测试未被实现者篡改
// - verify-review <report.md>            校验 J2-04 交叉评审报告结构与角色分离
// - check-j2 [--json]                    校验 J2-01 至 J2-09 规程契约是否完整落地
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_ROOT = fs.realpathSync(ROOT)

const EXCLUDED_HISTORY_DIRS = ['claude', 'gpt', 'gemini', 'Claude outputs']
const FORBIDDEN_LOCK_DIRS = ['.eng/runtime', '.eng/locks', '.eng/quarantine']
const REQUIRED_REVIEW_SECTIONS = ['租户隔离', '权限矩阵', '幂等性', '错误处理', '敏感数据', '规格逐条对照']

function sha256File(absPath) {
  const buf = fs.readFileSync(absPath)
  return createHash('sha256').update(buf).digest('hex')
}

function relPath(p) {
  return path.relative(ROOT, p).split(path.sep).join('/')
}

function resolveRealPath(targetPath, depth = 0) {
  if (depth > 40) throw new Error(`路径符号链接层级过深：${targetPath}`)
  let cur = path.resolve(targetPath)
  const tail = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...tail)
    } catch (e) {
      if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e
    }
    // 悬空符号链接也按目标路径继续解析，防止经不存在目标逃逸出根目录
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) {
        const linkTarget = path.resolve(path.dirname(cur), fs.readlinkSync(cur))
        return path.join(resolveRealPath(linkTarget, depth + 1), ...tail)
      }
    } catch {}
    const up = path.dirname(cur)
    if (up === cur) return path.resolve(targetPath)
    tail.unshift(path.basename(cur))
    cur = up
  }
}

function resolveInsideRoot(inputPath) {
  const abs = resolveRealPath(path.resolve(ROOT, inputPath))
  const rel = path.relative(REAL_ROOT, abs)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`路径必须在项目根目录内：${inputPath}`)
  }
  return { abs, rel: rel.split(path.sep).join('/') }
}

function isGitIgnored(rel) {
  const hasGit = fs.existsSync(path.join(REAL_ROOT, '.git'))
  const hasIgnore = fs.existsSync(path.join(REAL_ROOT, '.gitignore'))
  if (!hasGit && !hasIgnore) return false
  const res = spawnSync('git', ['check-ignore', '-q', '--no-index', '--', rel], {
    cwd: REAL_ROOT,
    stdio: 'ignore',
  })
  return res.status === 0
}

function findModuleCard(moduleId) {
  const prefix = `${moduleId.toUpperCase()}-`
  for (const dirRel of ['docs/spec/modules', 'docs/spec/later']) {
    const dirAbs = path.join(ROOT, dirRel)
    if (!fs.existsSync(dirAbs)) continue
    const match = fs.readdirSync(dirAbs).find((f) => f.startsWith(prefix) && f.endsWith('.md'))
    if (match) return `${dirRel}/${match}`
  }
  return null
}

function readManifestModule(moduleId) {
  const mPath = path.join(ROOT, 'docs/spec/manifest.json')
  const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'))
  const list = Array.isArray(manifest.modules) ? manifest.modules : []
  return list.find((m) => String(m.id).toUpperCase() === moduleId.toUpperCase()) ?? null
}

export function buildContextPack(moduleId) {
  const id = String(moduleId || '')
    .trim()
    .toUpperCase()
  if (!/^[A-J]\d{1,2}$/.test(id)) {
    throw new Error(`模块编号格式不正确（应如 A1、J2）：${moduleId}`)
  }
  const mod = readManifestModule(id)
  if (!mod) throw new Error(`manifest.json 中找不到模块：${id}`)
  const card = findModuleCard(id)
  if (!card) throw new Error(`docs/spec/modules/ 下找不到模块卡：${id}`)

  const files = [
    card,
    'docs/spec/00-共用规范.md',
    'docs/spec/rulings.md',
    'docs/ARCHITECTURE.md',
    'docs/DATABASE.md',
    'CLAUDE.md',
    'docs/engineering/MULTI-MODEL-COLLAB.md',
  ]

  // 根据模块目录提示补充关联的公共接口代码入口，不扫全仓
  const hints = Array.isArray(mod.dirs) ? mod.dirs : []
  if (hints.some((d) => String(d).includes('packages/core')) || /^[A-I]\d/.test(id)) {
    files.push('packages/core/src/index.ts')
  }
  if (hints.some((d) => String(d).includes('packages/db')) || /^[A-I]\d/.test(id)) {
    files.push('packages/db/src/client.ts')
  }
  if (hints.some((d) => String(d).includes('apps/') || String(d).includes('界面'))) {
    files.push('.mwgrc')
  }

  const existing = [...new Set(files)].filter((f) => fs.existsSync(path.join(ROOT, f)))
  // 安全护栏：J2-06 / J2-09 严禁把只读历史讨论文件夹或整仓塞入上下文包
  const safeFiles = existing.filter((f) => !EXCLUDED_HISTORY_DIRS.some((dir) => f === dir || f.startsWith(`${dir}/`)))

  return {
    module: id,
    name: mod.name,
    release: mod.release,
    function_points: (mod.function_points || []).map((fp) => ({ id: fp.id, title: fp.title, this_round: fp.this_round })),
    files: safeFiles,
    excluded_dirs: EXCLUDED_HISTORY_DIRS,
  }
}

export function lockTests(fileArgs, outFile) {
  if (!fileArgs.length) throw new Error('至少指定一个要锁定的测试文件')
  const entries = fileArgs.map((f) => {
    const { abs, rel } = resolveInsideRoot(f)
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`测试文件不存在：${f}`)
    return { path: rel, sha256: sha256File(abs) }
  })
  const payload = {
    schema: 1,
    created_at: new Date().toISOString(),
    files: entries,
  }
  if (outFile) {
    const { abs, rel } = resolveInsideRoot(outFile)
    // ENG-11：.eng/runtime/、.eng/locks/、.eng/quarantine/ 及其他被 .gitignore 忽略的路径不会入库，换机或清理后就无法证明测试没被改过
    if (FORBIDDEN_LOCK_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`)) || isGitIgnored(rel)) {
      throw new Error(`锁定清单不能写进被 .gitignore 忽略的路径（${rel}，不会入库）：请写到 .eng/test-locks/，例如 --out .eng/test-locks/<名称>-tests.json`)
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }
  return payload
}

export function verifyTests(manifestFile) {
  const { abs } = resolveInsideRoot(manifestFile)
  if (!fs.existsSync(abs)) throw new Error(`锁定清单不存在：${manifestFile}`)
  const data = JSON.parse(fs.readFileSync(abs, 'utf8'))
  const list = Array.isArray(data.files) ? data.files : []
  if (!list.length) throw new Error('锁定清单中没有测试文件')

  const mismatches = []
  for (const item of list) {
    const target = resolveInsideRoot(item.path)
    if (!fs.existsSync(target.abs)) {
      mismatches.push({ path: item.path, reason: '文件缺失' })
      continue
    }
    const actual = sha256File(target.abs)
    if (actual !== item.sha256) {
      mismatches.push({ path: item.path, reason: 'sha256 不一致（测试文件已被修改）', expected: item.sha256, actual })
    }
  }
  return { ok: mismatches.length === 0, checked: list.length, mismatches }
}

export function verifyReview(reportFile) {
  const { abs } = resolveInsideRoot(reportFile)
  if (!fs.existsSync(abs)) throw new Error(`评审报告不存在：${reportFile}`)
  const text = fs.readFileSync(abs, 'utf8')
  const implMatch = /实现作者[^：:]*[：:]\s*`?([A-Za-z0-9_.-]+)`?/i.exec(text)
  const revMatch = /评审作者[^：:]*[：:]\s*`?([A-Za-z0-9_.-]+)`?/i.exec(text)
  const verdictMatch = /评审结论[^：:]*[：:]\s*`?(APPROVED|CHANGES_REQUESTED)`?/i.exec(text)

  const problems = []
  if (!implMatch) problems.push('缺少“实现作者”字段')
  if (!revMatch) problems.push('缺少“评审作者”字段')
  if (implMatch && revMatch && implMatch[1].toLowerCase() === revMatch[1].toLowerCase()) {
    problems.push(`违反 J2-04 独立评审规则：评审作者与实现作者不能相同（${implMatch[1]}）`)
  }
  if (!verdictMatch) problems.push('缺少明确的“评审结论”（APPROVED 或 CHANGES_REQUESTED）')

  for (const sec of REQUIRED_REVIEW_SECTIONS) {
    if (!text.includes(sec)) problems.push(`缺少必查项：${sec}`)
  }

  return {
    ok: problems.length === 0,
    implementer: implMatch?.[1] ?? null,
    reviewer: revMatch?.[1] ?? null,
    verdict: verdictMatch?.[1]?.toUpperCase() ?? null,
    problems,
  }
}

export function checkJ2Contract() {
  const checks = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })

  // J2-01：唯一规格来源
  const manifestPath = path.join(ROOT, 'docs/spec/manifest.json')
  const manifestOk = fs.existsSync(manifestPath)
  let moduleCount = 0
  let cardMissing = []
  if (manifestOk) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const modules = Array.isArray(manifest.modules) ? manifest.modules : []
    moduleCount = modules.length
    cardMissing = modules.map((m) => String(m.id)).filter((id) => !findModuleCard(id))
  }
  add('J2-01', manifestOk && moduleCount >= 60 && cardMissing.length === 0, `manifest 模块数=${moduleCount}，缺失模块卡=${cardMissing.length}`)

  // J2-02：任务卡模板与工程任务五要素
  const taskCardTpl = path.join(ROOT, 'docs/engineering/templates/task-card.md')
  const tplText = fs.existsSync(taskCardTpl) ? fs.readFileSync(taskCardTpl, 'utf8') : ''
  const hasFive = ['模块与功能点编号', '要改的目录', '输入与输出', '验收测试', '不许碰的范围'].every((k) => tplText.includes(k))
  add('J2-02', hasFive, '任务卡模板具备五要素')

  // J2-03：先写验收测试（独立作者 + SHA-256 防篡改机制）
  const pipelineFile = path.join(ROOT, '.claude/workflows/module-pipeline.js')
  const pipelineText = fs.existsSync(pipelineFile) ? fs.readFileSync(pipelineFile, 'utf8') : ''
  add('J2-03', pipelineText.includes('sha256') && pipelineText.includes('tests_untouched'), '流水线与 collab 工具均支持独立测试 SHA-256 防篡改')

  // J2-04：交叉评审模板六维
  const revTpl = path.join(ROOT, 'docs/engineering/templates/cross-review.md')
  const revText = fs.existsSync(revTpl) ? fs.readFileSync(revTpl, 'utf8') : ''
  const revOk = REQUIRED_REVIEW_SECTIONS.every((k) => revText.includes(k))
  add('J2-04', revOk, '交叉评审模板具备六维必查项')

  // J2-05：ADR 模板
  const adrTpl = path.join(ROOT, 'docs/ADR/0000-模板.md')
  const adrText = fs.existsSync(adrTpl) ? fs.readFileSync(adrTpl, 'utf8') : ''
  add('J2-05', adrText.includes('谁主张') && adrText.includes('选项与取舍'), 'ADR 分歧模板完整')

  // J2-06：上下文包生成器
  const pack = buildContextPack('J2')
  const packOk = pack.files.includes('docs/spec/00-共用规范.md') && !pack.files.some((f) => EXCLUDED_HISTORY_DIRS.some((d) => f.startsWith(`${d}/`)))
  add('J2-06', packOk, `J2 上下文包文件数=${pack.files.length}`)

  // J2-07：合并门禁（统一验收脚本 + 交叉评审）
  const acceptRun = fs.existsSync(path.join(ROOT, 'tools/accept/run.mjs'))
  const reviewFlow = fs.existsSync(path.join(ROOT, '.claude/workflows/independent-review.js'))
  add('J2-07', acceptRun && reviewFlow, '统一验收与独立评审流程就绪')

  // J2-08：不给真实数据（密钥扫描与只读合成规则）
  const secretScan = fs.existsSync(path.join(ROOT, 'tools/accept/secret-scan.mjs'))
  const collabDoc = fs.readFileSync(path.join(ROOT, 'docs/engineering/MULTI-MODEL-COLLAB.md'), 'utf8')
  add('J2-08', secretScan && collabDoc.includes('J2-08'), '密钥扫描与研发禁真数据规程就绪')

  // J2-09：历史方案汇总只读声明
  const claudeMd = fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8')
  add('J2-09', claudeMd.includes('只读，不移动、不改写') && collabDoc.includes('J2-09'), '历史研究目录只读约定已落盘')

  return { ok: checks.every((c) => c.ok), checks }
}

function main() {
  const argv = process.argv.slice(2)
  const jsonFlag = argv.includes('--json')
  const cleanArgs = argv.filter((a) => a !== '--json')
  const cmd = cleanArgs[0]

  const print = (data) => {
    if (jsonFlag) process.stdout.write(`${JSON.stringify({ ok: true, data }, null, 2)}\n`)
    else process.stdout.write(`${typeof data === 'string' ? data : JSON.stringify(data, null, 2)}\n`)
  }

  try {
    if (cmd === 'context-pack') {
      const mod = cleanArgs[1]
      if (!mod) throw new Error('用法：node tools/eng/collab.mjs context-pack <MODULE>')
      const res = buildContextPack(mod)
      print(jsonFlag ? res : `模块 ${res.module}（${res.name}）最小上下文包（${res.files.length} 个文件）：\n` + res.files.map((f) => `- ${f}`).join('\n'))
      return
    }
    if (cmd === 'lock-tests') {
      const restArgs = argv.slice(1)
      let outFile = null
      const files = []
      for (let i = 0; i < restArgs.length; i++) {
        const arg = restArgs[i]
        if (arg === '--json') continue
        if (arg === '--out') {
          const val = restArgs[i + 1]
          if (!val || val.startsWith('--')) {
            throw new Error('用法：--out 后必须提供输出文件路径，例如 --out .eng/test-locks/<名称>-tests.json')
          }
          outFile = val
          i++
          continue
        }
        if (arg.startsWith('--out=')) {
          const val = arg.slice('--out='.length)
          if (!val) {
            throw new Error('用法：--out 后必须提供输出文件路径，例如 --out .eng/test-locks/<名称>-tests.json')
          }
          outFile = val
          continue
        }
        files.push(arg)
      }
      const res = lockTests(files, outFile)
      print(res)
      return
    }
    if (cmd === 'verify-tests') {
      const manifest = cleanArgs[1]
      if (!manifest) throw new Error('用法：node tools/eng/collab.mjs verify-tests <manifest.json>')
      const res = verifyTests(manifest)
      print(res)
      if (!res.ok) process.exitCode = 5
      return
    }
    if (cmd === 'verify-review') {
      const report = cleanArgs[1]
      if (!report) throw new Error('用法：node tools/eng/collab.mjs verify-review <report.md>')
      const res = verifyReview(report)
      print(res)
      if (!res.ok) process.exitCode = 5
      return
    }
    if (cmd === 'check-j2') {
      const res = checkJ2Contract()
      print(res)
      if (!res.ok) process.exitCode = 5
      return
    }
    process.stderr.write('用法：node tools/eng/collab.mjs <context-pack|lock-tests|verify-tests|verify-review|check-j2> [参数] [--json]\n')
    process.exitCode = 2
  } catch (e) {
    if (jsonFlag) process.stdout.write(`${JSON.stringify({ ok: false, error: e.message })}\n`)
    else process.stderr.write(`错误：${e.message}\n`)
    process.exitCode = 1
  }
}

const isEntry = process.argv[1] && relPath(process.argv[1]) === 'tools/eng/collab.mjs'
if (isEntry) main()
