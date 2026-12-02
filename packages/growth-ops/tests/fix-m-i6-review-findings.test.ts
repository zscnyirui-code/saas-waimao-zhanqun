// FIX-M-I6 独立验收测试（J2-03，测试作者 claude，不负责实现）：
// 针对 docs/engineering/reviews/M-I6-cross-review.md 的 F1（日志脱敏）、F2（SSRF）、F3（上传白名单）、
// F6（主密钥版本覆盖）、F7（security.txt 换行注入）写反例。F4、F5 属 CI/基础设施，不在本文件范围。
//
// 接口约定（实现须满足）：
// - redactSensitivePayload / emitStructuredLog：沿用现有签名；emitStructuredLog 返回的 entry.event 也须脱敏。
// - assertSafePublicWebhookOrFetchUrl(rawUrl, resolveIps?)：沿用现有签名；拒绝时抛 AppError('forbidden')。
// - 新增 assertSafeRedirectTarget(fromUrl, location, resolveIps?)：
//     把 location（可为相对地址）按 fromUrl 解析成绝对 URL，再完整走一遍 assertSafePublicWebhookOrFetchUrl 的校验；
//     通过时返回 { normalizedUrl, verifiedIps }，拒绝时抛 AppError('forbidden')。
// - inspectUntrustedUploadInSandbox：沿用现有签名；改为扩展名 + MIME 白名单，二者须一致。
// - createEnvelopeCryptoVault().addMasterKeyAndActivate：版本号已存在时抛 AppError('conflict')，不改变已有密钥。
// - renderSecurityTxt：任一字段含 \r 或 \n 时抛 AppError('invalid_input')，或清洗为单行（不得出现注入的额外字段行）。

import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEnvelopeCryptoVault, createSecurityAndObservabilityService } from '../src/index.ts'

const TENANT_A = '16f00000-0000-4000-8000-00000000000a'

type ResolveIps = (hostname: string) => Promise<readonly string[]>

interface RedirectAware {
  assertSafeRedirectTarget(
    fromUrl: string,
    location: string,
    resolveIps?: ResolveIps,
  ): Promise<{ normalizedUrl: string; verifiedIps: readonly string[] }>
}

const PUBLIC_ONLY: ResolveIps = async () => ['93.184.216.34']

async function expectAppErrorAsync(fn: () => Promise<unknown>, code: string): Promise<AppError> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
  return caught as AppError
}

function expectAppErrorSync(fn: () => unknown, code: string): AppError {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
  return caught as AppError
}

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
const PDF_BYTES = enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n')

describe('FIX-M-I6 交叉评审发现反例验收', () => {
  let t: TestDb

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
  })

  afterAll(async () => {
    await t.close()
  })

  const svc = () => createSecurityAndObservabilityService({ db: t.db })

  // ---------- F1 日志脱敏 ----------
  describe('F1 日志脱敏', () => {
    it('敏感键名（含下划线、驼峰、大小写变体）的值被遮蔽，嵌套对象与数组同样处理', () => {
      const out = JSON.stringify(
        svc().redactSensitivePayload({
          api_token: 'f1-secret-api-token-001',
          aws_secret_access_key: 'f1-secret-aws-002',
          sessionId: 'f1-secret-session-003',
          PASSWORD: 'f1-secret-pwd-004',
          Authorization: 'f1-secret-authz-005',
          nested: {
            deeper: [{ API_TOKEN: 'f1-secret-api-token-006' }, { Session_Id: 'f1-secret-session-007' }],
            AWS_SECRET_ACCESS_KEY: 'f1-secret-aws-008',
          },
        }),
      )
      for (const s of ['001', '002', '003', '004', '005', '006', '007', '008']) {
        expect(out).not.toMatch(new RegExp(`f1-secret-[a-z-]+-${s}`))
      }
    })

    it('字符串中的 Bearer 令牌与 URL 查询串 token/access_token/sig 被遮蔽', () => {
      const out = JSON.stringify(
        svc().redactSensitivePayload({
          note: 'upstream replied 401 for header Bearer eyJhbGciOiJIUzI1NiJ9.f1BearerBody.f1BearerSig',
          callback: 'https://hooks.example.com/cb?token=f1QueryTok111&access_token=f1QueryAccess222&sig=f1QuerySig333&page=2',
          list: ['see https://x.example/a?id=7&access_token=f1QueryAccess444'],
        }),
      )
      expect(out).not.toContain('eyJhbGciOiJIUzI1NiJ9')
      expect(out).not.toContain('f1BearerBody')
      expect(out).not.toContain('f1BearerSig')
      expect(out).not.toContain('f1QueryTok111')
      expect(out).not.toContain('f1QueryAccess222')
      expect(out).not.toContain('f1QuerySig333')
      expect(out).not.toContain('f1QueryAccess444')
      // 非敏感查询参数与主机保留，便于排障
      expect(out).toContain('hooks.example.com')
    })

    it('邮箱、不带 + 的手机号与带空格的国际号码被遮蔽', () => {
      const out = JSON.stringify(
        svc().redactSensitivePayload({
          text: '买家 bob.buyer@example.org 电话 13812345678，备用 0123456789，马来西亚 +60 12-345 6789',
          nested: [{ memo: '回拨 13812345678' }],
        }),
      )
      expect(out).not.toContain('bob.buyer@example.org')
      expect(out).not.toContain('13812345678')
      expect(out).not.toContain('0123456789')
      expect(out).not.toContain('12-345 6789')
      expect(out).not.toContain('345 6789')
    })

    it('个人数据键 buyerName / address / phone / email 的值被遮蔽（含嵌套）', () => {
      const out = JSON.stringify(
        svc().redactSensitivePayload({
          buyerName: 'F1Personname Tan',
          address: 'F1Street 88, Jalan Ampang, Kuala Lumpur',
          phone: 'F1Phone-ext-9',
          email: 'F1EmailNotAnAddress',
          inquiry: { contacts: [{ buyerName: 'F1Nested Lim', email: 'f1nested@buyer.example', address: 'F1NestedAddr' }] },
        }),
      )
      for (const s of ['F1Personname', 'F1Street', 'Jalan Ampang', 'F1Phone-ext-9', 'F1EmailNotAnAddress', 'F1Nested Lim', 'f1nested@buyer.example', 'F1NestedAddr']) {
        expect(out).not.toContain(s)
      }
    })

    it('emitStructuredLog 的 event 自由文本里的邮箱与令牌被遮蔽', () => {
      const entry = svc().emitStructuredLog({
        level: 'INFO',
        tenantId: TENANT_A,
        requestId: 'req-f1-1',
        traceId: 'trace-f1-1',
        event: 'inquiry.received from carol@buyer.example via https://x.example/cb?token=f1EventTok999',
        context: {},
      })
      expect(entry.event).not.toContain('carol@buyer.example')
      expect(entry.event).not.toContain('f1EventTok999')
      expect(entry.event).toContain('inquiry.received')
    })

    it('不误伤：订单号、ISO 时间戳、UUID、数字 ID 与普通业务字段原样保留', () => {
      const uuid = '16f00000-aaaa-4000-8000-000000000001'
      const sanitized = svc().redactSensitivePayload({
        orderNo: 'ORD-20261202-0001',
        createdAt: '2026-12-02T08:30:00.000Z',
        tenantId: uuid,
        inquiryId: 123456,
        retryCount: 3,
        module: 'inquiry-ingest',
        note: '订单 ORD-20261202-0001 于 2026-12-02T08:30:00.000Z 入库',
      }) as Record<string, unknown>
      expect(sanitized.orderNo).toBe('ORD-20261202-0001')
      expect(sanitized.createdAt).toBe('2026-12-02T08:30:00.000Z')
      expect(sanitized.tenantId).toBe(uuid)
      expect(sanitized.inquiryId).toBe(123456)
      expect(sanitized.retryCount).toBe(3)
      expect(sanitized.module).toBe('inquiry-ingest')
      expect(sanitized.note).toBe('订单 ORD-20261202-0001 于 2026-12-02T08:30:00.000Z 入库')
    })
  })

  // ---------- F2 SSRF ----------
  describe('F2 SSRF 防护', () => {
    const blockedLiterals = [
      'https://[::7f00:1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[64:ff9b::a9fe:a9fe]/latest/meta-data',
      'https://[2002:a9fe:a9fe::]/hook',
      'https://[fec0::1]/hook',
      'https://[fc00::1]/hook',
      'https://[fe80::1]/hook',
      'https://0.0.0.0/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://2130706433/hook',
      'https://0177.0.0.1/hook',
      'https://0x7f.0.0.1/hook',
      'https://0x7f000001/hook',
    ]
    for (const url of blockedLiterals) {
      it(`字面地址拒绝：${url}`, async () => {
        await expectAppErrorAsync(() => svc().assertSafePublicWebhookOrFetchUrl(url, PUBLIC_ONLY), 'forbidden')
      })
    }

    it('DNS 解析结果中任一地址为私网/过渡地址即拒绝（注入解析器）', async () => {
      const cases: (readonly string[])[] = [
        ['93.184.216.34', '10.0.0.5'],
        ['93.184.216.34', '::7f00:1'],
        ['64:ff9b::a9fe:a9fe'],
        ['2002:a9fe:a9fe::1'],
        ['fec0::1'],
      ]
      for (const ips of cases) {
        await expectAppErrorAsync(() => svc().assertSafePublicWebhookOrFetchUrl('https://hooks.example.com/x', async () => ips), 'forbidden')
      }
    })

    it('正向对照：纯公网解析结果放行并返回已核验 IP', async () => {
      const ok = await svc().assertSafePublicWebhookOrFetchUrl('https://hooks.example.com/x', async () => ['93.184.216.34', '2606:4700:4700::1111'])
      expect(ok.verifiedIps).toEqual(['93.184.216.34', '2606:4700:4700::1111'])
    })

    it('重定向复核：assertSafeRedirectTarget 对跳转目标再做一遍完整校验', async () => {
      const sec = svc() as unknown as RedirectAware
      expect(typeof sec.assertSafeRedirectTarget).toBe('function')
      const from = 'https://hooks.example.com/start'
      await expectAppErrorAsync(() => sec.assertSafeRedirectTarget(from, 'https://169.254.169.254/latest/meta-data', PUBLIC_ONLY), 'forbidden')
      await expectAppErrorAsync(() => sec.assertSafeRedirectTarget(from, 'https://[::7f00:1]/', PUBLIC_ONLY), 'forbidden')
      await expectAppErrorAsync(() => sec.assertSafeRedirectTarget(from, 'http://hooks.example.com/plain', PUBLIC_ONLY), 'forbidden')
      await expectAppErrorAsync(
        () => sec.assertSafeRedirectTarget(from, 'https://evil-rebind.example.net/x', async (h) => (h === 'evil-rebind.example.net' ? ['127.0.0.1'] : ['93.184.216.34'])),
        'forbidden',
      )
      const ok = await sec.assertSafeRedirectTarget(from, '/next?step=2', PUBLIC_ONLY)
      expect(ok.normalizedUrl).toBe('https://hooks.example.com/next?step=2')
      expect(ok.verifiedIps).toEqual(['93.184.216.34'])
    })
  })

  // ---------- F3 上传白名单 ----------
  describe('F3 上传扩展名与 MIME 白名单', () => {
    const unsafeCases: { name: string; fileName: string; declaredMime: string; bytes: Uint8Array }[] = [
      { name: 'a.txt + text/html 带 <script>', fileName: 'a.txt', declaredMime: 'text/html', bytes: enc('<html><script>alert(1)</script></html>') },
      { name: '.xhtml', fileName: 'page.xhtml', declaredMime: 'application/xhtml+xml', bytes: enc('<html xmlns="http://www.w3.org/1999/xhtml"><body>hi</body></html>') },
      { name: '.html', fileName: 'page.html', declaredMime: 'text/html', bytes: enc('<p>hello</p>') },
      { name: '.svg 带脚本', fileName: 'logo.svg', declaredMime: 'image/svg+xml', bytes: enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
      {
        name: 'image/svg+xml; charset=utf-8 带脚本（非 .svg 扩展名）',
        fileName: 'logo.xml',
        declaredMime: 'image/svg+xml; charset=utf-8',
        bytes: enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      },
      {
        name: '实体编码 &#106;avascript:',
        fileName: 'logo.svg',
        declaredMime: 'image/svg+xml',
        bytes: enc('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="&#106;avascript:alert(1)"><text>x</text></a></svg>'),
      },
      { name: '扩展名与 MIME 不一致 a.png + text/html', fileName: 'a.png', declaredMime: 'text/html', bytes: PNG_BYTES },
      { name: '扩展名与 MIME 不一致 a.pdf + image/png', fileName: 'a.pdf', declaredMime: 'image/png', bytes: PNG_BYTES },
    ]
    for (const c of unsafeCases) {
      it(`判不安全：${c.name}`, () => {
        const res = svc().inspectUntrustedUploadInSandbox({ fileName: c.fileName, declaredMime: c.declaredMime, bytes: c.bytes })
        expect(res.safe).toBe(false)
        expect(typeof res.reason).toBe('string')
        expect((res.reason ?? '').length).toBeGreaterThan(0)
      })
    }

    it('合法 a.png + image/png、a.pdf + application/pdf 判安全', () => {
      expect(svc().inspectUntrustedUploadInSandbox({ fileName: 'a.png', declaredMime: 'image/png', bytes: PNG_BYTES })).toEqual({ safe: true })
      expect(svc().inspectUntrustedUploadInSandbox({ fileName: 'a.pdf', declaredMime: 'application/pdf', bytes: PDF_BYTES })).toEqual({ safe: true })
    })
  })

  // ---------- F6 主密钥版本不可覆盖 ----------
  describe('F6 主密钥版本号不可重复添加', () => {
    it('重复添加已存在版本抛 conflict，原密文仍可解密、激活版本不变', () => {
      const vault = createEnvelopeCryptoVault({ v1: 'f6-kek-material-1' }, 'v1')
      const c1 = vault.encryptField({ tenantId: TENANT_A, fieldName: 'f6_field', plaintext: 'f6-plain-1' })

      expectAppErrorSync(() => vault.addMasterKeyAndActivate('v1', 'f6-kek-material-OVERWRITE'), 'conflict')
      expect(vault.decryptField({ tenantId: TENANT_A, fieldName: 'f6_field', ciphertext: c1 })).toBe('f6-plain-1')
      expect(vault.encryptField({ tenantId: TENANT_A, fieldName: 'f6_field', plaintext: 'x' }).keyVersion).toBe('v1')

      vault.addMasterKeyAndActivate('v2', 'f6-kek-material-2')
      const c2 = vault.encryptField({ tenantId: TENANT_A, fieldName: 'f6_field', plaintext: 'f6-plain-2' })
      // 带空白的同版本号也视为重复
      expectAppErrorSync(() => vault.addMasterKeyAndActivate(' v2 ', 'f6-kek-material-OVERWRITE-2'), 'conflict')
      expect(vault.decryptField({ tenantId: TENANT_A, fieldName: 'f6_field', ciphertext: c2 })).toBe('f6-plain-2')
      expect(vault.decryptField({ tenantId: TENANT_A, fieldName: 'f6_field', ciphertext: c1 })).toBe('f6-plain-1')
    })
  })

  // ---------- F7 security.txt 换行注入 ----------
  describe('F7 security.txt 字段换行注入', () => {
    const injected = [
      { contactEmail: 'security@platform.example\r\nPolicy: https://evil.example/p', policyUrl: 'https://platform.example/policy', expiresIso: '2027-12-31T00:00:00Z' },
      { contactEmail: 'security@platform.example', policyUrl: 'https://platform.example/policy\nContact: mailto:attacker@evil.example', expiresIso: '2027-12-31T00:00:00Z' },
      { contactEmail: 'security@platform.example', policyUrl: 'https://platform.example/policy', expiresIso: '2027-12-31T00:00:00Z\rEncryption: https://evil.example/key' },
    ]
    for (const [i, input] of injected.entries()) {
      it(`注入样例 ${i + 1}：抛 invalid_input 或清洗为单行，不出现额外字段`, () => {
        let out: string | undefined
        try {
          out = svc().renderSecurityTxt(input)
        } catch (err) {
          expect(err).toBeInstanceOf(AppError)
          expect((err as AppError).code).toBe('invalid_input')
          return
        }
        expect(out).not.toContain('\r')
        const lines = out.split('\n').filter((l) => l.length > 0)
        expect(lines).toHaveLength(4)
        expect(lines.filter((l) => l.startsWith('Contact:'))).toHaveLength(1)
        expect(lines.filter((l) => l.startsWith('Policy:'))).toHaveLength(1)
        expect(lines.filter((l) => l.startsWith('Expires:'))).toHaveLength(1)
        expect(lines.some((l) => l.startsWith('Encryption:'))).toBe(false)
        expect(lines.find((l) => l.startsWith('Contact:'))).not.toContain('attacker@evil.example')
        expect(lines.find((l) => l.startsWith('Policy:'))).not.toContain('evil.example')
      })
    }
  })
})
