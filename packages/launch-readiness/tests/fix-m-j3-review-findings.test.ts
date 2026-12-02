// FIX-M-J3 反例验收测试（J2-03：由非实现方编写，实现方不得修改）。
// 针对 docs/engineering/reviews/M-J3-cross-review.md 的 6 条中级发现：门禁坏掉或输入不合格时必须判不通过。
//
// ===================== 接口约定（实现须按此提供可注入参数） =====================
// createQualityGateMatrixService(options?: QualityGateMatrixOptions)
//   options.repoRoot            绝对路径，默认仓库根；下面所有相对路径都相对它解析
//   options.specModulesDir      规格模块目录，默认 'docs/spec/modules'
//   options.testLocksDir        锁定清单目录，默认 '.eng/test-locks'；清单格式同 collab lock-tests：
//                               { schema:1, files:[{ path, sha256 }] }，sha256 为文件内容的十六进制摘要，
//                               摘要与文件当前内容不符视同未锁定
//   options.moduleAcceptanceMap 模块代码 → 测试文件相对路径列表，默认内置映射
//   options.pyramidLayers       [{ layer, triggerStage, sampleFiles }]，默认内置九层
//   options.modelEval           { cases:[{ caseId, input, expected }], predict(input) }，默认内置评测集与预测器
//
// 覆盖判定（auditSixtyModulesAcceptanceCoverage）：模块 covered 当且仅当
//   (a) 映射里至少一个测试文件存在、非空，且被某份锁定清单收录（摘要一致）；
//   (b) 这些“存在且已锁定”的文件合起来满足以下任一引用要求：
//       (b1) 规格 `## 验收` 一栏的每个条目都被引用。条目切分：该栏若有 `- ` 列表行则每行一条，
//            否则按 `；`、`;`、`。` 切分并去掉空段；第 n 条的引用编号为 `<模块>-AC<n>`（n 从 1 起）；
//       (b2) 规格“本轮要做的功能点”表中的每个编号（如 `A1-11`）都直接出现在测试里（表为空时此路不成立）。
//       两路都不满足即判未覆盖；只引用部分功能点、部分验收条目都不算。
//
// 金字塔判定（auditNineLayerTestPyramid）：某层 present 当且仅当每个样例文件
//   存在、非空、是测试文件（文件名 `*.test.ts` / `*.test.mjs`，普通脚本不算），至少有一个未被跳过的
//   `it(` / `test(` 用例（`describe.skip` 包住的、`it.skip` / `test.skip` / `.todo` 不算），
//   且在 CI 实际执行范围内：属于 pnpm-workspace.yaml 声明的工作区包、该包 package.json 的
//   `scripts.test` 运行 vitest；或被根 package.json 某脚本里 `node --test "<glob>"` 的 glob 命中。
//
// 隔离文案：verifyCrossTenantAcrossDbAndNineOssSystems / runFullJ3QualityGateSuite 的入参增加可选
//   engine（'pglite'|'bridge'|'real'），结果增加 engine 字段；前者结果增加
//   ossImplKinds: Record<系统名, 'builtin'|'sandbox'|'live'>。engine 不是 real 时不得称“真库”，
//   存在非 live 实现时不得称“真实开源系统/九大开源系统”，报告须写明“进程内”与 PGlite。
// ==========================================================================================

import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createQualityGateMatrixService, J3_PYRAMID_LAYERS } from '../src/index.ts'

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..')
const STAFF_ID = '33000000-2222-4000-8000-0000000000f3'
const NINE_OSS = ['chatwoot', 'hyperswitch', 'lago', 'langfuse', 'litellm', 'logto', 'novu', 'trigger-dev', 'umami'] as const

// 新接口尚未落地时用宽松类型调用，避免类型检查掩盖行为失败
// biome-ignore lint/suspicious/noExplicitAny: 测试先行，接口由实现补齐
type AnyFn = (...args: any[]) => any
const makeService = createQualityGateMatrixService as unknown as AnyFn

const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')

// ---------------------------------------------------------------- 临时仓库夹具
function writeRel(root: string, rel: string, content: string): void {
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function writeLocks(root: string, name: string, rels: readonly string[]): void {
  const files = rels.map((rel) => ({ path: rel, sha256: sha256(readFileSync(join(root, rel), 'utf8')) }))
  writeRel(root, `.eng/test-locks/${name}.json`, JSON.stringify({ schema: 1, created_at: '2026-12-02T00:00:00.000Z', files }, null, 2))
}

function specMd(code: string, title: string, featureCodes: readonly string[], acceptance: string): string {
  const rows = featureCodes.map((c) => `| ${c} | 功能 ${c} | 规则 | R1 |`).join('\n')
  return [
    `# ${code} ${title}`,
    '',
    '## 本轮要做的功能点',
    '',
    '| 编号 | 功能 | 规则与细节 | 期 |',
    '|---|---|---|---|',
    rows,
    '',
    '## 验收',
    '',
    acceptance,
    '',
    '## 完成的定义',
    '',
    '- [ ] 本卡“验收”一栏的每一条都有自动化测试，并且全绿。',
    '',
  ].join('\n')
}

const GOOD_TEST = (refs: string): string => `import { it, expect } from 'vitest'\n// 覆盖 ${refs}\nit('ok', () => { expect(1).toBe(1) })\n`

function makeTmpRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'fix-m-j3-'))
  writeRel(
    root,
    'package.json',
    JSON.stringify({
      name: 'fixture',
      private: true,
      scripts: { test: 'turbo run test', accept: 'node tools/accept/run.mjs', 'test:gates': 'node --test "tools/accept/tests/*.test.mjs"' },
    }),
  )
  writeRel(root, 'pnpm-workspace.yaml', "packages:\n  - 'pkgs/*'\n")
  writeRel(root, 'pkgs/demo/package.json', JSON.stringify({ name: '@fx/demo', private: true, scripts: { test: 'vitest run' } }))
  return root
}

const tmpRoots: string[] = []
afterAll(() => {
  for (const r of tmpRoots) rmSync(r, { recursive: true, force: true })
})

// ================================================================ 1. 覆盖判定
describe('FIX-M-J3 发现 1：模块覆盖必须按规格功能点与验收条目判定', () => {
  // X1：两个功能点、两条验收；Y1 作为对照组始终合格
  function coverageFixture(opts: { x1Test: string; x1Acceptance?: string; lockX1?: boolean; tamperAfterLock?: boolean; mapX1?: boolean }) {
    const root = makeTmpRoot()
    tmpRoots.push(root)
    writeRel(root, 'specs/X1-甲模块.md', specMd('X1', '甲模块', ['X1-01', 'X1-02'], opts.x1Acceptance ?? '询盘十秒内入库；越租户读取返回 404。'))
    writeRel(root, 'specs/Y1-乙模块.md', specMd('Y1', '乙模块', ['Y1-01'], '报价单金额以最小货币单位保存。'))
    writeRel(root, 'pkgs/demo/tests/x1.test.ts', opts.x1Test)
    writeRel(root, 'pkgs/demo/tests/y1.test.ts', GOOD_TEST('Y1-01 Y1-AC1'))
    writeLocks(root, 'locks-y1', ['pkgs/demo/tests/y1.test.ts'])
    if (opts.lockX1 !== false) writeLocks(root, 'locks-x1', ['pkgs/demo/tests/x1.test.ts'])
    if (opts.tamperAfterLock) writeRel(root, 'pkgs/demo/tests/x1.test.ts', `${opts.x1Test}\n// 锁定后被改动\n`)
    const map: Record<string, string[]> = { Y1: ['pkgs/demo/tests/y1.test.ts'] }
    if (opts.mapX1 !== false) map.X1 = ['pkgs/demo/tests/x1.test.ts']
    const svc = makeService({ repoRoot: root, specModulesDir: 'specs', testLocksDir: '.eng/test-locks', moduleAcceptanceMap: map })
    return svc.auditSixtyModulesAcceptanceCoverage() as {
      totalModules: number
      coveredModules: number
      uncoveredModuleCodes: string[]
      modules: { moduleCode: string; covered: boolean }[]
    }
  }
  const coveredOf = (r: { modules: { moduleCode: string; covered: boolean }[] }, code: string) => r.modules.find((m) => m.moduleCode === code)?.covered

  it('1.1 对照组：引用功能点与全部验收条目且已锁定时两个模块都算覆盖（只读注入的规格目录）', () => {
    const r = coverageFixture({ x1Test: GOOD_TEST('X1-01 X1-AC1 X1-AC2') })
    expect(r.totalModules).toBe(2)
    expect(r.modules.map((m) => m.moduleCode).sort()).toEqual(['X1', 'Y1'])
    expect(coveredOf(r, 'X1')).toBe(true)
    expect(coveredOf(r, 'Y1')).toBe(true)
    expect(r.coveredModules).toBe(2)
    expect(r.uncoveredModuleCodes).toEqual([])
  })

  it('1.2 映射文件存在且已锁定，但不含该模块任何功能点编号或验收引用：判未覆盖', () => {
    const r = coverageFixture({ x1Test: GOOD_TEST('与本模块无关的 Z9-01 Z9-AC1') })
    expect(coveredOf(r, 'X1')).toBe(false)
    expect(coveredOf(r, 'Y1')).toBe(true)
    expect(r.uncoveredModuleCodes).toEqual(['X1'])
    expect(r.coveredModules).toBe(1)
  })

  it('1.3 删掉全部用例只留空文件：判未覆盖', () => {
    const r = coverageFixture({ x1Test: '' })
    expect(coveredOf(r, 'X1')).toBe(false)
    expect(r.uncoveredModuleCodes).toEqual(['X1'])
  })

  it('1.4 测试文件引用齐全但未被任何锁定清单收录：判未覆盖', () => {
    const r = coverageFixture({ x1Test: GOOD_TEST('X1-01 X1-AC1 X1-AC2'), lockX1: false })
    expect(coveredOf(r, 'X1')).toBe(false)
    expect(r.uncoveredModuleCodes).toEqual(['X1'])
  })

  it('1.5 锁定后文件被改动（摘要不符）：视同未锁定，判未覆盖', () => {
    const r = coverageFixture({ x1Test: GOOD_TEST('X1-01 X1-AC1 X1-AC2'), tamperAfterLock: true })
    expect(coveredOf(r, 'X1')).toBe(false)
    expect(r.uncoveredModuleCodes).toEqual(['X1'])
  })

  it('1.6 规格“验收”栏新增第三条而测试只引用前两条（功能点也只引用一部分）：判未覆盖', () => {
    const r = coverageFixture({
      x1Test: GOOD_TEST('X1-01 X1-AC1 X1-AC2'),
      x1Acceptance: '询盘十秒内入库；越租户读取返回 404；撤回授权后一分钟内停止发帖。',
    })
    expect(coveredOf(r, 'X1')).toBe(false)
    expect(r.uncoveredModuleCodes).toEqual(['X1'])
  })

  it('1.8 对照组：不写 AC 编号但直接引用全部功能点编号（X1-01、X1-02）时判覆盖', () => {
    const r = coverageFixture({ x1Test: GOOD_TEST('X1-01 X1-02') })
    expect(coveredOf(r, 'X1')).toBe(true)
    expect(r.uncoveredModuleCodes).toEqual([])
  })

  it('1.9 只引用部分功能点编号（缺 X1-02）且无 AC 编号：判未覆盖', () => {
    const r = coverageFixture({ x1Test: GOOD_TEST('X1-01') })
    expect(coveredOf(r, 'X1')).toBe(false)
    expect(r.uncoveredModuleCodes).toEqual(['X1'])
  })

  it('1.7 规格目录里有模块但映射未登记：判未覆盖', () => {
    const r = coverageFixture({ x1Test: GOOD_TEST('X1-01 X1-AC1 X1-AC2'), mapX1: false })
    expect(coveredOf(r, 'X1')).toBe(false)
    expect(r.uncoveredModuleCodes).toEqual(['X1'])
  })
})

// ================================================================ 2. 金字塔
describe('FIX-M-J3 发现 2：金字塔每层样例必须是 CI 真正执行的有效测试', () => {
  function pyramidFixture(badLayer: string | null, badSample: { rel: string; content: string } | null) {
    const root = makeTmpRoot()
    tmpRoots.push(root)
    const layers = J3_PYRAMID_LAYERS.map((layer) => {
      const rel = `pkgs/demo/tests/${layer.toLowerCase()}.test.ts`
      writeRel(root, rel, GOOD_TEST(layer))
      return { layer, triggerStage: '每次提交（every_commit）', sampleFiles: [rel] }
    })
    if (badLayer && badSample) {
      writeRel(root, badSample.rel, badSample.content)
      const idx = layers.findIndex((l) => l.layer === badLayer)
      layers[idx] = { layer: badLayer as (typeof J3_PYRAMID_LAYERS)[number], triggerStage: '每次提交（every_commit）', sampleFiles: [badSample.rel] }
    }
    const svc = makeService({ repoRoot: root, pyramidLayers: layers })
    return svc.auditNineLayerTestPyramid() as {
      allNineLayersPresent: boolean
      layers: { layer: string; present: boolean }[]
    }
  }
  const presentOf = (r: { layers: { layer: string; present: boolean }[] }, layer: string) => r.layers.find((l) => l.layer === layer)?.present

  it('2.1 对照组：九层样例都是工作区包内 vitest 会执行的有效测试时全部通过', () => {
    const r = pyramidFixture(null, null)
    expect(r.layers).toHaveLength(9)
    expect(r.layers.every((l) => l.present)).toBe(true)
    expect(r.allNineLayersPresent).toBe(true)
  })

  const badCases: readonly [string, string, { rel: string; content: string }][] = [
    ['2.2 样例文件为空', 'UNIT', { rel: 'pkgs/demo/tests/empty.test.ts', content: '' }],
    [
      '2.3 样例只有 describe.skip',
      'DATABASE',
      {
        rel: 'pkgs/demo/tests/skipped.test.ts',
        content: "import { describe, it } from 'vitest'\ndescribe.skip('整组跳过', () => {\n  it('a', () => {})\n  it('b', () => {})\n})\n",
      },
    ],
    [
      '2.4 样例只有 it.skip / test.skip',
      'INTEGRATION',
      { rel: 'pkgs/demo/tests/itskip.test.ts', content: "import { it, test } from 'vitest'\nit.skip('a', () => {})\ntest.skip('b', () => {})\n" },
    ],
    ['2.5 样例不在任何 CI 执行范围（不属工作区包、无脚本引用）', 'E2E_CHAINS', { rel: 'orphan/tests/lonely.test.ts', content: GOOD_TEST('孤立文件') }],
    [
      '2.6 TYPE_AND_STATIC 层用普通脚本冒充样例（即便被 accept 脚本调用）',
      'TYPE_AND_STATIC',
      { rel: 'tools/accept/run.mjs', content: "console.log('run all gates')\nprocess.exit(0)\n" },
    ],
  ]

  for (const [title, layer, sample] of badCases) {
    it(`${title}：该层判不通过，其余层不受影响，总体不通过`, () => {
      const r = pyramidFixture(layer, sample)
      expect(presentOf(r, layer)).toBe(false)
      expect(r.layers.filter((l) => l.layer !== layer).every((l) => l.present)).toBe(true)
      expect(r.allNineLayersPresent).toBe(false)
    })
  }

  it('2.7 默认配置下 TYPE_AND_STATIC 层的样例必须是测试文件而不是普通脚本', () => {
    const r = makeService().auditNineLayerTestPyramid() as { layers: { layer: string; sampleFiles: string[] }[] }
    const tas = r.layers.find((l) => l.layer === 'TYPE_AND_STATIC')
    const files = tas?.sampleFiles ?? []
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) expect(f, `普通脚本不能充当测试样例：${f}`).toMatch(/\.test\.(ts|mjs)$/)
  })
})

// ================================================================ 3. 模型评估
describe('FIX-M-J3 发现 3：模型评估 scorer 必须真实比较 expected', () => {
  const cases = [
    { caseId: 'c1', input: { message: 'Need FOB quote for 500 LED highbay' }, expected: { intent: 'QUOTE_REQUEST' } },
    { caseId: 'c2', input: { message: 'Please quote 200 floodlights CIF' }, expected: { intent: 'QUOTE_REQUEST' } },
    { caseId: 'c3', input: { message: 'Cheap followers buy now spam' }, expected: { intent: 'SPAM' } },
    { caseId: 'c4', input: { message: 'Win a prize spam link' }, expected: { intent: 'SPAM' } },
  ]
  const honest = (input: { message: string }) => ({ intent: /spam/i.test(input.message) ? 'SPAM' : 'QUOTE_REQUEST' })

  it('3.1 对照组：预测与 expected 全部一致时 modelEvalPassed 为 true', async () => {
    const r = await makeService({ modelEval: { cases, predict: honest } }).verifyModelEvalAndAttackGates()
    expect(r.modelEvalPassed).toBe(true)
  })

  it('3.2 常量输出模型（一律 QUOTE_REQUEST，命中率 50%）：modelEvalPassed 与 passed 均为 false', async () => {
    const r = await makeService({ modelEval: { cases, predict: () => ({ intent: 'QUOTE_REQUEST' }) } }).verifyModelEvalAndAttackGates()
    expect(r.modelEvalPassed).toBe(false)
    expect(r.passed).toBe(false)
  })

  it('3.3 四条里只错一条（75% 低于 95% 门槛）：modelEvalPassed 为 false', async () => {
    const oneWrong = (input: { message: string }) => (input.message.startsWith('Win') ? { intent: 'QUOTE_REQUEST' } : honest(input))
    const r = await makeService({ modelEval: { cases, predict: oneWrong } }).verifyModelEvalAndAttackGates()
    expect(r.modelEvalPassed).toBe(false)
    expect(r.passed).toBe(false)
  })

  it('3.4 预测输出结构不符（缺 intent 字段）：modelEvalPassed 为 false', async () => {
    const r = await makeService({ modelEval: { cases, predict: () => ({ label: 'QUOTE_REQUEST' }) } }).verifyModelEvalAndAttackGates()
    expect(r.modelEvalPassed).toBe(false)
  })
})

// ================================================================ 4、5. 文案如实与 RLS 子项（PGlite）
describe('FIX-M-J3 发现 4/5 与低级发现：隔离结果如实标注实现类型，RLS 子项能测出策略缺失', () => {
  let t: TestDb
  const svc = () => makeService()

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    await t.admin.exec(`
      SET ROLE app_platform;
      SET app.staff_id = '${STAFF_ID}';
      SET app.access_reason = 'FIX-M-J3 反例验收预置平台员工';
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${STAFF_ID}', 'qa-fix-j3@platform-j3.example', 'FIX-M-J3 审计员', now());
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ID}', 'PLATFORM_ADMIN');
      RESET app.access_reason;
      RESET app.staff_id;
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    await t?.close()
  })

  it('4.1 隔离结果标明 engine=pglite 与九系统各自的实现类型；进程内适配器不得被标成 live', async () => {
    const r = await svc().verifyCrossTenantAcrossDbAndNineOssSystems({ db: t.db, staffId: STAFF_ID, engine: t.engine })
    expect(r.postgresRlsVerified).toBe(true)
    expect(r.engine).toBe('pglite')
    expect(r.ossImplKinds).toBeDefined()
    expect(Object.keys(r.ossImplKinds).sort()).toEqual([...NINE_OSS])
    for (const kind of Object.values(r.ossImplKinds)) expect(['builtin', 'sandbox', 'live']).toContain(kind)
    // createAdapterSuite() 默认全是进程内实现（评审实测 8 builtin + 1 sandbox）
    expect(Object.values(r.ossImplKinds).filter((k) => k === 'live')).toEqual([])
  }, 120_000)

  it('4.2 一键套件报告标 engine=pglite、写明“进程内”与 PGlite，不出现“真库”“真实开源系统”“九大开源系统”', async () => {
    const s = await svc().runFullJ3QualityGateSuite({ db: t.db, staffId: STAFF_ID, engine: t.engine })
    expect(s.engine).toBe('pglite')
    const md: string = s.markdownReport
    expect(md).toMatch(/pglite/i)
    expect(md).toContain('进程内')
    expect(md.replaceAll('未在真库', '')).not.toContain('真库')
    expect(md).not.toContain('真实开源系统')
    expect(md).not.toContain('九大开源系统')
  }, 180_000)

  it('4.3 QUALITY-GATES-GUIDE.md 不再把 PGlite/进程内实现称为真库或九大开源系统', () => {
    const guide = readFileSync(resolve(REPO_ROOT, 'docs/engineering/QUALITY-GATES-GUIDE.md'), 'utf8')
    expect(guide).toMatch(/PGlite/i)
    expect(guide).toContain('进程内')
    expect(guide.replaceAll('未在真库', '')).not.toContain('真库')
    expect(guide).not.toContain('九大开源系统')
  })

  it('5.1 brand 的 INSERT 策略被放宽为 WITH CHECK (true)（读、改仍受限）：门禁必须判 RLS 未通过', async () => {
    await t.admin.exec(`
      DROP POLICY tenant_isolation ON brand;
      CREATE POLICY j3fix_sel ON brand FOR SELECT TO app_user USING (tenant_id = app_tenant_id());
      CREATE POLICY j3fix_upd ON brand FOR UPDATE TO app_user USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
      CREATE POLICY j3fix_del ON brand FOR DELETE TO app_user USING (tenant_id = app_tenant_id());
      CREATE POLICY j3fix_ins ON brand FOR INSERT TO app_user WITH CHECK (true);
    `)
    const r = await svc().verifyCrossTenantAcrossDbAndNineOssSystems({ db: t.db, staffId: STAFF_ID, engine: t.engine })
    // 主键冲突不能被当成“越租户写入被拦截”
    expect(r.postgresRlsVerified).toBe(false)
  }, 120_000)

  it('5.2 brand 表关闭行级安全：门禁必须判 RLS 未通过', async () => {
    await t.admin.exec(`
      DROP POLICY IF EXISTS j3fix_ins ON brand;
      CREATE POLICY j3fix_ins ON brand FOR INSERT TO app_user WITH CHECK (tenant_id = app_tenant_id());
      ALTER TABLE brand NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE brand DISABLE ROW LEVEL SECURITY;
    `)
    const r = await svc().verifyCrossTenantAcrossDbAndNineOssSystems({ db: t.db, staffId: STAFF_ID, engine: t.engine })
    expect(r.postgresRlsVerified).toBe(false)
  }, 120_000)
})
