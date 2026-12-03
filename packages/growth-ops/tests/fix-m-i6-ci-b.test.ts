// FIX-M-I6-CI-B 独立验收测试（J2-03，非实现方编写）：供应链 CI 余项——扫描器镜像锁摘要、Semgrep 规则入库、接线核对加固。
// 依据：docs/engineering/fix-m-i6-ci-b-spec.md（A 镜像摘要、B 本地规则、C1-C8 审计加固、D2 验收）。
// 接口沿用 FIX-M-I6-CI：auditIncidentRunbooksAndSupplyChain({ repoRoot }) → { compliant, runbookCount, supplyChainGates, ciWiredGates, problems }。
// 做法：先造一个完全合规的临时仓库，再逐项只改一处构造绕过，断言对应闸门不在 ciWiredGates、problems 有点名该闸门的说明（C1-C5）。
// C6/C7（镜像摘要、Semgrep 规则来源）按规格只记 advisories，不影响接线判定（已锁定的 fix-m-i6-ci.test.ts 判这类构造合规，不推翻）。
// problems / advisories 不绑定具体文案，只要求非空且包含闸门 id。纯文件系统测试，不连库、不联网。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Db } from '@platform/db'
import { afterEach, describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

const ALL_GATES = ['dep-audit', 'image-scan', 'license-gate', 'secret-scan', 'static-analysis']
const ACCEPT_GATES = ['dep-audit', 'license-gate', 'secret-scan']

type AuditResult = {
  compliant: boolean
  runbookCount: number
  supplyChainGates: readonly string[]
  ciWiredGates: readonly string[]
  problems: readonly string[]
  advisories: readonly string[]
}

function audit(repoRoot?: string): AuditResult {
  const sec = createSecurityAndObservabilityService({ db: {} as unknown as Db }) as unknown as {
    auditIncidentRunbooksAndSupplyChain(opts?: { repoRoot?: string }): AuditResult
  }
  return repoRoot === undefined ? sec.auditIncidentRunbooksAndSupplyChain() : sec.auditIncidentRunbooksAndSupplyChain({ repoRoot })
}

const sorted = (xs: readonly string[] | undefined) => [...(xs ?? [])].sort()

// ---------- 合规基线夹具 ----------

const SEMGREP_IMG = 'semgrep/semgrep:1.97.0@sha256:a265d09a9ca712e6624aca09056304ce4314a695b7028d65c041dd53fd44c700'
const SEMGREP_IMG_UNPINNED = 'semgrep/semgrep:1.97.0'
const TRIVY_IMG = 'aquasec/trivy:0.58.1@sha256:ab70a02200597efa04748f210f793936eb647cbcdb0ea69cc30b226d6f5a22c7'
const TRIVY_IMG_UNPINNED = 'aquasec/trivy:0.58.1'
const RULES_DIR = 'tools/accept/semgrep-rules/'

const RUNBOOKS: Record<string, string> = {
  '01-site-outage.md': '# 站点宕机\n\n步骤一：确认影响范围。\n',
  '02-data-breach.md': '# 数据泄露\n\n步骤一：隔离。\n',
  '03-payment-anomaly.md': '# 收款异常\n\n步骤一：暂停自动收款。\n',
  '04-social-account-ban.md': '# 社媒账号封禁\n\n步骤一：一键停发。\n',
  '05-model-provider-outage.md': '# 模型服务中断\n\n步骤一：切换备用。\n',
}

const GATE_SCRIPTS = ['tools/accept/dep-audit.mjs', 'tools/accept/license-gate.mjs', 'tools/accept/secret-scan.mjs']

const RUN_MJS_FULL = `#!/usr/bin/env node
// 全量验收：pnpm accept [--with-audit] [--skip a,b] [--only a,b]
const node = process.execPath
export function plan() {
  const steps = []
  steps.push({ name: 'lint', kind: 'lint', cwd: '.', cmd: 'biome', args: ['lint', '.'], required: true })
  steps.push({ name: 'gate:license', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/license-gate.mjs'], required: true })
  steps.push({ name: 'gate:secrets', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/secret-scan.mjs'], required: true })
  steps.push({ name: 'gate:audit', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/dep-audit.mjs', '--json'], required: true, optIn: '--with-audit' })
  steps.push({ name: 'check:engineering', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/check-engineering.mjs'], required: true })
  return steps
}
`

const AGENTS_CI_HEAD = `name: agents-ci

on:
  pull_request:
    branches: [main]

permissions:
  contents: read

jobs:
  agents-ci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - name: 安装依赖
        run: pnpm install --frozen-lockfile
`

const STEP_ACCEPT = `      - name: 全量验收（含依赖漏洞扫描）
        run: pnpm accept --with-audit
`

function semgrepStep(opts: { image?: string; configs?: string; extra?: string; tail?: string } = {}): string {
  const image = opts.image ?? SEMGREP_IMG
  const configs = opts.configs ?? `--config ${RULES_DIR}`
  return `      - name: 静态分析（Semgrep）
${opts.extra ?? ''}        run: |
          docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/src:ro" -w /src ${image} \\
            semgrep scan ${configs} --severity ERROR --error --metrics=off${opts.tail ?? ''}
`
}

const STEP_SEMGREP = semgrepStep()

const AGENTS_CI_FULL = AGENTS_CI_HEAD + STEP_ACCEPT + STEP_SEMGREP

const SUPPLY_CHAIN_HEAD = `name: supply-chain

on:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  image-scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
`

function trivyStep(image = TRIVY_IMG): string {
  return `      - name: 扫描自托管镜像（Trivy）
        run: |
          set -euo pipefail
          images=$(grep -E '^\\s*image:' infra/selfhosted/docker-compose.selfhosted.yml | awk '{print $2}')
          for img in $images; do
            docker run --rm -v trivy-cache:/root/.cache/trivy ${image} image --severity CRITICAL --exit-code 1 "$img"
          done
`
}

const SUPPLY_CHAIN_FULL = SUPPLY_CHAIN_HEAD + trivyStep()

const IMG_A = 'ghcr.io/example/alpha@sha256:' + 'a'.repeat(64)
const IMG_B = 'docker.io/example/beta@sha256:' + 'b'.repeat(64)
const COMPOSE_FULL = 'services:\n' + [IMG_A, IMG_B].map((img, i) => `  svc${i}:\n    image: ${img}\n    restart: unless-stopped\n`).join('')

const RULE_YML = `rules:
  - id: no-eval
    languages: [javascript, typescript]
    severity: ERROR
    message: 不要用 eval
    pattern: eval(...)
`

type Fixture = Record<string, string | null>

function fullFixture(): Fixture {
  const files: Fixture = {}
  for (const [name, text] of Object.entries(RUNBOOKS)) files[`docs/engineering/runbooks/${name}`] = text
  for (const p of GATE_SCRIPTS) files[p] = '#!/usr/bin/env node\nprocess.exit(0)\n'
  files['tools/accept/run.mjs'] = RUN_MJS_FULL
  files['tools/accept/semgrep-rules/javascript.yml'] = RULE_YML
  files['tools/accept/semgrep-rules/typescript.yml'] = RULE_YML
  files['tools/accept/semgrep-rules/nodejsscan.yml'] = RULE_YML
  files['tools/accept/semgrep-rules/README.md'] = '# Semgrep 规则\n\n来源：semgrep.dev；Semgrep Rules License v1.0，仅内部使用。\n'
  files['.github/workflows/agents-ci.yml'] = AGENTS_CI_FULL
  files['.github/workflows/supply-chain.yml'] = SUPPLY_CHAIN_FULL
  files['infra/selfhosted/docker-compose.selfhosted.yml'] = COMPOSE_FULL
  return files
}

const RULE_FILES_NULL: Fixture = {
  'tools/accept/semgrep-rules/javascript.yml': null,
  'tools/accept/semgrep-rules/typescript.yml': null,
  'tools/accept/semgrep-rules/nodejsscan.yml': null,
  'tools/accept/semgrep-rules/README.md': null,
}

const tempDirs: string[] = []

/** 写出夹具；值为 null 的路径不写；extraDirs 里的目录建成空目录 */
function makeRepo(overrides: Fixture = {}, extraDirs: string[] = []): string {
  const root = mkdtempSync(join(tmpdir(), 'fix-m-i6-ci-b-'))
  tempDirs.push(root)
  const files = { ...fullFixture(), ...overrides }
  for (const [rel, text] of Object.entries(files)) {
    if (text === null) continue
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, text, 'utf8')
  }
  for (const d of extraDirs) mkdirSync(join(root, d), { recursive: true })
  return root
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop() as string, { recursive: true, force: true })
})

function withCi(yml: string): Fixture {
  return { '.github/workflows/agents-ci.yml': yml }
}

/** 断言闸门没接线：不在 ciWiredGates、不合规、problems 有非空说明点名该闸门 */
function expectGateMissing(r: AuditResult, gate: string) {
  expect(r.ciWiredGates, `${gate} 不应算作已接线：${JSON.stringify(r.ciWiredGates)}`).not.toContain(gate)
  expect(r.compliant, `${gate} 未接线时不应合规`).toBe(false)
  const hits = r.problems.filter((p) => typeof p === 'string' && p.trim().length > 0 && p.includes(gate))
  expect(hits.length, `problems 应有点名 ${gate} 的说明：${JSON.stringify(r.problems)}`).toBeGreaterThan(0)
}

/** C6/C7：只记提示——闸门仍接线、仍合规、problems 为空，advisories 有点名该闸门的非空提示 */
function expectAdvisoryOnly(r: AuditResult, gate: string) {
  expect(sorted(r.ciWiredGates), `${gate} 只记提示，不应影响接线`).toEqual(ALL_GATES)
  expect(r.compliant, `${gate} 只记提示，不应影响合规：${JSON.stringify(r.problems)}`).toBe(true)
  expect(r.problems).toEqual([])
  expect(Array.isArray(r.advisories), 'advisories 应为数组').toBe(true)
  const hits = r.advisories.filter((a) => typeof a === 'string' && a.trim().length > 0 && a.includes(gate))
  expect(hits.length, `advisories 应有点名 ${gate} 的提示：${JSON.stringify(r.advisories)}`).toBeGreaterThan(0)
}

function expectOnlyMissing(r: AuditResult, missing: string[]) {
  for (const g of missing) expectGateMissing(r, g)
  expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES.filter((g) => !missing.includes(g)))
}

// ---------- 用例 ----------

describe('FIX-M-I6-CI-B · 基线', () => {
  it('完全合规的临时仓库（镜像锁摘要、本地规则目录、required: true、pnpm accept --with-audit）：五项全接线', () => {
    const r = audit(makeRepo())
    expect(r.problems).toEqual([])
    expect(r.advisories).toEqual([])
    expect(r.compliant).toBe(true)
    expect(r.runbookCount).toBe(5)
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
  })

  it('反向对照：行尾注释跟在真实命令后面不影响接线（pnpm accept --with-audit # 全量验收）', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 全量验收\n        run: pnpm accept --with-audit # 全量验收\n' + STEP_SEMGREP
    const r = audit(makeRepo(withCi(yml)))
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
    expect(r.compliant).toBe(true)
  })

  it('反向对照：if 为非恒假表达式、continue-on-error: false 的步骤照常算接线', () => {
    const yml =
      AGENTS_CI_HEAD +
      "      - name: 全量验收\n        if: ${{ github.event_name == 'pull_request' }}\n        continue-on-error: false\n        run: pnpm accept --with-audit\n" +
      STEP_SEMGREP
    const r = audit(makeRepo(withCi(yml)))
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
  })
})

describe('FIX-M-I6-CI-B · C1 不生效的步骤不算接线', () => {
  const cases: Array<[string, string]> = [
    ['continue-on-error: true', '        continue-on-error: true\n'],
    ['if: false', '        if: false\n'],
    ['if: ${{ false }}', '        if: ${{ false }}\n'],
    ['if: ${{ 0 }}', '        if: ${{ 0 }}\n'],
  ]
  for (const [label, line] of cases) {
    it(`pnpm accept 步骤带 ${label}：三项 accept 闸门都不算`, () => {
      const yml = AGENTS_CI_HEAD + `      - name: 全量验收\n${line}        run: pnpm accept --with-audit\n` + STEP_SEMGREP
      expectOnlyMissing(audit(makeRepo(withCi(yml))), ACCEPT_GATES)
    })
    it(`Semgrep 步骤带 ${label}：static-analysis 不算`, () => {
      const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ extra: line })
      expectOnlyMissing(audit(makeRepo(withCi(yml))), ['static-analysis'])
    })
  }

  it('Trivy 步骤带 continue-on-error: true：image-scan 不算', () => {
    const step = trivyStep().replace('        run: |\n', '        continue-on-error: true\n        run: |\n')
    const r = audit(makeRepo({ '.github/workflows/supply-chain.yml': SUPPLY_CHAIN_HEAD + step }))
    expectOnlyMissing(r, ['image-scan'])
  })
})

describe('FIX-M-I6-CI-B · C2 注释与引号里的命令不算调用', () => {
  it('run: echo "pnpm accept --with-audit"：三项 accept 闸门都不算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 全量验收\n        run: echo "pnpm accept --with-audit"\n' + STEP_SEMGREP
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ACCEPT_GATES)
  })

  it('run 块里 # pnpm accept 注释行：三项 accept 闸门都不算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 全量验收\n        run: |\n          # pnpm accept --with-audit\n          echo "以后再开"\n' + STEP_SEMGREP
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ACCEPT_GATES)
  })

  it('run: true # semgrep scan --config tools/accept/semgrep-rules/（行尾注释）：static-analysis 不算', () => {
    const yml =
      AGENTS_CI_HEAD + STEP_ACCEPT + `      - name: 静态分析（Semgrep）\n        run: true # docker run ${SEMGREP_IMG} semgrep scan --config ${RULES_DIR}\n`
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ['static-analysis'])
  })

  it("run: echo 'semgrep scan --config tools/accept/semgrep-rules/'：static-analysis 不算", () => {
    const yml =
      AGENTS_CI_HEAD + STEP_ACCEPT + `      - name: 静态分析（Semgrep）\n        run: echo 'docker run ${SEMGREP_IMG} semgrep scan --config ${RULES_DIR}'\n`
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ['static-analysis'])
  })
})

describe('FIX-M-I6-CI-B · C3 吞错写法不算接线', () => {
  const acceptCases: Array<[string, string]> = [
    ['|| true', '        run: pnpm accept --with-audit || true\n'],
    ['|| :', '        run: pnpm accept --with-audit || :\n'],
    ['|| exit 0', '        run: pnpm accept --with-audit || exit 0\n'],
    ['; true 结尾', '        run: pnpm accept --with-audit; true\n'],
    ['前面 set +e', '        run: |\n          set +e\n          pnpm accept --with-audit\n'],
  ]
  for (const [label, run] of acceptCases) {
    it(`pnpm accept ${label}：三项 accept 闸门都不算`, () => {
      const yml = AGENTS_CI_HEAD + `      - name: 全量验收\n${run}` + STEP_SEMGREP
      expectOnlyMissing(audit(makeRepo(withCi(yml))), ACCEPT_GATES)
    })
  }

  it('semgrep ... ; true：static-analysis 不算', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ tail: '; true' })
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ['static-analysis'])
  })

  it('semgrep ... || true：static-analysis 不算', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ tail: ' || true' })
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ['static-analysis'])
  })

  it('Semgrep 步骤前面 set +e：static-analysis 不算', () => {
    const step = STEP_SEMGREP.replace('        run: |\n', '        run: |\n          set +e\n')
    expect(step).not.toBe(STEP_SEMGREP)
    expectOnlyMissing(audit(makeRepo(withCi(AGENTS_CI_HEAD + STEP_ACCEPT + step))), ['static-analysis'])
  })
})

describe('FIX-M-I6-CI-B · C4 --skip / --only', () => {
  it('pnpm accept --with-audit --skip license-gate：license-gate 不算，secret-scan、dep-audit 仍算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 全量验收\n        run: pnpm accept --with-audit --skip license-gate\n' + STEP_SEMGREP
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ['license-gate'])
  })

  it('--skip 用 run.mjs 步骤名 gate:license：license-gate 不算，secret-scan 仍算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 全量验收\n        run: pnpm accept --with-audit --skip gate:license\n' + STEP_SEMGREP
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ['license-gate'])
  })

  it('--skip secret-scan：secret-scan 不算，license-gate 仍算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 全量验收\n        run: pnpm accept --with-audit --skip secret-scan\n' + STEP_SEMGREP
    expectOnlyMissing(audit(makeRepo(withCi(yml))), ['secret-scan'])
  })

  it('--only secret-scan：license-gate 不算，secret-scan 仍算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 全量验收\n        run: pnpm accept --with-audit --only secret-scan\n' + STEP_SEMGREP
    const r = audit(makeRepo(withCi(yml)))
    expectGateMissing(r, 'license-gate')
    expect(r.ciWiredGates).toContain('secret-scan')
    expect(r.ciWiredGates).toContain('static-analysis')
    expect(r.ciWiredGates).toContain('image-scan')
  })

  it('--only gate:secrets（步骤名）：license-gate 不算，secret-scan 仍算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 全量验收\n        run: pnpm accept --with-audit --only gate:secrets\n' + STEP_SEMGREP
    const r = audit(makeRepo(withCi(yml)))
    expectGateMissing(r, 'license-gate')
    expect(r.ciWiredGates).toContain('secret-scan')
  })
})

describe('FIX-M-I6-CI-B · C5 run.mjs 必过步骤以对象为单位', () => {
  it('license-gate 步骤 required: false、别的步骤 required: true：license-gate 不算（不能凑数）', () => {
    const runMjs = RUN_MJS_FULL.replace(
      "args: ['tools/accept/license-gate.mjs'], required: true })",
      "args: ['tools/accept/license-gate.mjs'], required: false })",
    )
    expect(runMjs).not.toBe(RUN_MJS_FULL)
    expectOnlyMissing(audit(makeRepo({ 'tools/accept/run.mjs': runMjs })), ['license-gate'])
  })

  it('license-gate 步骤缺 required、紧接下一行的别的对象有 required: true：license-gate 不算', () => {
    const runMjs = RUN_MJS_FULL.replace(
      "  steps.push({ name: 'gate:license', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/license-gate.mjs'], required: true })",
      "  steps.push({ name: 'gate:license', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/license-gate.mjs'] })",
    )
    expect(runMjs).not.toBe(RUN_MJS_FULL)
    expectOnlyMissing(audit(makeRepo({ 'tools/accept/run.mjs': runMjs })), ['license-gate'])
  })

  it('多行对象：license-gate.mjs 与 required: false 同一对象、下一个对象首行就是 required: true：license-gate 不算', () => {
    const runMjs = RUN_MJS_FULL.replace(
      "  steps.push({ name: 'gate:license', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/license-gate.mjs'], required: true })",
      "  steps.push({\n    name: 'gate:license',\n    args: ['tools/accept/license-gate.mjs'],\n    required: false,\n  })\n  steps.push({ required: true, name: 'noop', cmd: node, args: ['-e', '0'] })",
    )
    expect(runMjs).not.toBe(RUN_MJS_FULL)
    expectOnlyMissing(audit(makeRepo({ 'tools/accept/run.mjs': runMjs })), ['license-gate'])
  })

  it('反向对照：多行对象内 license-gate.mjs 与 required: true 同属一个对象：仍算接线', () => {
    const runMjs = RUN_MJS_FULL.replace(
      "  steps.push({ name: 'gate:license', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/license-gate.mjs'], required: true })",
      "  steps.push({\n    name: 'gate:license',\n    kind: 'gate',\n    cmd: node,\n    args: ['tools/accept/license-gate.mjs'],\n    required: true,\n  })",
    )
    expect(runMjs).not.toBe(RUN_MJS_FULL)
    const r = audit(makeRepo({ 'tools/accept/run.mjs': runMjs }))
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
  })
})

describe('FIX-M-I6-CI-B · C6 Semgrep 镜像摘要与规则来源只记提示', () => {
  it('Semgrep 镜像只有标签、没有 @sha256：static-analysis 仍接线，只记提示', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ image: SEMGREP_IMG_UNPINNED })
    expectAdvisoryOnly(audit(makeRepo(withCi(yml))), 'static-analysis')
  })

  it('--config p/javascript（远程规则包）：static-analysis 仍接线，只记提示', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ configs: '--config p/javascript' })
    expectAdvisoryOnly(audit(makeRepo(withCi(yml))), 'static-analysis')
  })

  it('本地目录与 p/typescript 混用：static-analysis 仍接线，只记提示', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ configs: `--config ${RULES_DIR} --config p/typescript` })
    expectAdvisoryOnly(audit(makeRepo(withCi(yml))), 'static-analysis')
  })

  it('--config r/javascript.lang.security.audit（远程单条规则）：static-analysis 仍接线，只记提示', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ configs: '--config r/javascript.lang.security.audit' })
    expectAdvisoryOnly(audit(makeRepo(withCi(yml))), 'static-analysis')
  })

  it('--config https://semgrep.dev/c/p/typescript：static-analysis 仍接线，只记提示', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ configs: '--config https://semgrep.dev/c/p/typescript' })
    expectAdvisoryOnly(audit(makeRepo(withCi(yml))), 'static-analysis')
  })

  it('--config=http://example.com/rules.yml（等号写法）：static-analysis 仍接线，只记提示', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ configs: '--config=http://example.com/rules.yml' })
    expectAdvisoryOnly(audit(makeRepo(withCi(yml))), 'static-analysis')
  })

  it('本地规则目录不存在：static-analysis 仍接线，只记提示', () => {
    expectAdvisoryOnly(audit(makeRepo(RULE_FILES_NULL)), 'static-analysis')
  })

  it('本地规则目录存在但为空：static-analysis 仍接线，只记提示', () => {
    expectAdvisoryOnly(audit(makeRepo(RULE_FILES_NULL, ['tools/accept/semgrep-rules'])), 'static-analysis')
  })

  it('本地规则目录只有 README.md、没有 .yml：static-analysis 仍接线，只记提示', () => {
    const r = audit(makeRepo({ ...RULE_FILES_NULL, 'tools/accept/semgrep-rules/README.md': '# 规则\n' }))
    expectAdvisoryOnly(r, 'static-analysis')
  })

  it('完全没有 --config：static-analysis 仍接线，只记提示', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT + semgrepStep({ configs: '' })
    expectAdvisoryOnly(audit(makeRepo(withCi(yml))), 'static-analysis')
  })
})

describe('FIX-M-I6-CI-B · C7 Trivy 镜像摘要只记提示', () => {
  it('Trivy 镜像只有标签、没有 @sha256：image-scan 仍接线，只记提示', () => {
    const r = audit(makeRepo({ '.github/workflows/supply-chain.yml': SUPPLY_CHAIN_HEAD + trivyStep(TRIVY_IMG_UNPINNED) }))
    expectAdvisoryOnly(r, 'image-scan')
  })

  it('Trivy 镜像是 latest（无标签无摘要）：image-scan 仍接线，只记提示', () => {
    const r = audit(makeRepo({ '.github/workflows/supply-chain.yml': SUPPLY_CHAIN_HEAD + trivyStep('aquasec/trivy') }))
    expectAdvisoryOnly(r, 'image-scan')
  })
})

describe('FIX-M-I6-CI-B · C8 真实仓库', () => {
  it('当前工作树（实现完成后）：compliant 为 true、五项全接线、problems 与 advisories 均为空', () => {
    const r = audit()
    expect(r.problems).toEqual([])
    expect(r.advisories).toEqual([])
    expect(r.compliant).toBe(true)
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
  })
})
