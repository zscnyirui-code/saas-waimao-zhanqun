export const meta = {
  name: 'independent-review',
  description: '独立审查：几个视角的审查者并行取证，高、中级发现逐条交反驳者核验，只把成立的报回',
  whenToUse:
    '任何关键改动合并前（数据层、权限、钱、对外副作用、工程底座、前端界面）。args: { title: "审查什么", paths: ["packages/db/src"], context?: "背景与已知情况（不写结论）", lenses?: ["spec","security","tests","frontend","ops"], model?: "claude-opus-5-5" }',
  phases: [
    { title: 'Review', detail: '每个视角一名审查者，各自独立取证' },
    { title: 'Verify', detail: '高、中级发现逐条反驳核验' },
  ],
}

// 终止条件：一轮审查加一轮核验就结束，不循环；Agent 失败（返回空）如实计入 reviewers_ok，不重试。
const A = args || {}
const TITLE = typeof A.title === 'string' && A.title ? A.title : null
const PATHS = Array.isArray(A.paths) ? A.paths.filter((p) => typeof p === 'string' && p) : []
if (!TITLE || PATHS.length === 0) throw new Error('args.title 与 args.paths 必填，例如 { title: "数据访问层", paths: ["packages/db/src"] }')
const MODEL = typeof A.model === 'string' && A.model ? A.model : 'claude-opus-5-5'
const CONTEXT = typeof A.context === 'string' ? A.context : ''

const LENS_TEXT = {
  spec: '规格与正确性：对照 docs/spec（模块卡、共用规范、rulings.md）核对行为；找边界输入、错误码、状态流转、金额与时间处理上的错误。',
  security: '安全与租户隔离：行级安全与跨租户访问、权限与信任等级、输入校验、敏感数据的存储与日志、对外副作用的幂等与审计、供应链（依赖来源与许可）。',
  tests: '测试的有效性：在 $TMPDIR 的副本里做变异实验（逐处改坏实现），看现有测试能否抓到；抓不到的写成发现并说明该补什么测试；也找写错或自相矛盾的测试。',
  frontend: '前端：按 .claude/skills/modern-web-guidance/SKILL.md 查改动涉及的界面能力的指南并对照实现；无障碍（WCAG 2.2 AA）、键盘操作、触屏点击目标、中英文文案、窄屏不溢出。',
  ops: '运行与恢复：失败与重试、超时、并发与锁、崩溃后的状态、日志与可观测性、备份与恢复路径。',
}
const LENSES = (Array.isArray(A.lenses) && A.lenses.length ? A.lenses : ['spec', 'security', 'tests']).filter((k) => LENS_TEXT[k])
if (LENSES.length === 0) throw new Error(`args.lenses 只能取 ${Object.keys(LENS_TEXT).join('、')}`)

const FINDING = {
  type: 'object',
  required: ['severity', 'file', 'summary', 'evidence', 'how_verified'],
  properties: {
    severity: { type: 'string', enum: ['high', 'medium', 'low'] },
    file: { type: 'string' },
    line: { type: 'integer' },
    summary: { type: 'string' },
    evidence: { type: 'string' },
    how_verified: { type: 'string', enum: ['实测', '读代码推断'] },
    suggested_fix: { type: 'string' },
  },
}
const REVIEW_SCHEMA = { type: 'object', required: ['findings', 'checked'], properties: { findings: { type: 'array', items: FINDING }, checked: { type: 'array', items: { type: 'string' } } } }
const VERDICT_SCHEMA = { type: 'object', required: ['real', 'reason'], properties: { real: { type: 'boolean' }, reason: { type: 'string' } } }

const COMMON = `项目根目录：/Users/shao/外贸站群。用简体中文写结论。
## 约束
- 不要修改项目目录里的任何文件，不要运行 tools/eng 的写命令，不要提交。实验脚本与项目副本放在 $TMPDIR 下你自己新建的目录里。
- 测试用包目录里的 ./node_modules/.bin/vitest run，类型检查用 ./node_modules/.bin/tsc -p tsconfig.json --noEmit；不要用 pnpm exec 或 npx（会尝试联网）。stderr 里的 “failed to copy trust settings” 是沙盒噪声。
- 小步推进，一次一个实验；不要很长的思考。每条结论写明“实测”还是“读代码推断”，不确定的不要报成确定。`

const reviewPrompt = (lens) => `${COMMON}

## 你的角色：独立审查者（视角：${lens}）
审查对象：${TITLE}
范围：${PATHS.join('、')}
${CONTEXT ? `背景：${CONTEXT}\n` : ''}${LENS_TEXT[lens]}
返回 findings（按严重程度排序）与 checked（你实际核对过的事项）。`

const verifyPrompt = (f) => `${COMMON}

## 你的角色：反驳者
有人在审查“${TITLE}”时报了一条 ${f.severity} 级发现，你的任务是尽力证明它不成立：
- 文件：${f.file}${f.line ? `:${f.line}` : ''}
- 发现：${f.summary}
- 证据：${f.evidence}
自己读代码，必要时在 $TMPDIR 的副本里做实验。只有确认它确实存在并且确实是问题时才返回 real=true；拿不准就返回 real=false 并写明原因。`

phase('Review')
const reviews = await parallel(LENSES.map((lens) => () => agent(reviewPrompt(lens), { label: `review:${lens}`, phase: 'Review', schema: REVIEW_SCHEMA, model: MODEL, effort: 'high' }).then((r) => (r ? { lens, ...r } : null))))
const ok = reviews.filter(Boolean)
const all = ok.flatMap((r) => r.findings.map((f) => ({ ...f, lens: r.lens })))
const toVerify = all.filter((f) => f.severity !== 'low')
log(`${ok.length}/${LENSES.length} 名审查者交回结果，共 ${all.length} 条发现，其中 ${toVerify.length} 条高、中级要核验`)

phase('Verify')
const verdicts = await parallel(toVerify.map((f, i) => () => agent(verifyPrompt(f), { label: `verify:${i + 1}`, phase: 'Verify', schema: VERDICT_SCHEMA, model: MODEL, effort: 'medium' })))
// 按下标对回原发现：反驳者失败（返回空）的发现原样列进 unverified，交总控自己判断，不能丢
const pick = (want) => toVerify.flatMap((f, i) => {
  const v = verdicts[i]
  if (want === 'confirmed' && v && v.real === true) return [{ ...f, verify_reason: v.reason }]
  if (want === 'refuted' && v && v.real === false) return [{ ...f, refuted_because: v.reason }]
  if (want === 'unverified' && !(v && typeof v.real === 'boolean')) return [{ ...f, unverified_because: '反驳者没有给出结论（Agent 失败或被跳过）' }]
  return []
})
const unverified = pick('unverified')
if (unverified.length) log(`${unverified.length} 条高、中级发现没能核验，原样交回总控`)

return {
  title: TITLE,
  reviewers_ok: ok.length,
  reviewers_total: LENSES.length,
  confirmed: pick('confirmed'),
  refuted: pick('refuted'),
  unverified,
  low: all.filter((f) => f.severity === 'low'),
  checked: ok.map((r) => ({ lens: r.lens, checked: r.checked })),
}
