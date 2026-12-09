import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { R1SelfHostedServiceKey, SelfHostedContainerSpec } from '../src/types.ts'

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..', '..')
const STACK_JSON_PATH = path.join(REPO_ROOT, 'infra', 'selfhosted', 'selfhosted-stack.json')
const REPORT_JSON_PATH = path.join(REPO_ROOT, 'infra', 'selfhosted', 'verification-report.json')
const RAW_EVIDENCE_REL_PATH = 'infra/selfhosted/verification-raw-evidence.json'
const RAW_EVIDENCE_JSON_PATH = path.join(REPO_ROOT, 'infra', 'selfhosted', 'verification-raw-evidence.json')
const VERIFY_STACK_SH_PATH = path.join(REPO_ROOT, 'infra', 'selfhosted', 'verify-stack.sh')
const DRILL_SCRIPT_PATH = path.join(REPO_ROOT, 'tools', 'accept', 'drill-selfhosted.mjs')

const EXPECTED_SYSTEMS: readonly R1SelfHostedServiceKey[] = [
  'logto',
  'litellm',
  'lago',
  'novu',
  'chatwoot',
  'trigger_dev',
  'umami',
  'langfuse',
  'hyperswitch',
]

const APP_CONTAINER_NAMES: readonly string[] = [
  'sh-logto',
  'sh-litellm',
  'sh-lago',
  'sh-novu',
  'sh-chatwoot',
  'sh-trigger',
  'sh-umami',
  'sh-langfuse',
  'sh-hyperswitch',
]

const REQUIRED_TRANSCRIPT_STEPS: readonly string[] = [
  'create',
  'action',
  'crossTenantDenied',
  'subResourceDelete',
  'tenantDelete',
  'tenantDeletedVerify',
  'peerVerify',
]

const ALLOWED_CROSS_TENANT_DENIED_STATUSES: readonly number[] = [401, 403, 404]

const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const IMAGE_WITH_SHA256_RE = /^[^@\s]+@sha256:([0-9a-f]{64})$/
const IPV4_LITERAL_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/
const FORBIDDEN_SENSITIVE_RE = new RegExp(['pass' + 'word', 'pass' + 'wd', 'sec' + 'ret'].join('|'), 'i')

interface StackDocument {
  readonly schemaVersion: string
  readonly services: readonly SelfHostedContainerSpec[]
}

interface HardenedVerificationSystemEntry {
  readonly system: R1SelfHostedServiceKey
  readonly containerId: string
  readonly image: string
  readonly tenantCreated: string
  readonly action: string
  readonly deletedStatus: number
  readonly peerStatus: number
  readonly ok: boolean
  readonly hardened?: boolean
  readonly subResourceDeleted?: boolean
  readonly subResourceZeroResidual?: boolean
  readonly crossTenantDeniedStatus?: number
}

interface HardenedVerificationReport {
  readonly verifiedAtIso: string
  readonly hostArch: 'x64' | 'arm64'
  readonly dockerVersion: string
  readonly composeVersion: string
  readonly allNinePassed: boolean
  readonly rawEvidenceFile?: string
  readonly rawEvidenceSha256?: string
  readonly systems: readonly HardenedVerificationSystemEntry[]
}

interface DockerInspectEvidence {
  readonly id: string
  readonly repoDigests: readonly string[]
  readonly capDrop: readonly string[]
  readonly securityOpt: readonly string[]
}

interface HttpTranscriptEntry {
  readonly step: string
  readonly method: string
  readonly path: string
  readonly status: number
}

interface RawEvidenceSystemEntry {
  readonly system: R1SelfHostedServiceKey
  readonly dockerInspect: DockerInspectEvidence
  readonly httpTranscript: readonly HttpTranscriptEntry[]
}

interface RawEvidenceDocument {
  readonly systems: readonly RawEvidenceSystemEntry[]
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function extractDigest(image: string): string {
  const match = IMAGE_WITH_SHA256_RE.exec(image.trim())
  return match?.[1] ?? ''
}

function loadStackSpecs(): ReadonlyMap<R1SelfHostedServiceKey, SelfHostedContainerSpec> {
  const raw = JSON.parse(fs.readFileSync(STACK_JSON_PATH, 'utf8')) as StackDocument
  const map = new Map<R1SelfHostedServiceKey, SelfHostedContainerSpec>()
  for (const svc of raw.services) {
    map.set(svc.key, svc)
  }
  return map
}

function buildHardenedFixture(): {
  report: HardenedVerificationReport
  rawEvidence: RawEvidenceDocument
} {
  const specMap = loadStackSpecs()
  const reportSystems: HardenedVerificationSystemEntry[] = []
  const rawSystems: RawEvidenceSystemEntry[] = []

  EXPECTED_SYSTEMS.forEach((sys, idx) => {
    const spec = specMap.get(sys)
    if (!spec) {
      throw new Error(`Missing stack spec for ${sys}`)
    }
    const hexDigit = (idx + 1).toString(16)
    const fullContainerId = `${hexDigit}a1b2c3d4e5f`.padEnd(64, '0')
    const shortContainerId = fullContainerId.slice(0, 12)
    const crossDeniedStatus = ALLOWED_CROSS_TENANT_DENIED_STATUSES[idx % ALLOWED_CROSS_TENANT_DENIED_STATUSES.length] ?? 403
    const deletedStatus = idx % 2 === 0 ? 404 : 401

    reportSystems.push({
      system: sys,
      containerId: shortContainerId,
      image: spec.imageWithDigest,
      tenantCreated: `tenant-alpha-${sys}`,
      action: `created resource in ${sys} and verified cross-tenant denial and zero residual`,
      deletedStatus,
      peerStatus: 200,
      ok: true,
      hardened: true,
      subResourceDeleted: true,
      subResourceZeroResidual: true,
      crossTenantDeniedStatus: crossDeniedStatus,
    })

    rawSystems.push({
      system: sys,
      dockerInspect: {
        id: fullContainerId,
        repoDigests: [spec.imageWithDigest],
        capDrop: ['ALL'],
        securityOpt: ['no-new-privileges:true'],
      },
      httpTranscript: [
        { step: 'create', method: 'POST', path: `/api/${sys}/tenants`, status: 201 },
        { step: 'action', method: 'POST', path: `/api/${sys}/resources`, status: 201 },
        { step: 'crossTenantDenied', method: 'GET', path: `/api/${sys}/tenants/peer`, status: crossDeniedStatus },
        { step: 'subResourceDelete', method: 'DELETE', path: `/api/${sys}/resources/sub-1`, status: 204 },
        { step: 'tenantDelete', method: 'DELETE', path: `/api/${sys}/tenants/alpha`, status: 204 },
        { step: 'tenantDeletedVerify', method: 'GET', path: `/api/${sys}/tenants/alpha`, status: deletedStatus },
        { step: 'peerVerify', method: 'GET', path: `/api/${sys}/tenants/peer`, status: 200 },
      ],
    })
  })

  return {
    report: {
      verifiedAtIso: '2026-12-09T09:30:00.000Z',
      hostArch: 'x64',
      dockerVersion: 'Docker version 27.3.1, build ce12230',
      composeVersion: 'Docker Compose version v2.29.7',
      allNinePassed: true,
      systems: reportSystems,
    },
    rawEvidence: {
      systems: rawSystems,
    },
  }
}

function runVerifyReportWithTempFiles(
  buildPayload: (rawPath: string) => { report: unknown; rawContent?: string },
): ReturnType<typeof spawnSync> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-frz07-hardening-'))
  const rawPath = path.join(tmpDir, 'verification-raw-evidence.json')
  const reportPath = path.join(tmpDir, 'verification-report.json')
  try {
    const { report, rawContent } = buildPayload(rawPath)
    if (rawContent !== undefined) {
      fs.writeFileSync(rawPath, rawContent, 'utf8')
    }
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
    return spawnSync(process.execPath, [DRILL_SCRIPT_PATH, '--verify-report', reportPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

function extractDockerRunBlock(script: string, containerName: string): string | null {
  const lines = script.split('\n')
  const startIdx = lines.findIndex(
    (line) => line.includes('docker run') && line.includes(`--name ${containerName}`),
  )
  if (startIdx < 0) return null

  const collected: string[] = []
  for (let i = startIdx; i < lines.length; i += 1) {
    const current = lines[i] ?? ''
    collected.push(current)
    if (!current.trimEnd().endsWith('\\')) {
      break
    }
  }
  return collected.join('\n')
}

function findHardeningVarNames(script: string): readonly string[] {
  const names: string[] = []
  const varDefRe = /^\s*([A-Z_][A-Z0-9_]*)=.*$/gm
  for (const match of script.matchAll(varDefRe)) {
    const fullLine = match[0]
    const varName = match[1]
    if (!varName) continue
    if (
      /--cap-drop(?:\s+|=)ALL/.test(fullLine) &&
      /--security-opt(?:\s+|=)no-new-privileges:true/.test(fullLine)
    ) {
      names.push(varName)
    }
  }
  return names
}

describe('FIX-FRZ-07 独立验收测试（F1/F2/F3/F4/F5/F11）', () => {
  it('F1: 仓库存在 verification-raw-evidence.json，报告绑定其路径与精确 SHA-256，且原始证据不含敏感词与 IPv4', () => {
    expect(fs.existsSync(REPORT_JSON_PATH)).toBe(true)
    expect(fs.existsSync(RAW_EVIDENCE_JSON_PATH)).toBe(true)

    const rawBuf = fs.readFileSync(RAW_EVIDENCE_JSON_PATH)
    const rawText = rawBuf.toString('utf8')
    expect(rawText).not.toMatch(FORBIDDEN_SENSITIVE_RE)
    expect(rawText).not.toMatch(IPV4_LITERAL_RE)

    const actualSha256 = sha256Buffer(rawBuf)
    const report = JSON.parse(fs.readFileSync(REPORT_JSON_PATH, 'utf8')) as HardenedVerificationReport

    expect(report.rawEvidenceFile).toBe(RAW_EVIDENCE_REL_PATH)
    expect(report.rawEvidenceSha256).toMatch(SHA256_HEX_RE)
    expect(report.rawEvidenceSha256).toBe(actualSha256)
  })

  it('F1: verification-raw-evidence.json 覆盖全部 9 个系统的 dockerInspect 与完整 7 步 httpTranscript', () => {
    expect(fs.existsSync(REPORT_JSON_PATH)).toBe(true)
    expect(fs.existsSync(RAW_EVIDENCE_JSON_PATH)).toBe(true)

    const report = JSON.parse(fs.readFileSync(REPORT_JSON_PATH, 'utf8')) as HardenedVerificationReport
    const rawDoc = JSON.parse(fs.readFileSync(RAW_EVIDENCE_JSON_PATH, 'utf8')) as RawEvidenceDocument
    const specMap = loadStackSpecs()

    expect(Array.isArray(rawDoc.systems)).toBe(true)
    expect(rawDoc.systems).toHaveLength(9)
    expect([...rawDoc.systems.map((item) => item.system)].sort()).toEqual([...EXPECTED_SYSTEMS].sort())

    const reportBySystem = new Map(report.systems.map((entry) => [entry.system, entry]))

    for (const rawEntry of rawDoc.systems) {
      const reportEntry = reportBySystem.get(rawEntry.system)
      const spec = specMap.get(rawEntry.system)
      expect(reportEntry).toBeDefined()
      expect(spec).toBeDefined()
      if (!reportEntry || !spec) continue

      const inspect = rawEntry.dockerInspect
      expect(inspect).toBeDefined()
      expect(inspect.id).toMatch(SHA256_HEX_RE)
      expect(inspect.id.slice(0, 12)).toBe(reportEntry.containerId)

      const expectedDigest = extractDigest(spec.imageWithDigest)
      expect(Array.isArray(inspect.repoDigests)).toBe(true)
      expect(
        inspect.repoDigests.some((digestRef) => digestRef.includes(`@sha256:${expectedDigest}`)),
      ).toBe(true)

      expect(Array.isArray(inspect.capDrop)).toBe(true)
      expect(inspect.capDrop).toContain('ALL')

      expect(Array.isArray(inspect.securityOpt)).toBe(true)
      expect(inspect.securityOpt.some((opt) => opt.includes('no-new-privileges'))).toBe(true)

      expect(Array.isArray(rawEntry.httpTranscript)).toBe(true)
      expect(rawEntry.httpTranscript.length).toBeGreaterThanOrEqual(REQUIRED_TRANSCRIPT_STEPS.length)

      const seenSteps = new Set<string>()
      for (const tx of rawEntry.httpTranscript) {
        expect(typeof tx.step).toBe('string')
        expect(tx.step.trim().length).toBeGreaterThan(0)
        expect(typeof tx.method).toBe('string')
        expect(tx.method.trim().length).toBeGreaterThan(0)
        expect(typeof tx.path).toBe('string')
        expect(tx.path.trim().length).toBeGreaterThan(0)
        expect(Number.isInteger(tx.status)).toBe(true)
        expect(tx.status).toBeGreaterThanOrEqual(100)
        expect(tx.status).toBeLessThanOrEqual(599)
        seenSteps.add(tx.step)
      }

      for (const requiredStep of REQUIRED_TRANSCRIPT_STEPS) {
        expect(seenSteps.has(requiredStep)).toBe(true)
      }
    }
  })

  it('F1 正向门禁: drill-selfhosted.mjs --verify-report 对仓库真实报告返回退出码 0', () => {
    expect(fs.existsSync(DRILL_SCRIPT_PATH)).toBe(true)
    expect(fs.existsSync(REPORT_JSON_PATH)).toBe(true)

    const res = spawnSync(
      process.execPath,
      [DRILL_SCRIPT_PATH, '--verify-report', 'infra/selfhosted/verification-report.json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    expect(res.status).toBe(0)
  })

  it('F1 负向门禁: 缺少 rawEvidenceFile / rawEvidenceSha256 的手写伪造报告返回非 0 退出码', () => {
    const { report } = buildHardenedFixture()
    const res = runVerifyReportWithTempFiles(() => ({
      report,
    }))
    expect(res.status).not.toBeNull()
    expect(res.status).not.toBe(0)
  })

  it('F1 负向门禁: rawEvidenceSha256 与原始证据文件不匹配（篡改原始证据）返回非 0 退出码', () => {
    const { report, rawEvidence } = buildHardenedFixture()
    const res = runVerifyReportWithTempFiles((rawPath) => {
      const originalRawJson = JSON.stringify(rawEvidence, null, 2)
      const originalSha = sha256Buffer(Buffer.from(originalRawJson, 'utf8'))
      const tamperedRawJson = `${originalRawJson}\n`
      return {
        rawContent: tamperedRawJson,
        report: {
          ...report,
          rawEvidenceFile: rawPath,
          rawEvidenceSha256: originalSha,
        },
      }
    })
    expect(res.status).not.toBeNull()
    expect(res.status).not.toBe(0)
  })

  it('F1+F3 负向门禁: 原始证据中某容器 capDrop 缺 ALL 或 securityOpt 缺 no-new-privileges 返回非 0 退出码', () => {
    const missingCapDrop = buildHardenedFixture()
    const capRes = runVerifyReportWithTempFiles((rawPath) => {
      const mutatedRaw: RawEvidenceDocument = {
        systems: missingCapDrop.rawEvidence.systems.map((entry) =>
          entry.system === 'logto'
            ? { ...entry, dockerInspect: { ...entry.dockerInspect, capDrop: [] } }
            : entry,
        ),
      }
      const rawJson = JSON.stringify(mutatedRaw, null, 2)
      return {
        rawContent: rawJson,
        report: {
          ...missingCapDrop.report,
          rawEvidenceFile: rawPath,
          rawEvidenceSha256: sha256Buffer(Buffer.from(rawJson, 'utf8')),
        },
      }
    })
    expect(capRes.status).not.toBeNull()
    expect(capRes.status).not.toBe(0)

    const missingSecOpt = buildHardenedFixture()
    const secRes = runVerifyReportWithTempFiles((rawPath) => {
      const mutatedRaw: RawEvidenceDocument = {
        systems: missingSecOpt.rawEvidence.systems.map((entry) =>
          entry.system === 'hyperswitch'
            ? { ...entry, dockerInspect: { ...entry.dockerInspect, securityOpt: [] } }
            : entry,
        ),
      }
      const rawJson = JSON.stringify(mutatedRaw, null, 2)
      return {
        rawContent: rawJson,
        report: {
          ...missingSecOpt.report,
          rawEvidenceFile: rawPath,
          rawEvidenceSha256: sha256Buffer(Buffer.from(rawJson, 'utf8')),
        },
      }
    })
    expect(secRes.status).not.toBeNull()
    expect(secRes.status).not.toBe(0)
  })

  it('F1+F5 负向门禁: crossTenantDeniedStatus 非 401/403/404 或 subResourceZeroResidual 非 true 返回非 0 退出码', () => {
    const badCrossTenant = buildHardenedFixture()
    const crossRes = runVerifyReportWithTempFiles((rawPath) => {
      const mutatedRaw: RawEvidenceDocument = {
        systems: badCrossTenant.rawEvidence.systems.map((entry) =>
          entry.system === 'lago'
            ? {
                ...entry,
                httpTranscript: entry.httpTranscript.map((tx) =>
                  tx.step === 'crossTenantDenied' ? { ...tx, status: 200 } : tx,
                ),
              }
            : entry,
        ),
      }
      const rawJson = JSON.stringify(mutatedRaw, null, 2)
      return {
        rawContent: rawJson,
        report: {
          ...badCrossTenant.report,
          rawEvidenceFile: rawPath,
          rawEvidenceSha256: sha256Buffer(Buffer.from(rawJson, 'utf8')),
          systems: badCrossTenant.report.systems.map((entry) =>
            entry.system === 'lago' ? { ...entry, crossTenantDeniedStatus: 200 } : entry,
          ),
        },
      }
    })
    expect(crossRes.status).not.toBeNull()
    expect(crossRes.status).not.toBe(0)

    const badResidual = buildHardenedFixture()
    const residualRes = runVerifyReportWithTempFiles((rawPath) => {
      const rawJson = JSON.stringify(badResidual.rawEvidence, null, 2)
      return {
        rawContent: rawJson,
        report: {
          ...badResidual.report,
          rawEvidenceFile: rawPath,
          rawEvidenceSha256: sha256Buffer(Buffer.from(rawJson, 'utf8')),
          systems: badResidual.report.systems.map((entry) =>
            entry.system === 'novu' ? { ...entry, subResourceZeroResidual: false } : entry,
          ),
        },
      }
    })
    expect(residualRes.status).not.toBeNull()
    expect(residualRes.status).not.toBe(0)
  })

  it('F2: verify-stack.sh 自动生成 verify.toml 且不得条件跳过启动 hyperswitch', () => {
    expect(fs.existsSync(VERIFY_STACK_SH_PATH)).toBe(true)
    const script = fs.readFileSync(VERIFY_STACK_SH_PATH, 'utf8')

    expect(script).toMatch(/(?:>\s*["']?[^\n]*verify\.toml|tee\s+[^\n]*verify\.toml)/)
    expect(script).not.toContain('if [ -f "$WORK_DIR/hs/verify.toml" ]')
    expect(script).not.toMatch(/if\s+\[\s+-f\s+["']?\$WORK_DIR\/hs\/verify\.toml["']?\s+\]/)
  })

  it('F3: verify-stack.sh 对全部 9 个应用容器启用 --cap-drop ALL 与 --security-opt no-new-privileges:true，且报告声明 hardened: true', () => {
    expect(fs.existsSync(VERIFY_STACK_SH_PATH)).toBe(true)
    expect(fs.existsSync(REPORT_JSON_PATH)).toBe(true)

    const script = fs.readFileSync(VERIFY_STACK_SH_PATH, 'utf8')
    expect(script).toMatch(/--cap-drop(?:\s+|=)ALL/)
    expect(script).toMatch(/--security-opt(?:\s+|=)no-new-privileges:true/)

    const hardenVars = findHardeningVarNames(script)
    for (const containerName of APP_CONTAINER_NAMES) {
      const runBlock = extractDockerRunBlock(script, containerName)
      expect(runBlock, `missing docker run block for ${containerName}`).not.toBeNull()
      if (!runBlock) continue

      const hasInlineHardening =
        /--cap-drop(?:\s+|=)ALL/.test(runBlock) &&
        /--security-opt(?:\s+|=)no-new-privileges:true/.test(runBlock)
      const usesHardenVar = hardenVars.some(
        (varName) => runBlock.includes(`$${varName}`) || runBlock.includes(`\${${varName}`),
      )
      expect(
        hasInlineHardening || usesHardenVar,
        `container ${containerName} must apply --cap-drop ALL and --security-opt no-new-privileges:true`,
      ).toBe(true)
    }

    const report = JSON.parse(fs.readFileSync(REPORT_JSON_PATH, 'utf8')) as HardenedVerificationReport
    expect(report.systems).toHaveLength(9)
    for (const entry of report.systems) {
      expect(entry.hardened).toBe(true)
    }
  })

  it('F4: drill-selfhosted.mjs 禁止 FLUSHALL、禁止硬编码 umami deletedStatus: 404、禁止 chatwoot rails runner destroy!', () => {
    expect(fs.existsSync(DRILL_SCRIPT_PATH)).toBe(true)
    const drillSrc = fs.readFileSync(DRILL_SCRIPT_PATH, 'utf8')

    expect(drillSrc).not.toMatch(/\bFLUSHALL\b/i)
    expect(drillSrc).not.toMatch(/system:\s*['"]umami['"][\s\S]{0,600}deletedStatus:\s*404\b/)
    expect(drillSrc).not.toMatch(/rails\s+runner[\s\S]{0,200}destroy!/)
    expect(drillSrc).not.toContain('destroy!')
  })

  it('F5: verification-report.json 全部 9 个系统均包含 subResourceDeleted、subResourceZeroResidual 与合法 crossTenantDeniedStatus', () => {
    expect(fs.existsSync(REPORT_JSON_PATH)).toBe(true)
    const report = JSON.parse(fs.readFileSync(REPORT_JSON_PATH, 'utf8')) as HardenedVerificationReport

    expect(report.systems).toHaveLength(9)
    for (const entry of report.systems) {
      expect(entry.subResourceDeleted).toBe(true)
      expect(entry.subResourceZeroResidual).toBe(true)
      expect(ALLOWED_CROSS_TENANT_DENIED_STATUSES).toContain(entry.crossTenantDeniedStatus)
    }
  })

  it('F11: verify-stack.sh 四个辅助镜像均锁定 @sha256 摘要且包含 trap 清理临时密钥目录', () => {
    expect(fs.existsSync(VERIFY_STACK_SH_PATH)).toBe(true)
    const script = fs.readFileSync(VERIFY_STACK_SH_PATH, 'utf8')

    const helperImages = ['postgres:16-alpine', 'redis:7-alpine', 'mongo:7', 'node:22-alpine']
    for (const img of helperImages) {
      const escaped = img.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pinnedRe = new RegExp(`${escaped}@sha256:[0-9a-f]{64}`)
      expect(script, `${img} must be pinned with @sha256 digest`).toMatch(pinnedRe)

      const unpinnedRe = new RegExp(`${escaped}(?!@sha256:)\\b`)
      expect(script, `${img} must not appear without @sha256 digest`).not.toMatch(unpinnedRe)
    }

    expect(script).toMatch(/\btrap\b/)
    expect(script).toMatch(/rm\s+-rf\s+["']?\$WORK_DIR/)
  })
})
