import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const CHECK_DEPLOY_RUN_URL = pathToFileURL(resolve(HERE, '../../../infra/deploy/check-deploy-run.mjs')).href
const VERIFY_STOREFRONT_RECEIPT_URL = pathToFileURL(resolve(HERE, '../../../infra/deploy/verify-storefront-receipt.mjs')).href
const RECEIPT_DOC_PATH = resolve(HERE, '../../../docs/engineering/LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT.md')

const { verifyServerReceipt } = (await import(CHECK_DEPLOY_RUN_URL)) as {
  verifyServerReceipt: (logText: string, expectedSha: string) => string
}
const { verifyStorefrontReceipt } = (await import(VERIFY_STOREFRONT_RECEIPT_URL)) as {
  verifyStorefrontReceipt: (logText: string, expectedSha: string) => string
}

const EXPECTED_RUN_ID = '50635730933'
const EXPECTED_JOB_ID = '156244421773'
const EXPECTED_SHA = '76b456e5af223be9a17957b81eb71af338c1a31d'

const doc = readFileSync(RECEIPT_DOC_PATH, 'utf8')

function extractFencedBlock(markdown: string, infoTag: string): string {
  const escapedTag = infoTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`\`\`\`text\\s+${escapedTag}\\r?\\n([\\s\\S]*?)\\r?\\n\`\`\``, 'm')
  const match = pattern.exec(markdown)
  const captured = match?.[1]
  if (!captured) {
    throw new Error(`Missing fenced block: \`\`\`text ${infoTag}`)
  }
  return captured.replace(/\r\n/g, '\n')
}

function extractTargetSha(markdown: string): string {
  const match = /目标提交 SHA\s*\|\s*`([0-9a-f]{40})`/.exec(markdown)
  const captured = match?.[1]
  if (!captured) {
    throw new Error('Missing 40-char lowercase target commit SHA in receipt doc')
  }
  return captured
}

describe('LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT · 测试服同提交双服务实机回执与失败关闭核验', () => {
  const targetSha = extractTargetSha(doc)
  const adminReceipt = extractFencedBlock(doc, 'admin-deploy-receipt')
  const storefrontReceipt = extractFencedBlock(doc, 'storefront-deploy-receipt')

  it('1. 完整记录 deploy.yml Run/Job 元数据、INIT_VERSION=6 与 Wave 4 P0 同提交证据链', () => {
    expect(doc).toContain(EXPECTED_RUN_ID)
    expect(doc).toContain(EXPECTED_JOB_ID)
    expect(doc).toContain('INIT_VERSION=6')
    expect(targetSha).toBe(EXPECTED_SHA)
    expect(doc).toContain('1018_c6_fact_qa_location.sql')
    expect(doc).toContain('#1222')
    expect(doc).toContain('#1443')
    expect(doc).toContain('#1452')
    expect(doc).toContain('#1456')
    expect(doc).toContain('#1448')
    expect(doc).toContain('B-024')
  })

  it('2. 后台 5 行实机回执通过 verifyServerReceipt 严格契约核验', () => {
    const lines = adminReceipt.split('\n')
    expect(lines).toHaveLength(5)
    expect(verifyServerReceipt(adminReceipt, targetSha)).toBe(adminReceipt)
  })

  it('3. 买家站 5 行实机回执通过 verifyStorefrontReceipt 严格契约核验', () => {
    const lines = storefrontReceipt.split('\n')
    expect(lines).toHaveLength(5)
    expect(verifyStorefrontReceipt(storefrontReceipt, targetSha)).toBe(storefrontReceipt)
  })

  it('4. 后台与买家站运行版本锁定于同一 40 位小写提交 SHA', () => {
    expect(adminReceipt).toContain(`已部署提交：${targetSha}`)
    expect(storefrontReceipt).toContain(`买家站运行版本：${targetSha}`)
  })

  it('5. 负例失败关闭：篡改后台回执 SHA、健康状态、匿名 401 保护或缺失行时一律抛错拒绝', () => {
    const otherSha = '0'.repeat(40)
    expect(() => verifyServerReceipt(adminReceipt.replace(targetSha, otherSha), targetSha)).toThrow()
    expect(() => verifyServerReceipt(adminReceipt, otherSha)).toThrow()
    expect(() => verifyServerReceipt(adminReceipt.replace('后台健康状态码：200', '后台健康状态码：503'), targetSha)).toThrow()
    expect(() => verifyServerReceipt(adminReceipt.replace('"db":"ok"', '"db":"down"'), targetSha)).toThrow()
    expect(() =>
      verifyServerReceipt(adminReceipt.replace('经 nginx 访问（不带密码应为 401）：401', '经 nginx 访问（不带密码应为 401）：200'), targetSha),
    ).toThrow()
    expect(() => verifyServerReceipt(adminReceipt.split('\n').slice(0, 4).join('\n'), targetSha)).toThrow()
  })

  it('6. 负例失败关闭：篡改买家站回执 SHA、页面摘要、后台 401、未知域 421 或行数时一律抛错拒绝', () => {
    const otherSha = 'f'.repeat(40)
    expect(() => verifyStorefrontReceipt(storefrontReceipt.replace(targetSha, otherSha), targetSha)).toThrow()
    expect(() => verifyStorefrontReceipt(storefrontReceipt, otherSha)).toThrow()
    expect(() => verifyStorefrontReceipt(storefrontReceipt.replace('买家站服务健康：200', '买家站服务健康：503'), targetSha)).toThrow()
    expect(() => verifyStorefrontReceipt(storefrontReceipt.replace(/sha256=[0-9a-f]{64}/, 'sha256=invalid'), targetSha)).toThrow()
    expect(() => verifyStorefrontReceipt(storefrontReceipt.replace('后台域匿名保护：401', '后台域匿名保护：200'), targetSha)).toThrow()
    expect(() => verifyStorefrontReceipt(storefrontReceipt.replace('未知域边缘拦截：421', '未知域边缘拦截：200'), targetSha)).toThrow()
    expect(() => verifyStorefrontReceipt(storefrontReceipt.split('\n').slice(0, 4).join('\n'), targetSha)).toThrow()
  })

  it('7. 安全与脱敏防线（B-016 / gate:secrets）：文档零 IPv4 地址、零 SSH 登录串与零密钥字面量', () => {
    expect(doc).not.toMatch(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)
    expect(doc).not.toMatch(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/)
    expect(doc).not.toMatch(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/)
    expect(doc).not.toMatch(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/)
    expect(doc).not.toMatch(/\bsshpass\b/i)
    expect(doc).not.toMatch(/\b[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+:(?:\/|~)/)
  })
})
