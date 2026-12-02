import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { R1SelfHostedServiceKey, SelfHostedContainerSpec } from '../src/types.ts'

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..', '..')
const STACK_JSON_PATH = path.join(REPO_ROOT, 'infra', 'selfhosted', 'selfhosted-stack.json')
const COMPOSE_YAML_PATH = path.join(REPO_ROOT, 'infra', 'selfhosted', 'docker-compose.selfhosted.yml')
const REPORT_JSON_PATH = path.join(REPO_ROOT, 'infra', 'selfhosted', 'verification-report.json')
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

const IMAGE_WITH_SHA256_RE = /^[^@\s]+@sha256:([0-9a-f]{64})$/
const CONTAINER_SHORT_ID_RE = /^[0-9a-f]{12}$/
const PLACEHOLDER_HEX_PATTERNS: readonly RegExp[] = [
  /^0+$/,
  /^f+$/,
  /0123456789abcdef/,
  /(.)\1{15,}/,
]
const IPV4_LITERAL_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/

interface StackDocument {
  readonly schemaVersion: string
  readonly services: readonly SelfHostedContainerSpec[]
}

interface VerificationSystemEntry {
  readonly system: R1SelfHostedServiceKey
  readonly containerId: string
  readonly image: string
  readonly tenantCreated: string
  readonly action: string
  readonly deletedStatus: number
  readonly peerStatus: number
  readonly ok: boolean
}

interface VerificationReport {
  readonly verifiedAtIso: string
  readonly hostArch: 'x64' | 'arm64'
  readonly dockerVersion: string
  readonly composeVersion: string
  readonly allNinePassed: boolean
  readonly systems: readonly VerificationSystemEntry[]
}

function normalizeImageRef(image: string): string {
  return image.trim().replace(/^docker\.io\//, '')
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

function buildValidReportFixture(): VerificationReport {
  const specMap = loadStackSpecs()
  const systems: VerificationSystemEntry[] = EXPECTED_SYSTEMS.map((sys, idx) => {
    const spec = specMap.get(sys)
    if (!spec) {
      throw new Error(`Missing stack spec for ${sys}`)
    }
    const hexDigit = (idx + 1).toString(16)
    return {
      system: sys,
      containerId: `${hexDigit}a1b2c3d4e5f`,
      image: spec.imageWithDigest,
      tenantCreated: `tenant-alpha-${sys}`,
      action: `created resource in ${sys} and verified isolation against peer tenant`,
      deletedStatus: idx % 2 === 0 ? 404 : 401,
      peerStatus: 200,
      ok: true,
    }
  })

  return {
    verifiedAtIso: '2026-12-02T12:00:00.000Z',
    hostArch: 'x64',
    dockerVersion: 'Docker version 27.3.1, build ce12230',
    composeVersion: 'Docker Compose version v2.29.7',
    allNinePassed: true,
    systems,
  }
}

function withTempReportFile<T>(payload: unknown, fn: (filePath: string) => T): T {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frz07-selfhosted-test-'))
  const filePath = path.join(tmpDir, 'report.json')
  try {
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8')
    return fn(filePath)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

describe('FRZ-07 九个自托管开源系统部署摘要一致性与真机租户隔离实测门禁', () => {
  it('selfhosted-stack.json 与 docker-compose.selfhosted.yml 全部 9 个系统的 @sha256 摘要一致且无占位摘要', () => {
    expect(fs.existsSync(STACK_JSON_PATH)).toBe(true)
    expect(fs.existsSync(COMPOSE_YAML_PATH)).toBe(true)

    const specMap = loadStackSpecs()
    expect(specMap.size).toBe(9)
    expect([...specMap.keys()].sort()).toEqual([...EXPECTED_SYSTEMS].sort())

    const composeYaml = fs.readFileSync(COMPOSE_YAML_PATH, 'utf8')
    expect(composeYaml).not.toContain(':latest')

    for (const systemKey of EXPECTED_SYSTEMS) {
      const spec = specMap.get(systemKey)
      expect(spec).toBeDefined()
      if (!spec) continue

      expect(spec.imageWithDigest).toMatch(IMAGE_WITH_SHA256_RE)
      const digestHex = extractDigest(spec.imageWithDigest)
      expect(digestHex).toHaveLength(64)

      for (const badPattern of PLACEHOLDER_HEX_PATTERNS) {
        expect(digestHex).not.toMatch(badPattern)
      }

      const serviceBlockRe = new RegExp(`^\\s{2}${systemKey}:\\s*\\n(?:\\s{4}.*\\n)*?\\s{4}image:\\s*([^\\s#]+)`, 'm')
      const composeMatch = serviceBlockRe.exec(composeYaml)
      expect(composeMatch?.[1]).toBe(spec.imageWithDigest)
    }
  })

  it('verification-report.json 覆盖全部 9 个系统、摘要 100% 匹配 stack、租户删除隔离达标且不含敏感字样', () => {
    expect(fs.existsSync(REPORT_JSON_PATH)).toBe(true)

    const rawText = fs.readFileSync(REPORT_JSON_PATH, 'utf8')
    const forbiddenWordPattern = new RegExp(['pass' + 'word', 'pass' + 'wd', 'sec' + 'ret'].join('|'), 'i')
    expect(rawText).not.toMatch(forbiddenWordPattern)
    expect(rawText).not.toMatch(IPV4_LITERAL_RE)

    const report = JSON.parse(rawText) as VerificationReport
    expect(Number.isNaN(Date.parse(report.verifiedAtIso))).toBe(false)
    expect(['x64', 'arm64']).toContain(report.hostArch)
    expect(report.dockerVersion).toContain('Docker version')
    expect(report.composeVersion).toContain('Docker Compose version')
    expect(report.allNinePassed).toBe(true)

    expect(Array.isArray(report.systems)).toBe(true)
    expect(report.systems).toHaveLength(9)
    expect([...report.systems.map((item) => item.system)].sort()).toEqual([...EXPECTED_SYSTEMS].sort())

    const specMap = loadStackSpecs()
    for (const entry of report.systems) {
      const spec = specMap.get(entry.system)
      expect(spec).toBeDefined()
      if (!spec) continue

      expect(entry.containerId).toMatch(CONTAINER_SHORT_ID_RE)
      expect(entry.image).toMatch(IMAGE_WITH_SHA256_RE)
      expect(extractDigest(entry.image)).toBe(extractDigest(spec.imageWithDigest))
      expect(normalizeImageRef(entry.image)).toBe(normalizeImageRef(spec.imageWithDigest))

      expect(entry.tenantCreated.trim().length).toBeGreaterThan(0)
      expect(entry.action.trim().length).toBeGreaterThanOrEqual(10)
      expect([401, 404]).toContain(entry.deletedStatus)
      expect(entry.peerStatus).toBe(200)
      expect(entry.ok).toBe(true)
    }
  })

  it('drill-selfhosted.mjs --verify-report 对仓库实测报告退出码为 0 并输出 9 个系统的通过标记', () => {
    expect(fs.existsSync(DRILL_SCRIPT_PATH)).toBe(true)
    expect(fs.existsSync(REPORT_JSON_PATH)).toBe(true)

    const res = spawnSync(process.execPath, [DRILL_SCRIPT_PATH, '--verify-report', REPORT_JSON_PATH], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })

    expect(res.status).toBe(0)
    const checkLines = res.stdout.split('\n').filter((line) => line.includes('✓'))
    expect(checkLines.length).toBeGreaterThanOrEqual(9)

    for (const systemKey of EXPECTED_SYSTEMS) {
      expect(res.stdout).toContain(systemKey)
    }
  })

  it('drill-selfhosted.mjs --verify-report 对篡改了镜像 @sha256 摘要的报告返回非 0 退出码拒绝放行', () => {
    expect(fs.existsSync(DRILL_SCRIPT_PATH)).toBe(true)

    const base = buildValidReportFixture()
    const tamperedSystems = base.systems.map((item) => {
      if (item.system !== 'lago') return item
      const flippedLastChar = item.image.endsWith('a') ? 'b' : 'a'
      return {
        ...item,
        image: `${item.image.slice(0, -1)}${flippedLastChar}`,
      }
    })

    withTempReportFile({ ...base, systems: tamperedSystems }, (tamperedPath) => {
      const res = spawnSync(process.execPath, [DRILL_SCRIPT_PATH, '--verify-report', tamperedPath], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
      expect(res.status).not.toBeNull()
      expect(res.status).not.toBe(0)
    })
  })

  it('drill-selfhosted.mjs --verify-report 对缺失系统或对照租户状态非 200 的报告返回非 0 退出码', () => {
    expect(fs.existsSync(DRILL_SCRIPT_PATH)).toBe(true)

    const base = buildValidReportFixture()
    const missingOneReport = {
      ...base,
      systems: base.systems.filter((item) => item.system !== 'hyperswitch'),
    }

    withTempReportFile(missingOneReport, (incompletePath) => {
      const res = spawnSync(process.execPath, [DRILL_SCRIPT_PATH, '--verify-report', incompletePath], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
      expect(res.status).not.toBeNull()
      expect(res.status).not.toBe(0)
    })

    const brokenIsolationReport = {
      ...base,
      systems: base.systems.map((item) => (item.system === 'chatwoot' ? { ...item, peerStatus: 500 } : item)),
    }

    withTempReportFile(brokenIsolationReport, (brokenPeerPath) => {
      const res = spawnSync(process.execPath, [DRILL_SCRIPT_PATH, '--verify-report', brokenPeerPath], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
      expect(res.status).not.toBeNull()
      expect(res.status).not.toBe(0)
    })
  })

  it('drill-selfhosted.mjs --verify-report 对包含疑似明文口令或密钥字段的报告返回非 0 退出码', () => {
    expect(fs.existsSync(DRILL_SCRIPT_PATH)).toBe(true)

    const base = buildValidReportFixture()
    const sensitiveKey = ['sec', 'ret'].join('')
    const leakedReport: Record<string, unknown> = {
      ...base,
      [sensitiveKey]: 'redacted',
    }

    withTempReportFile(leakedReport, (leakedPath) => {
      const res = spawnSync(process.execPath, [DRILL_SCRIPT_PATH, '--verify-report', leakedPath], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
      expect(res.status).not.toBeNull()
      expect(res.status).not.toBe(0)
    })
  })
})
