export const meta = {
  name: 'module-pipeline',
  description: '模块开发流水线：独立写验收测试 → 实现（不许改测试）→ 多视角独立审查与反驳核验 → 有上限的修复 → 交总控验收',
  whenToUse:
    '按 docs/spec/modules 的模块卡实现一个或几个模块时。args: { modules: ["A1"], where?: "代码放在哪些目录的说明", ui?: true（默认开：多数模块都有后台界面；纯后端模块传 false）, maxFixRounds?: 2, parallel?: false, model?: "完整模型 ID；传了就所有步骤统一用它，不传时写测试、裁定、审查、核验用 claude-opus-5-5，实现与修复用 claude-sonnet-5-5", notes?: "总控补充的要求" }',
  phases: [
    { title: 'Tests', detail: '不负责实现的 Agent 按模块卡写验收测试，交出测试文件的 sha256' },
    { title: 'Implement', detail: '实现者让测试全绿；不许改测试，有异议写进 test_disputes' },
    { title: 'Disputes', detail: '只有测试作者能改测试：逐条裁定实现者的异议' },
    { title: 'Review', detail: '规格与正确性、安全与租户隔离（界面模块再加前端指南）三个视角；重要发现逐条反驳核验' },
    { title: 'Fix', detail: '按核验成立的发现修复，最多 maxFixRounds 轮' },
  ],
}

// ---------------------------------------------------------------- 输入
// 终止条件：每个模块在“没有核验成立的高、中级发现”或“修复轮数用完”时结束；任何一步的 Agent 失败（返回空）就停在那一步并报告。
// 重试上限：测试异议最多裁定 1 轮；修复最多 maxFixRounds 轮（默认 2，上限 3）。不做无条件重试。
const A = args || {}
const MODULES = Array.isArray(A.modules) ? A.modules.filter((m) => typeof m === 'string' && /^[A-J]\d{1,2}$/.test(m)) : []
if (MODULES.length === 0) throw new Error('args.modules 必填，写模块编号，例如 { modules: ["A1", "A2"] }')
// 按步骤分档（CLAUDE.md 第 5 节）：写测试、裁定异议、审查、核验用 Opus；实现与修复用 Sonnet。传了 args.model 时所有步骤统一用它
const TIER = { strong: 'claude-opus-5-5', build: 'claude-sonnet-5-5' }
const pick = (tier) => (typeof A.model === 'string' && A.model ? A.model : TIER[tier])
const MAX_FIX = Number.isInteger(A.maxFixRounds) ? Math.max(0, Math.min(A.maxFixRounds, 3)) : 2
// 多数模块都有后台界面（模块完成标准要求后台文案中英文齐全），所以默认按有界面处理；纯后端模块显式传 ui: false
const UI = A.ui !== false
const WHERE = typeof A.where === 'string' && A.where ? A.where : '按 docs/ARCHITECTURE.md 第 3 节的包划分放代码；模块之间只经 packages/core 导出的接口调用。'
const NOTES = typeof A.notes === 'string' ? A.notes : ''

const ROOT = '/Users/shao/外贸站群'
const COMMON = `项目根目录：${ROOT}。全程用简体中文写说明和注释。
## 通用约束
- 规格以 docs/spec/ 为准：00-共用规范.md、modules/ 下的模块卡、rulings.md（已有的规格裁定）。需求基线是 claude/方案/外贸AI建站平台-开发方案-V4.4.md。规格没写清的不要臆造，写进结果里的问题清单。
- 代码位置：${WHERE}
- 不要运行 tools/eng 的写命令，不要提交，不要改 .claude/、CLAUDE.md、docs/spec/。
- 测试命令：在包目录里用 ./node_modules/.bin/vitest run；类型检查用 ./node_modules/.bin/tsc -p tsconfig.json --noEmit。不要用 pnpm exec 或 npx（会尝试联网）。stderr 里的 “failed to copy trust settings” 是沙盒噪声。数据库测试默认用进程内 PGlite。
- 小步推进：写一个文件、跑一次，再写下一个。不要一口气生成大量代码再调试，也不要很长的思考。${NOTES ? `\n- 总控补充：${NOTES}` : ''}`

const FILE_HASH = { type: 'object', required: ['path', 'sha256'], properties: { path: { type: 'string' }, sha256: { type: 'string' } } }
const TESTS_SCHEMA = {
  type: 'object',
  required: ['test_files', 'test_count', 'covered_points', 'spec_questions'],
  properties: {
    test_files: { type: 'array', items: FILE_HASH },
    test_count: { type: 'integer' },
    covered_points: { type: 'array', items: { type: 'object', required: ['id', 'tests'], properties: { id: { type: 'string' }, tests: { type: 'array', items: { type: 'string' } } } } },
    spec_questions: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
}
const IMPL_SCHEMA = {
  type: 'object',
  required: ['files', 'test_summary', 'typecheck_ok', 'test_disputes'],
  properties: {
    files: { type: 'array', items: { type: 'string' } },
    test_summary: { type: 'object', required: ['passed', 'failed'], properties: { passed: { type: 'integer' }, failed: { type: 'integer' }, command: { type: 'string' } } },
    typecheck_ok: { type: 'boolean' },
    test_disputes: { type: 'array', items: { type: 'object', required: ['test', 'reason'], properties: { test: { type: 'string' }, reason: { type: 'string' } } } },
    guidance_used: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
}
const DISPUTE_SCHEMA = {
  type: 'object',
  required: ['rulings', 'test_files'],
  properties: {
    rulings: { type: 'array', items: { type: 'object', required: ['test', 'decision', 'reason'], properties: { test: { type: 'string' }, decision: { type: 'string', enum: ['test_fixed', 'test_kept'] }, reason: { type: 'string' } } } },
    test_files: { type: 'array', items: FILE_HASH },
  },
}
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
// tests_untouched 必填：审查者漏填时不能当成“测试没被改过”
const REVIEW_SCHEMA = { type: 'object', required: ['findings', 'checked', 'tests_untouched'], properties: { findings: { type: 'array', items: FINDING }, checked: { type: 'array', items: { type: 'string' } }, tests_untouched: { type: 'boolean' } } }
const VERDICT_SCHEMA = { type: 'object', required: ['real', 'reason'], properties: { real: { type: 'boolean' }, reason: { type: 'string' } } }
const FIX_SCHEMA = {
  type: 'object',
  required: ['fixed', 'not_fixed', 'test_summary'],
  properties: {
    fixed: { type: 'array', items: { type: 'string' } },
    not_fixed: { type: 'array', items: { type: 'object', required: ['summary', 'reason'], properties: { summary: { type: 'string' }, reason: { type: 'string' } } } },
    test_summary: { type: 'object', required: ['passed', 'failed'], properties: { passed: { type: 'integer' }, failed: { type: 'integer' } } },
  },
}

const card = (m) => `docs/spec/modules/ 下以 ${m}- 开头的模块卡`
const hashList = (files) => files.map((f) => `${f.path}  sha256=${f.sha256}`).join('\n')
const frontend = UI ? '\n- 这个模块有界面：写或改前端代码之前按 .claude/skills/modern-web-guidance/SKILL.md 查现代 Web 指南（node tools/dev/mwg.mjs search / retrieve），结果里的 guidance_used 列出用到的指南 id。' : ''

const testsPrompt = (m) => `${COMMON}

## 你的角色：验收测试作者（你不负责实现，也不要写实现代码）
为模块 ${m} 写验收测试。先读${card(m)}（功能点、数据、验收三栏都读）、共用规范第 3 节的“每个模块的完成标准”、rulings.md 里相关的裁定，再看现有代码的接口（packages/core、packages/db 等）以便测试能调用。
- 本轮（R1、R2）的每个功能点至少一条测试；模块卡“验收”一栏逐条有测试。
- 必须有：跨租户测试（另一个租户读不到、改不了）；关键动作写审计日志的测试；后台文案中英文齐全的测试（有界面或通知时）。
- 期望值来自规格，不来自你对实现的猜测。实现还不存在时测试应当失败（这是对的）。
- 写完计算每个测试文件的 sha256（shasum -a 256），连同路径一起放进 test_files。实现者不许改这些文件。`

const implPrompt = (m, t) => `${COMMON}

## 你的角色：实现者
实现模块 ${m}，让下面这些验收测试全部通过。先读${card(m)}和这些测试。
测试文件（不许修改，改了会被审查发现并退回）：
${hashList(t.test_files)}
- 不许为了让测试通过而删掉业务校验、安全控制或租户隔离；新表要带 tenant_id、行级安全策略并登记（见 docs/DATABASE.md）；对外副作用经工作流并带幂等键；外部服务经 packages/adapters。
- 认为某条测试本身写错了（与规格矛盾、不可能同时满足），不要改它，写进 test_disputes 并说明理由。${frontend}
- 结束前跑全部测试与类型检查，如实填写 test_summary 与 typecheck_ok。`

const disputePrompt = (m, t, impl) => `${COMMON}

## 你的角色：验收测试作者（裁定实现者对测试的异议）
模块 ${m} 的实现者认为下面几条测试有问题：
${impl.test_disputes.map((d, i) => `${i + 1}. ${d.test}：${d.reason}`).join('\n')}
逐条对照${card(m)}与 rulings.md 判断：测试确实错了就改测试（decision=test_fixed）；测试是对的就保留（decision=test_kept）并说明实现应当怎样满足它。
只能改测试文件，不要碰实现代码。改完重新计算全部测试文件的 sha256，放进 test_files（原有文件：${t.test_files.map((f) => f.path).join('、')}）。`

const LENSES = [
  { key: 'spec', text: '规格与正确性：逐个功能点核对实现是否满足模块卡与裁定；找边界输入、错误码、状态流转、金额与时间处理上的错误；看测试有没有漏掉功能点。' },
  { key: 'security', text: '安全与租户隔离：行级安全与跨租户访问、权限矩阵与信任等级的落实、输入校验、敏感数据（个人数据、凭证）的存储与日志、对外副作用的幂等与审计、模型调用是否只经网关。' },
]
if (UI) LENSES.push({ key: 'frontend', text: '前端：按 .claude/skills/modern-web-guidance/SKILL.md 自己查改动涉及的界面能力的指南，对照实现；无障碍（WCAG 2.2 AA）、键盘操作、触屏点击目标、中英文文案齐全、窄屏不溢出。' })

const reviewPrompt = (m, lens, t) => `${COMMON}

## 你的角色：独立审查者（视角：${lens.key}）
审查模块 ${m} 的实现（实现者不是你）。${lens.text}
先读${card(m)}，再读实现与测试。可以在 $TMPDIR 下复制项目做变异实验（改坏实现，看测试能否抓到；抓不到的写成 low 级发现，说明该补什么测试）。不要修改项目目录里的文件。
另外核对测试文件没被实现者改过：逐个计算 sha256 与下面的值比对，把结果填进 tests_untouched。
${hashList(t.test_files)}
每条发现写清楚证据，标明“实测”还是“读代码推断”；不确定的不要报成确定。`

const verifyPrompt = (m, f) => `${COMMON}

## 你的角色：反驳者
有人对模块 ${m} 报了一条 ${f.severity} 级发现，你的任务是尽力证明它不成立。
- 文件：${f.file}${f.line ? `:${f.line}` : ''}
- 发现：${f.summary}
- 证据：${f.evidence}
自己读代码、必要时在 $TMPDIR 的副本里做实验。只有在你能确认它确实存在、并且确实是问题时才返回 real=true；拿不准就返回 real=false 并写明原因。不要修改项目目录里的文件。`

const fixPrompt = (m, t, findings, round) => `${COMMON}

## 你的角色：实现者（第 ${round} 轮修复）
独立审查对模块 ${m} 的实现提出了下面这些经过反驳核验仍然成立的问题，逐条修复：
${findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ''}：${f.summary}\n   证据：${f.evidence}${f.suggested_fix ? `\n   建议：${f.suggested_fix}` : ''}`).join('\n')}
测试文件仍然不许改：
${hashList(t.test_files)}
修不了或认为不该修的，写进 not_fixed 并说明理由。结束前跑全部测试与类型检查。`

// ---------------------------------------------------------------- 流程

const blocking = (fs) => fs.filter((f) => f.severity === 'high' || f.severity === 'medium')

async function reviewRound(m, t, round) {
  const reviews = await parallel(LENSES.map((lens) => () => agent(reviewPrompt(m, lens, t), { label: `review:${m}:${lens.key}:r${round}`, phase: 'Review', schema: REVIEW_SCHEMA, model: pick('strong'), effort: 'high' })))
  const ok = reviews.filter(Boolean)
  const all = ok.flatMap((r) => r.findings)
  // 只有明确填了 true 才算没改过；false 或没填都按“被改过或无法确认”处理
  const testsTouched = ok.some((r) => r.tests_untouched !== true)
  // 高、中级发现逐条交给反驳者核验；低级发现原样带回给总控
  const toVerify = blocking(all)
  const verdicts = await parallel(toVerify.map((f, i) => () => agent(verifyPrompt(m, f), { label: `verify:${m}:r${round}:${i + 1}`, phase: 'Review', schema: VERDICT_SCHEMA, model: pick('strong'), effort: 'medium' })))
  // 按下标对回原发现：反驳者失败（返回空）的发现不能丢，记为“未核验”，与成立的发现一样挡住放行
  const confirmed = []
  const refuted = []
  const unverified = []
  toVerify.forEach((f, i) => {
    const v = verdicts[i]
    if (v && v.real === true) confirmed.push({ ...f, verify_reason: v.reason })
    else if (v && v.real === false) refuted.push({ ...f, refuted_because: v.reason })
    else unverified.push({ ...f, unverified_because: '反驳者没有给出结论（Agent 失败或被跳过）' })
  })
  return { reviewers_ok: ok.length, reviewers_total: LENSES.length, confirmed, refuted, unverified, low: all.filter((f) => f.severity === 'low'), tests_touched: testsTouched }
}

/** 要修的发现：成立的，加上没能核验的（标明未核验，修复者可以说明理由不修） */
const toFix = (review) => [...review.confirmed, ...review.unverified.map((f) => ({ ...f, summary: `（未经反驳核验）${f.summary}` }))]

async function runModule(m) {
  log(`${m}：开始写验收测试`)
  let tests = await agent(testsPrompt(m), { label: `tests:${m}`, phase: 'Tests', schema: TESTS_SCHEMA, model: pick('strong'), effort: 'medium' })
  if (!tests) return { module: m, status: 'failed', stage: 'tests' }

  log(`${m}：${tests.test_count} 条测试，开始实现`)
  let impl = await agent(implPrompt(m, tests), { label: `implement:${m}`, phase: 'Implement', schema: IMPL_SCHEMA, model: pick('build'), effort: 'medium' })
  if (!impl) return { module: m, status: 'failed', stage: 'implement', tests }

  let disputes = null
  if (impl.test_disputes.length > 0) {
    log(`${m}：实现者对 ${impl.test_disputes.length} 条测试有异议，交测试作者裁定`)
    disputes = await agent(disputePrompt(m, tests, impl), { label: `disputes:${m}`, phase: 'Disputes', schema: DISPUTE_SCHEMA, model: pick('strong'), effort: 'medium' })
    if (!disputes) return { module: m, status: 'failed', stage: 'disputes', tests, impl }
    tests = { ...tests, test_files: disputes.test_files }
    const again = await agent(implPrompt(m, tests), { label: `implement:${m}:after-disputes`, phase: 'Implement', schema: IMPL_SCHEMA, model: pick('build'), effort: 'medium' })
    if (!again) return { module: m, status: 'failed', stage: 'implement-after-disputes', tests, impl, disputes }
    impl = again
  }

  let review = await reviewRound(m, tests, 0)
  const fixes = []
  let round = 0
  while ((toFix(review).length > 0 || review.tests_touched) && round < MAX_FIX) {
    round++
    log(`${m}：第 ${round} 轮修复（${review.confirmed.length} 条成立、${review.unverified.length} 条未核验的发现${review.tests_touched ? '，且测试文件被改动过或无法确认' : ''}）`)
    const items = review.tests_touched
      ? [...toFix(review), { severity: 'high', file: tests.test_files.map((f) => f.path).join('、'), summary: '测试文件被实现者改动过，或审查者无法确认（sha256 对不上或没有核对）', evidence: '审查者比对哈希', how_verified: '实测', suggested_fix: '核对测试文件与测试作者交付的哈希；被改过就恢复原样，改实现而不是改测试' }]
      : toFix(review)
    const fix = await agent(fixPrompt(m, tests, items, round), { label: `fix:${m}:r${round}`, phase: 'Fix', schema: FIX_SCHEMA, model: pick('build'), effort: 'medium' })
    fixes.push({ round, fix })
    if (!fix) break
    review = await reviewRound(m, tests, round)
  }

  const clean = review.confirmed.length === 0 && review.unverified.length === 0 && !review.tests_touched && review.reviewers_ok === review.reviewers_total
  log(`${m}：${clean ? '可交总控验收' : '需要总控处理'}`)
  return { module: m, status: clean ? 'ready_for_lead' : 'needs_lead', tests, impl, disputes, fix_rounds: fixes, final_review: review }
}

const results = []
if (A.parallel === true) {
  // 只有确定几个模块改的文件互不重叠时才并行（例如分属不同的包）
  results.push(...(await pipeline(MODULES, (m) => runModule(m))))
} else {
  for (const m of MODULES) results.push(await runModule(m))
}

return {
  modules: results.map((r) => (r ? { module: r.module, status: r.status, stage: r.stage ?? null } : null)),
  details: results,
  next_for_lead: '逐个模块：核对测试文件哈希与 git diff；把实现结果里的 guidance_used（现代 Web 指南 id）写进任务备注；用 node tools/eng/cli.mjs test run 留证据；task set --status passed；checkpoint save --commit；task set --status completed；render。',
}
