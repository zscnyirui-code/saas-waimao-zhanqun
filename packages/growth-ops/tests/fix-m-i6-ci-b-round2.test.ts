// FIX-M-I6-CI-B 第二轮独立验收测试（J2-03，非实现方编写）：安全预审发现接线核对仍可被常见写法绕过。
// 依据：docs/engineering/fix-m-i6-ci-b-spec.md（C1 不生效步骤、C2 注释/引号、C3 吞错、C4 --skip/--only）及其精神：
// 只有在 CI 里“确实会执行、失败会让作业失败”的调用才算接线；无法静态确定的写法一律保守判为未接线。
// 夹具构造复制自 fix-m-i6-ci-b.test.ts（已锁定，不改动）。纯文件系统测试，不连库、不联网。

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
  const root = mkdtempSync(join(tmpdir(), 'fix-m-i6-ci-b-r2-'))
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

// ---------- 第二轮用例 ----------

/** 把基线里的 pnpm accept 步骤整段替换成 step（step 为完整步骤文本，可为空串表示删除） */
function ciWithAccept(step: string): string {
  return AGENTS_CI_HEAD + step + STEP_SEMGREP
}

function repoWithAccept(step: string): string {
  return makeRepo(withCi(ciWithAccept(step)))
}

describe('FIX-M-I6-CI-B 第二轮 · 吞错写法不算接线', () => {
  const cases: Array<[string, string]> = [
    ['| tee x.log（无 pipefail，退出码取自 tee）', '      - name: 全量验收\n        run: pnpm accept --with-audit | tee x.log\n'],
    ['多行 run 块 || 换行 true', '      - name: 全量验收\n        run: |\n          pnpm accept --with-audit ||\n            true\n'],
    ['|| /bin/true', '      - name: 全量验收\n        run: pnpm accept --with-audit || /bin/true\n'],
    ['|| true;', '      - name: 全量验收\n        run: pnpm accept --with-audit || true;\n'],
    ['|| echo failed', '      - name: 全量验收\n        run: pnpm accept --with-audit || echo failed\n'],
    ['if pnpm accept ...; then echo ok; fi', '      - name: 全量验收\n        run: if pnpm accept --with-audit; then echo ok; fi\n'],
    ['! pnpm accept ...', '      - name: 全量验收\n        run: |\n          ! pnpm accept --with-audit\n          echo done\n'],
    ['前面 set +o errexit', '      - name: 全量验收\n        run: |\n          set +o errexit\n          pnpm accept --with-audit\n          echo done\n'],
  ]
  for (const [label, step] of cases) {
    it(`pnpm accept ${label}：三项 accept 闸门都不算`, () => {
      expectOnlyMissing(audit(repoWithAccept(step)), ACCEPT_GATES)
    })
  }
})

describe('FIX-M-I6-CI-B 第二轮 · YAML 写法不算接线', () => {
  const stepCases: Array<[string, string]> = [
    ['run: >- 折叠块 echo 换行 pnpm accept（折叠成 echo 的参数）', '      - name: 全量验收\n        run: >-\n          echo\n          pnpm accept --with-audit\n'],
    ['run: >- 折叠块 pnpm accept 换行 || true（折叠成同一行吞错）', '      - name: 全量验收\n        run: >-\n          pnpm accept --with-audit\n          || true\n'],
    ['if: >- 换行 false', '      - name: 全量验收\n        if: >-\n          false\n        run: pnpm accept --with-audit\n'],
    ['continue-on-error: >- 换行 true', '      - name: 全量验收\n        continue-on-error: >-\n          true\n        run: pnpm accept --with-audit\n'],
    ['if: always() && false', '      - name: 全量验收\n        if: always() && false\n        run: pnpm accept --with-audit\n'],
    ['env 下名为 run 的键（真实步骤已删除）', '      - name: 全量验收\n        uses: actions/github-script@v7\n        env:\n          run: pnpm accept --with-audit\n'],
    [
      '另一步骤 heredoc 正文里出现 run: pnpm accept（真实步骤已删除）',
      "      - name: 写说明\n        run: |\n          cat > /dev/null <<EOF\n          run: pnpm accept --with-audit\n          EOF\n",
    ],
  ]
  for (const [label, step] of stepCases) {
    it(`${label}：三项 accept 闸门都不算`, () => {
      expectOnlyMissing(audit(repoWithAccept(step)), ACCEPT_GATES)
    })
  }

  const jobCases: Array<[string, string]> = [
    ['job 级 if: false', '    if: false\n'],
    ['job 级 continue-on-error: true', '    continue-on-error: true\n'],
  ]
  for (const [label, line] of jobCases) {
    it(`${label}：同一作业里的三项 accept 闸门与 static-analysis 都不算，image-scan（另一工作流）仍算`, () => {
      const yml = AGENTS_CI_FULL.replace('    runs-on: ubuntu-latest\n', `${line}    runs-on: ubuntu-latest\n`)
      expect(yml).not.toBe(AGENTS_CI_FULL)
      expectOnlyMissing(audit(makeRepo(withCi(yml))), [...ACCEPT_GATES, 'static-analysis'])
    })
  }
})

describe('FIX-M-I6-CI-B 第二轮 · 命令写法', () => {
  it('只定义函数未调用 f(){ pnpm accept --with-audit; }：三项 accept 闸门都不算', () => {
    const step = '      - name: 全量验收\n        run: |\n          f(){ pnpm accept --with-audit; }\n'
    expectOnlyMissing(audit(repoWithAccept(step)), ACCEPT_GATES)
  })

  it("heredoc 正文 cat <<'EOF' … pnpm accept … EOF：三项 accept 闸门都不算", () => {
    const step = "      - name: 全量验收\n        run: |\n          cat <<'EOF'\n          pnpm accept --with-audit\n          EOF\n"
    expectOnlyMissing(audit(repoWithAccept(step)), ACCEPT_GATES)
  })

  it('--skip "gate:license,gate:secrets"（双引号）：license-gate、secret-scan 都不算，dep-audit 仍算', () => {
    const step = '      - name: 全量验收\n        run: pnpm accept --with-audit --skip "gate:license,gate:secrets"\n'
    expectOnlyMissing(audit(repoWithAccept(step)), ['license-gate', 'secret-scan'])
  })

  it("--skip 'gate:secrets'（单引号）：secret-scan 不算，license-gate、dep-audit 仍算", () => {
    const step = "      - name: 全量验收\n        run: pnpm accept --with-audit --skip 'gate:secrets'\n"
    expectOnlyMissing(audit(repoWithAccept(step)), ['secret-scan'])
  })

  it('--skip $S（变量，无法静态确定）：license-gate、secret-scan 都保守判为不算', () => {
    const step = '      - name: 全量验收\n        run: |\n          S=gate:license\n          pnpm accept --with-audit --skip $S\n'
    const r = audit(repoWithAccept(step))
    expectGateMissing(r, 'license-gate')
    expectGateMissing(r, 'secret-scan')
    expect(r.ciWiredGates).toContain('static-analysis')
    expect(r.ciWiredGates).toContain('image-scan')
  })
})

describe('FIX-M-I6-CI-B 第二轮 · 保留类（仍算接线）', () => {
  const keep: Array<[string, string]> = [
    ['正常 pnpm accept --with-audit', STEP_ACCEPT],
    ['最后一行单独 pnpm accept --with-audit && echo done', '      - name: 全量验收\n        run: |\n          echo start\n          pnpm accept --with-audit && echo done\n'],
    ['set -o pipefail 后接 pnpm accept --with-audit | tee x.log', '      - name: 全量验收\n        run: |\n          set -o pipefail\n          pnpm accept --with-audit | tee x.log\n'],
    ["if: ${{ github.event_name == 'pull_request' }}", "      - name: 全量验收\n        if: ${{ github.event_name == 'pull_request' }}\n        run: pnpm accept --with-audit\n"],
  ]
  for (const [label, step] of keep) {
    it(`${label}：五项全接线、合规`, () => {
      const r = audit(repoWithAccept(step))
      expect(r.problems).toEqual([])
      expect(r.compliant).toBe(true)
      expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
    })
  }
})

describe('FIX-M-I6-CI-B 第二轮 · ReDoS', () => {
  it('if: ${{ + 4000 个空格 + x 的步骤：审计在 500ms 内返回（不论结论）', () => {
    const yml = AGENTS_CI_FULL.replace(
      '      - name: 安装依赖\n',
      `      - name: 安装依赖\n        if: \${{${' '.repeat(4000)}x\n`,
    )
    expect(yml).not.toBe(AGENTS_CI_FULL)
    const root = makeRepo(withCi(yml))
    const t0 = performance.now()
    const r = audit(root)
    const ms = performance.now() - t0
    expect(typeof r.compliant).toBe('boolean')
    expect(ms, `审计耗时 ${ms.toFixed(0)}ms`).toBeLessThan(500)
  })
})

describe('FIX-M-I6-CI-B 第二轮 · static-analysis', () => {
  it('Semgrep 步骤只有 semgrep --version：static-analysis 不算', () => {
    const step = `      - name: 静态分析（Semgrep）\n        run: |\n          docker run --rm -v "$PWD:/src:ro" -w /src ${SEMGREP_IMG} semgrep --version\n`
    expectOnlyMissing(audit(makeRepo(withCi(AGENTS_CI_HEAD + STEP_ACCEPT + step))), ['static-analysis'])
  })

  it('semgrep scan 不带 --error（发现问题也退出 0）：static-analysis 不算', () => {
    const step = STEP_SEMGREP.replace(' --error', '')
    expect(step).not.toBe(STEP_SEMGREP)
    expectOnlyMissing(audit(makeRepo(withCi(AGENTS_CI_HEAD + STEP_ACCEPT + step))), ['static-analysis'])
  })
})
