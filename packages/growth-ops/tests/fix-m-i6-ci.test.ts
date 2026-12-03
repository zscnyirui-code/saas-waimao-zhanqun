// FIX-M-I6-CI 独立验收测试（J2-03，非实现方编写）：I6-07 供应链闸门必须真的接进 CI，不能只看脚本文件在不在。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-07 依赖漏洞扫描、静态分析、镜像扫描、许可与密钥闸门），
// 交叉评审 docs/engineering/reviews/M-I6-cross-review.md（第 77-81、92 行：auditIncidentRunbooksAndSupplyChain 只查文件存在即判合规）。
//
// 约定（接口）：
//   auditIncidentRunbooksAndSupplyChain(opts?: { repoRoot?: string }) 返回
//     { compliant, runbookCount, supplyChainGates, ciWiredGates, problems }
//   - repoRoot 缺省为仓库根（与已锁定的 m-i6-security-observability 测试保持兼容）。
//   - runbookCount：docs/engineering/runbooks 下 NN-*.md 且内容非空的文件数（原语义不变）。
//   - supplyChainGates：原语义不变，tools/accept 下存在的闸门脚本 id（dep-audit、license-gate、secret-scan）。
//   - ciWiredGates：真正接进 CI 的闸门 id，取值范围 dep-audit、license-gate、secret-scan、static-analysis、image-scan：
//       dep-audit      脚本存在；.github/workflows/agents-ci.yml 的 run 步骤调用 `pnpm accept --with-audit`
//                      （或直接 node tools/accept/dep-audit.mjs）；tools/accept/run.mjs 把 dep-audit.mjs 作为步骤。
//       license-gate   脚本存在；run.mjs 把 license-gate.mjs 作为必过步骤（required: true）；agents-ci 的 run 步骤跑 pnpm accept。
//       secret-scan    同上，对应 secret-scan.mjs。
//       static-analysis agents-ci.yml 有调用 semgrep 的 run 步骤。
//       image-scan     .github/workflows/ 下某个工作流的 run 步骤对 infra/selfhosted 编排里的镜像跑 trivy 的 image 子命令，
//                      且 infra/selfhosted/docker-compose.selfhosted.yml 里每个 image 都锁 @sha256 摘要。
//     只出现在注释（YAML 的 #、JS 的 //）或步骤 name 里不算接线。
//   - problems：中文说明，每条至少点名它涉及的闸门 id；镜像没锁摘要时点名该镜像引用。合规时为空数组。
//   - compliant = runbookCount >= 5 且五项全部在 ciWiredGates 里。
// 纯文件系统测试，不连数据库，不联网；临时目录在 afterEach 清理。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Db } from '@platform/db'
import { afterEach, describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

const ALL_GATES = ['dep-audit', 'image-scan', 'license-gate', 'secret-scan', 'static-analysis']

type AuditResult = {
  compliant: boolean
  runbookCount: number
  supplyChainGates: readonly string[]
  ciWiredGates: readonly string[]
  problems: readonly string[]
}

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

function audit(repoRoot?: string): AuditResult {
  const sec = svc() as unknown as { auditIncidentRunbooksAndSupplyChain(opts?: { repoRoot?: string }): AuditResult }
  return repoRoot === undefined ? sec.auditIncidentRunbooksAndSupplyChain() : sec.auditIncidentRunbooksAndSupplyChain({ repoRoot })
}

const sorted = (xs: readonly string[] | undefined) => [...(xs ?? [])].sort()

// ---------- 夹具：一个完整合规的最小仓库 ----------

const RUNBOOKS: Record<string, string> = {
  '01-site-outage.md': '# 站点宕机\n\n步骤一：确认影响范围。\n',
  '02-data-breach.md': '# 数据泄露\n\n步骤一：隔离。\n',
  '03-payment-anomaly.md': '# 收款异常\n\n步骤一：暂停自动收款。\n',
  '04-social-account-ban.md': '# 社媒账号封禁\n\n步骤一：一键停发。\n',
  '05-model-provider-outage.md': '# 模型服务中断\n\n步骤一：切换备用。\n',
}

const GATE_SCRIPTS = ['tools/accept/dep-audit.mjs', 'tools/accept/license-gate.mjs', 'tools/accept/secret-scan.mjs']

const RUN_MJS_FULL = `#!/usr/bin/env node
// 全量验收：pnpm accept [--with-audit]
const node = process.execPath
export function plan() {
  const steps = []
  steps.push({ name: 'gate:license', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/license-gate.mjs'], required: true })
  steps.push({ name: 'gate:secrets', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/secret-scan.mjs'], required: true })
  steps.push({ name: 'gate:audit', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/dep-audit.mjs', '--json'], required: true, optIn: '--with-audit' })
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
      - run: pnpm install --frozen-lockfile
`

const STEP_ACCEPT_WITH_AUDIT = `      - name: 全量验收（含依赖漏洞扫描）
        run: pnpm accept --with-audit
`

const STEP_ACCEPT_PLAIN = `      - name: 全量验收
        run: pnpm accept
`

const STEP_SEMGREP = `      - name: 静态分析
        run: |
          docker run --rm -v "$PWD:/src:ro" -w /src semgrep/semgrep:1.97.0 \\
            semgrep scan --config p/typescript --severity ERROR --error --metrics off
`

const AGENTS_CI_FULL = AGENTS_CI_HEAD + STEP_ACCEPT_WITH_AUDIT + STEP_SEMGREP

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

const STEP_TRIVY = `      - name: 扫描自托管镜像
        run: |
          set -euo pipefail
          images=$(grep -E '^\\s*image:' infra/selfhosted/docker-compose.selfhosted.yml | awk '{print $2}')
          for img in $images; do
            docker run --rm aquasec/trivy:0.58.1 image --severity CRITICAL --exit-code 1 "$img"
          done
`

const SUPPLY_CHAIN_FULL = SUPPLY_CHAIN_HEAD + STEP_TRIVY

const IMG_A = 'ghcr.io/example/alpha@sha256:' + 'a'.repeat(64)
const IMG_B = 'docker.io/example/beta@sha256:' + 'b'.repeat(64)

function composeWith(images: string[]): string {
  return (
    'services:\n' +
    images.map((img, i) => `  svc${i}:\n    image: ${img}\n    restart: unless-stopped\n`).join('')
  )
}

const COMPOSE_FULL = composeWith([IMG_A, IMG_B])

type Fixture = Record<string, string | null>

function fullFixture(): Fixture {
  const files: Fixture = {}
  for (const [name, text] of Object.entries(RUNBOOKS)) files[`docs/engineering/runbooks/${name}`] = text
  files['docs/engineering/runbooks/README.md'] = '# 应急手册索引\n'
  for (const p of GATE_SCRIPTS) files[p] = '#!/usr/bin/env node\nprocess.exit(0)\n'
  files['tools/accept/run.mjs'] = RUN_MJS_FULL
  files['.github/workflows/agents-ci.yml'] = AGENTS_CI_FULL
  files['.github/workflows/supply-chain.yml'] = SUPPLY_CHAIN_FULL
  files['infra/selfhosted/docker-compose.selfhosted.yml'] = COMPOSE_FULL
  return files
}

const tempDirs: string[] = []

/** 在临时目录里写出夹具；值为 null 的路径不写（用来构造缺失） */
function makeRepo(overrides: Fixture = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'fix-m-i6-ci-'))
  tempDirs.push(root)
  const files = { ...fullFixture(), ...overrides }
  for (const [rel, text] of Object.entries(files)) {
    if (text === null) continue
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, text, 'utf8')
  }
  return root
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop() as string, { recursive: true, force: true })
})

/** 断言某闸门没接线：不在 ciWiredGates，compliant=false，且 problems 里有条中文说明点名该闸门 */
function expectGateMissing(r: AuditResult, gate: string) {
  expect(r.compliant, `${gate} 缺失时不应合规`).toBe(false)
  expect(r.ciWiredGates, `${gate} 不应算作已接线`).not.toContain(gate)
  const hits = r.problems.filter((p) => p.includes(gate))
  expect(hits.length, `problems 应点名 ${gate}：${JSON.stringify(r.problems)}`).toBeGreaterThan(0)
  for (const p of hits) expect(p, '问题说明应为中文').toMatch(/[一-鿿]/)
}

function expectOthersWired(r: AuditResult, missing: string[]) {
  expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES.filter((g) => !missing.includes(g)))
}

// ---------- 用例 ----------

describe('FIX-M-I6-CI · 真实仓库（当前工作树）', () => {
  it('缺省 repoRoot 指向仓库根：五项闸门都已接进 CI，合规且没有问题', () => {
    const r = audit()
    expect(r.compliant).toBe(true)
    expect(r.runbookCount).toBe(5)
    expect(r.supplyChainGates).toEqual(['dep-audit', 'license-gate', 'secret-scan'])
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
    expect(r.problems).toEqual([])
  })
})

describe('FIX-M-I6-CI · 临时仓库：完整构造', () => {
  it('完整构造合规：五项全接线、problems 为空、原有字段语义不变', () => {
    const r = audit(makeRepo())
    expect(r.compliant).toBe(true)
    expect(r.runbookCount).toBe(5)
    expect(r.supplyChainGates).toEqual(['dep-audit', 'license-gate', 'secret-scan'])
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
    expect(r.problems).toEqual([])
  })

  it('镜像扫描放在别的工作流文件名里同样算数（“.github/workflows/ 下某工作流”）', () => {
    const r = audit(
      makeRepo({
        '.github/workflows/supply-chain.yml': null,
        '.github/workflows/image-vuln.yml': SUPPLY_CHAIN_FULL.replace('name: supply-chain', 'name: image-vuln'),
      }),
    )
    expect(r.compliant).toBe(true)
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
  })

  it('repoRoot 参数确实生效：传入的目录不是仓库根时，不会回落去读真实仓库', () => {
    const root = mkdtempSync(join(tmpdir(), 'fix-m-i6-ci-empty-'))
    tempDirs.push(root)
    const r = audit(root)
    expect(r.compliant).toBe(false)
    expect(r.runbookCount).toBe(0)
    expect(r.supplyChainGates).toEqual([])
    expect(r.ciWiredGates).toEqual([])
    for (const gate of ALL_GATES) {
      expect(r.problems.some((p) => p.includes(gate)), `空目录时 problems 应点名 ${gate}`).toBe(true)
    }
  })
})

describe('FIX-M-I6-CI · 只有文件、没接线不算合规（评审发现的原问题）', () => {
  it('三个闸门脚本和应急手册都在，但没有任何 CI 工作流：supplyChainGates 仍列三项，ciWiredGates 为空，不合规', () => {
    const r = audit(
      makeRepo({
        '.github/workflows/agents-ci.yml': null,
        '.github/workflows/supply-chain.yml': null,
      }),
    )
    expect(r.compliant).toBe(false)
    expect(r.runbookCount).toBe(5)
    expect(r.supplyChainGates).toEqual(['dep-audit', 'license-gate', 'secret-scan'])
    expect(r.ciWiredGates).toEqual([])
    for (const gate of ALL_GATES) expectGateMissing(r, gate)
  })

  it('run.mjs 不存在：dep-audit、license-gate、secret-scan 都不算接线', () => {
    const r = audit(makeRepo({ 'tools/accept/run.mjs': null }))
    for (const gate of ['dep-audit', 'license-gate', 'secret-scan']) expectGateMissing(r, gate)
    expectOthersWired(r, ['dep-audit', 'license-gate', 'secret-scan'])
  })
})

describe('FIX-M-I6-CI · dep-audit 依赖漏洞扫描', () => {
  it('agents-ci 只跑 pnpm accept、没带 --with-audit：dep-audit 不算接线，许可与密钥闸门仍算', () => {
    const r = audit(makeRepo({ '.github/workflows/agents-ci.yml': AGENTS_CI_HEAD + STEP_ACCEPT_PLAIN + STEP_SEMGREP }))
    expectGateMissing(r, 'dep-audit')
    expectOthersWired(r, ['dep-audit'])
  })

  it('`pnpm accept --with-audit` 只写在 YAML 注释里，真正的 run 是 pnpm accept：不算', () => {
    const yml =
      AGENTS_CI_HEAD +
      '      # TODO 以后改成 run: pnpm accept --with-audit\n' +
      '      # - run: node tools/accept/dep-audit.mjs\n' +
      STEP_ACCEPT_PLAIN +
      STEP_SEMGREP
    const r = audit(makeRepo({ '.github/workflows/agents-ci.yml': yml }))
    expectGateMissing(r, 'dep-audit')
    expectOthersWired(r, ['dep-audit'])
  })

  it('--with-audit 只出现在步骤 name 里、run 不带：不算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: pnpm accept --with-audit\n        run: pnpm accept\n' + STEP_SEMGREP
    const r = audit(makeRepo({ '.github/workflows/agents-ci.yml': yml }))
    expectGateMissing(r, 'dep-audit')
    expectOthersWired(r, ['dep-audit'])
  })

  it('agents-ci 带了 --with-audit，但 run.mjs 没有 dep-audit.mjs 步骤：不算', () => {
    const runMjs = RUN_MJS_FULL.split('\n')
      .filter((l) => !l.includes('dep-audit.mjs'))
      .join('\n')
    const r = audit(makeRepo({ 'tools/accept/run.mjs': runMjs }))
    expectGateMissing(r, 'dep-audit')
    expectOthersWired(r, ['dep-audit'])
  })

  it('run.mjs 里 dep-audit.mjs 步骤被 // 注释掉：不算', () => {
    const runMjs = RUN_MJS_FULL.replace("  steps.push({ name: 'gate:audit'", "  // steps.push({ name: 'gate:audit'")
    expect(runMjs).not.toBe(RUN_MJS_FULL)
    const r = audit(makeRepo({ 'tools/accept/run.mjs': runMjs }))
    expectGateMissing(r, 'dep-audit')
    expectOthersWired(r, ['dep-audit'])
  })

  it('接线都在但 dep-audit.mjs 脚本本身不存在：supplyChainGates 与 ciWiredGates 都不含 dep-audit', () => {
    const r = audit(makeRepo({ 'tools/accept/dep-audit.mjs': null }))
    expect(r.supplyChainGates).toEqual(['license-gate', 'secret-scan'])
    expectGateMissing(r, 'dep-audit')
    expectOthersWired(r, ['dep-audit'])
  })

  it('agents-ci 不跑 pnpm accept、只直接调 dep-audit.mjs：dep-audit 算接线，许可与密钥闸门不算', () => {
    const yml = AGENTS_CI_HEAD + '      - name: 依赖漏洞扫描\n        run: node tools/accept/dep-audit.mjs --json\n' + STEP_SEMGREP
    const r = audit(makeRepo({ '.github/workflows/agents-ci.yml': yml }))
    expect(r.ciWiredGates).toContain('dep-audit')
    expectGateMissing(r, 'license-gate')
    expectGateMissing(r, 'secret-scan')
    expectOthersWired(r, ['license-gate', 'secret-scan'])
  })
})

describe('FIX-M-I6-CI · license-gate / secret-scan 必过步骤', () => {
  it('run.mjs 里许可闸门是 required: false（非必过）：license-gate 不算接线', () => {
    const runMjs = RUN_MJS_FULL.replace("args: ['tools/accept/license-gate.mjs'], required: true", "args: ['tools/accept/license-gate.mjs'], required: false")
    expect(runMjs).not.toBe(RUN_MJS_FULL)
    const r = audit(makeRepo({ 'tools/accept/run.mjs': runMjs }))
    expectGateMissing(r, 'license-gate')
    expectOthersWired(r, ['license-gate'])
  })

  it('run.mjs 里密钥扫描步骤被 // 注释掉：secret-scan 不算接线', () => {
    const runMjs = RUN_MJS_FULL.replace("  steps.push({ name: 'gate:secrets'", "  // steps.push({ name: 'gate:secrets'")
    expect(runMjs).not.toBe(RUN_MJS_FULL)
    const r = audit(makeRepo({ 'tools/accept/run.mjs': runMjs }))
    expectGateMissing(r, 'secret-scan')
    expectOthersWired(r, ['secret-scan'])
  })

  it('secret-scan.mjs 脚本不存在：即使 run.mjs 引用了也不算', () => {
    const r = audit(makeRepo({ 'tools/accept/secret-scan.mjs': null }))
    expect(r.supplyChainGates).toEqual(['dep-audit', 'license-gate'])
    expectGateMissing(r, 'secret-scan')
    expectOthersWired(r, ['secret-scan'])
  })

  it('pnpm accept 只在 agents-ci 的注释里：三项 accept 闸门都不算', () => {
    const yml = AGENTS_CI_HEAD + '      # - run: pnpm accept --with-audit\n' + STEP_SEMGREP
    const r = audit(makeRepo({ '.github/workflows/agents-ci.yml': yml }))
    for (const gate of ['dep-audit', 'license-gate', 'secret-scan']) expectGateMissing(r, gate)
    expectOthersWired(r, ['dep-audit', 'license-gate', 'secret-scan'])
  })
})

describe('FIX-M-I6-CI · static-analysis（Semgrep）', () => {
  it('agents-ci 完全没有 semgrep：static-analysis 不算接线', () => {
    const r = audit(makeRepo({ '.github/workflows/agents-ci.yml': AGENTS_CI_HEAD + STEP_ACCEPT_WITH_AUDIT }))
    expectGateMissing(r, 'static-analysis')
    expectOthersWired(r, ['static-analysis'])
  })

  it('semgrep 只写在 YAML 注释里：不算', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT_WITH_AUDIT + '      # 静态分析（Semgrep）：run: semgrep scan --config p/typescript\n'
    const r = audit(makeRepo({ '.github/workflows/agents-ci.yml': yml }))
    expectGateMissing(r, 'static-analysis')
    expectOthersWired(r, ['static-analysis'])
  })

  it('步骤 name 叫 Semgrep，但 run 不调用 semgrep：不算', () => {
    const yml = AGENTS_CI_HEAD + STEP_ACCEPT_WITH_AUDIT + '      - name: 静态分析（semgrep）\n        run: echo "skip for now"\n'
    const r = audit(makeRepo({ '.github/workflows/agents-ci.yml': yml }))
    expectGateMissing(r, 'static-analysis')
    expectOthersWired(r, ['static-analysis'])
  })

  it('semgrep 只出现在别的工作流（不在 agents-ci）：不算', () => {
    const r = audit(
      makeRepo({
        '.github/workflows/agents-ci.yml': AGENTS_CI_HEAD + STEP_ACCEPT_WITH_AUDIT,
        '.github/workflows/supply-chain.yml': SUPPLY_CHAIN_FULL + STEP_SEMGREP,
      }),
    )
    expectGateMissing(r, 'static-analysis')
    expectOthersWired(r, ['static-analysis'])
  })
})

describe('FIX-M-I6-CI · image-scan（Trivy + 镜像摘要锁定）', () => {
  it('没有任何工作流跑 trivy：image-scan 不算接线', () => {
    const r = audit(makeRepo({ '.github/workflows/supply-chain.yml': null }))
    expectGateMissing(r, 'image-scan')
    expectOthersWired(r, ['image-scan'])
  })

  it('trivy 只写在 YAML 注释里：不算', () => {
    const yml =
      SUPPLY_CHAIN_HEAD +
      '      # 以后再开：docker run aquasec/trivy:0.58.1 image 扫 infra/selfhosted/docker-compose.selfhosted.yml 里的镜像\n' +
      '      - name: 占位\n        run: echo todo\n'
    const r = audit(makeRepo({ '.github/workflows/supply-chain.yml': yml }))
    expectGateMissing(r, 'image-scan')
    expectOthersWired(r, ['image-scan'])
  })

  it('trivy 扫的不是 infra/selfhosted 编排里的镜像（只扫一个写死的公共镜像）：不算', () => {
    const yml = SUPPLY_CHAIN_HEAD + '      - name: 扫一个镜像\n        run: docker run --rm aquasec/trivy:0.58.1 image alpine:3.20\n'
    const r = audit(makeRepo({ '.github/workflows/supply-chain.yml': yml }))
    expectGateMissing(r, 'image-scan')
    expectOthersWired(r, ['image-scan'])
  })

  it('compose 里有一个镜像只用标签、没锁 @sha256 摘要：不算，problems 点名该镜像', () => {
    const unpinned = 'docker.io/example/gamma:1.2.3'
    const r = audit(makeRepo({ 'infra/selfhosted/docker-compose.selfhosted.yml': composeWith([IMG_A, unpinned, IMG_B]) }))
    expectGateMissing(r, 'image-scan')
    expectOthersWired(r, ['image-scan'])
    expect(r.problems.some((p) => p.includes(unpinned)), `problems 应点名没锁摘要的镜像：${JSON.stringify(r.problems)}`).toBe(true)
  })

  it('compose 里镜像只写 latest（无标签也无摘要）：不算', () => {
    const r = audit(makeRepo({ 'infra/selfhosted/docker-compose.selfhosted.yml': composeWith([IMG_A, 'docker.io/example/delta']) }))
    expectGateMissing(r, 'image-scan')
    expectOthersWired(r, ['image-scan'])
  })

  it('compose 文件不存在：image-scan 不算接线', () => {
    const r = audit(makeRepo({ 'infra/selfhosted/docker-compose.selfhosted.yml': null }))
    expectGateMissing(r, 'image-scan')
    expectOthersWired(r, ['image-scan'])
  })
})

describe('FIX-M-I6-CI · 应急手册数量', () => {
  it('闸门全接线但只有 4 本非空应急手册：不合规，ciWiredGates 仍是五项', () => {
    const r = audit(makeRepo({ 'docs/engineering/runbooks/05-model-provider-outage.md': null }))
    expect(r.runbookCount).toBe(4)
    expect(r.compliant).toBe(false)
    expect(sorted(r.ciWiredGates)).toEqual(ALL_GATES)
  })

  it('空白内容的手册不计数（原语义不变）', () => {
    const r = audit(makeRepo({ 'docs/engineering/runbooks/03-payment-anomaly.md': '   \n\n' }))
    expect(r.runbookCount).toBe(4)
    expect(r.compliant).toBe(false)
  })
})
