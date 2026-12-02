// FIX-M-I6 安全预审发现反例验收（J2-03，测试作者 claude，不负责实现）。
// 覆盖首轮修复后安全预审的四类发现：
// P1（中）上传：直接拒收 SVG；二进制格式尾部拼接 HTML；文本类 UTF-16 BOM / NUL；CSV 公式注入。
// P2（中）EMAIL_REDACT_RE ReDoS：长数字串须在时限内返回。
// P3（低）脱敏漏网：字符串内嵌 JSON、Basic、裸 password=、api_key:、X-Api-Key:、JWT、个人数据键、分隔手机号、
//         toJSON 对象、Buffer/Uint8Array；同时不误伤订单号、ISO 时间戳、UUID。
// P4（低）SSRF：尾点主机名、[::ffff:0:7f00:1]。
//
// 接口约定沿用 fix-m-i6-review-findings.test.ts：
// - inspectUntrustedUploadInSandbox({ fileName, declaredMime, bytes, maxBytes? }) -> { safe, reason? }
//   SVG（扩展名 .svg 或 MIME image/svg+xml，含参数）一律 safe=false，reason 含 "svg"（不区分大小写）。
// - redactSensitivePayload(payload) -> 纯数据（可 JSON 序列化、无函数）。
// - assertSafePublicWebhookOrFetchUrl(rawUrl, resolveIps?) 拒绝时抛 AppError('forbidden')。

import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { performance } from 'node:perf_hooks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

const TENANT_A = '16f00000-0000-4000-8000-00000000000a'
type ResolveIps = (hostname: string) => Promise<readonly string[]>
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

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
function utf16le(s: string, bom = true): Uint8Array {
  const body = new Uint8Array(s.length * 2)
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    body[i * 2] = c & 0xff
    body[i * 2 + 1] = c >> 8
  }
  return bom ? concat(new Uint8Array([0xff, 0xfe]), body) : body
}
function utf16be(s: string): Uint8Array {
  const body = new Uint8Array(s.length * 2)
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    body[i * 2] = c >> 8
    body[i * 2 + 1] = c & 0xff
  }
  return concat(new Uint8Array([0xfe, 0xff]), body)
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
const GIF_BYTES = enc('GIF89a\x01\x00\x01\x00\x00\x00\x00;')
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const PDF_BYTES = enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF')
const HTML_TAIL = enc('<html><script>alert(document.cookie)</script></html>')
const CLEAN_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#0F4C81"/></svg>'

describe('FIX-M-I6 安全预审发现反例验收', () => {
  let t: TestDb

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
  })

  afterAll(async () => {
    await t.close()
  })

  const svc = () => createSecurityAndObservabilityService({ db: t.db })
  const inspect = (fileName: string, declaredMime: string, bytes: Uint8Array) => svc().inspectUntrustedUploadInSandbox({ fileName, declaredMime, bytes })

  // ---------- P1 上传 ----------
  describe('P1 SVG 一律拒收', () => {
    const svgCases: { name: string; fileName: string; declaredMime: string; bytes: Uint8Array }[] = [
      { name: '干净 SVG（无脚本）也拒收', fileName: 'logo.svg', declaredMime: 'image/svg+xml', bytes: enc(CLEAN_SVG) },
      { name: 'java&#x09;script: 实体制表符', fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: enc('<svg xmlns="http://www.w3.org/2000/svg"><a href="java&#x09;script:alert(1)"><text>x</text></a></svg>') },
      { name: 'java&#9;script: 十进制实体制表符', fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: enc('<svg xmlns="http://www.w3.org/2000/svg"><a href="java&#9;script:alert(1)"><text>x</text></a></svg>') },
      { name: 'java<TAB>script: 字面制表符', fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: enc('<svg xmlns="http://www.w3.org/2000/svg"><a href="java\tscript:alert(1)"><text>x</text></a></svg>') },
      { name: '带命名空间前缀 <x:script>', fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: enc('<x:svg xmlns:x="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script></x:svg>') },
      { name: 'UTF-16LE BOM 编码 SVG', fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: utf16le('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
      { name: 'UTF-16BE BOM 编码 SVG', fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: utf16be('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
      { name: 'image/svg+xml;charset=utf-16（无 BOM）', fileName: 'a.svg', declaredMime: 'image/svg+xml;charset=utf-16', bytes: utf16le('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', false) },
      { name: '外部 DTD', fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: enc('<?xml version="1.0"?><!DOCTYPE svg SYSTEM "https://evil.example/x.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>') },
      { name: '<?xml-stylesheet ?>', fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: enc('<?xml-stylesheet type="text/xsl" href="https://evil.example/x.xsl"?><svg xmlns="http://www.w3.org/2000/svg"/>') },
      { name: '大写扩展名 .SVG', fileName: 'LOGO.SVG', declaredMime: 'image/svg+xml', bytes: enc(CLEAN_SVG) },
      { name: 'MIME 大写带参数 Image/SVG+XML; charset=utf-8', fileName: 'logo.svg', declaredMime: 'Image/SVG+XML; charset=utf-8', bytes: enc(CLEAN_SVG) },
    ]
    for (const c of svgCases) {
      it(`判不安全且原因含 svg：${c.name}`, () => {
        const res = inspect(c.fileName, c.declaredMime, c.bytes)
        expect(res.safe).toBe(false)
        expect((res.reason ?? '').toLowerCase()).toContain('svg')
      })
    }
  })

  describe('P1 二进制格式尾部拼接 HTML', () => {
    const cases: { name: string; fileName: string; declaredMime: string; bytes: Uint8Array }[] = [
      { name: 'PNG 魔数后追加 <html><script>', fileName: 'a.png', declaredMime: 'image/png', bytes: concat(PNG_BYTES, HTML_TAIL) },
      { name: 'GIF 后追加 <script>', fileName: 'a.gif', declaredMime: 'image/gif', bytes: concat(GIF_BYTES, enc('<script>alert(1)</script>')) },
      { name: 'JPEG 后追加 <html>', fileName: 'a.jpg', declaredMime: 'image/jpeg', bytes: concat(JPEG_BYTES, HTML_TAIL) },
      { name: 'PDF %%EOF 后追加 <html><script>', fileName: 'a.pdf', declaredMime: 'application/pdf', bytes: concat(PDF_BYTES, enc('\n'), HTML_TAIL) },
    ]
    for (const c of cases) {
      it(`判不安全：${c.name}`, () => {
        const res = inspect(c.fileName, c.declaredMime, c.bytes)
        expect(res.safe).toBe(false)
        expect((res.reason ?? '').length).toBeGreaterThan(0)
      })
    }

    it('正向对照：干净 PNG / GIF / JPEG / PDF 仍判安全', () => {
      expect(inspect('a.png', 'image/png', PNG_BYTES)).toEqual({ safe: true })
      expect(inspect('a.gif', 'image/gif', GIF_BYTES)).toEqual({ safe: true })
      expect(inspect('a.jpg', 'image/jpeg', JPEG_BYTES)).toEqual({ safe: true })
      expect(inspect('a.pdf', 'application/pdf', PDF_BYTES)).toEqual({ safe: true })
    })
  })

  describe('P1 文本类 UTF-16 BOM / NUL', () => {
    const cases: { name: string; fileName: string; declaredMime: string; bytes: Uint8Array }[] = [
      { name: 'txt UTF-16LE BOM', fileName: 'a.txt', declaredMime: 'text/plain', bytes: utf16le('hello world') },
      { name: 'txt UTF-16BE BOM', fileName: 'a.txt', declaredMime: 'text/plain', bytes: utf16be('hello world') },
      { name: 'csv UTF-16LE BOM', fileName: 'a.csv', declaredMime: 'text/csv', bytes: utf16le('sku,qty\nA1,10\n') },
      { name: 'txt 含 NUL', fileName: 'a.txt', declaredMime: 'text/plain', bytes: enc('hello\u0000<script>alert(1)</script>') },
      { name: 'csv 含 NUL', fileName: 'a.csv', declaredMime: 'text/csv', bytes: enc('sku,qty\nA1\u0000,10\n') },
    ]
    for (const c of cases) {
      it(`判不安全：${c.name}`, () => {
        const res = inspect(c.fileName, c.declaredMime, c.bytes)
        expect(res.safe).toBe(false)
        expect((res.reason ?? '').length).toBeGreaterThan(0)
      })
    }
  })

  describe('P1 CSV 公式注入', () => {
    const cells = ['=HYPERLINK("https://evil.example","x")', '+1+cmd|\' /C calc\'!A0', '-2+3+cmd|\' /C calc\'!A0', '@SUM(1+1)*cmd|\' /C calc\'!A0']
    for (const cell of cells) {
      it(`单元格以 ${cell[0]} 开头判不安全`, () => {
        const res = inspect('import.csv', 'text/csv', enc(`sku,name,qty\nA1,${cell},10\n`))
        expect(res.safe).toBe(false)
        expect((res.reason ?? '').length).toBeGreaterThan(0)
      })
    }

    it('带引号的公式单元格与首列公式同样判不安全', () => {
      expect(inspect('import.csv', 'text/csv', enc('sku,name\nA1,"=1+2"\n')).safe).toBe(false)
      expect(inspect('import.csv', 'text/csv', enc('=cmd|\' /C calc\'!A0,qty\n')).safe).toBe(false)
    })

    it('正向对照：普通 CSV 与 UTF-8 文本判安全', () => {
      expect(inspect('import.csv', 'text/csv', enc('sku,name,qty,price\nA1,LED Lamp 190lm/W,10,1299\nB2,Driver,5,300\n'))).toEqual({ safe: true })
      expect(inspect('note.txt', 'text/plain', enc('普通说明文本 hello'))).toEqual({ safe: true })
    })
  })

  // ---------- P2 ReDoS ----------
  describe('P2 脱敏正则不得灾难性回溯', () => {
    const LONG = '1'.repeat(200000)
    const LIMIT_MS = 500

    it("redactSensitivePayload('1'.repeat(200000)) 在时限内返回", () => {
      const s = svc()
      const t0 = performance.now()
      s.redactSensitivePayload(LONG)
      s.redactSensitivePayload({ note: LONG })
      expect(performance.now() - t0).toBeLessThan(LIMIT_MS * 2)
    })

    it('emitStructuredLog 的 event 与 context 含长数字串时在时限内返回', () => {
      const s = svc()
      const t0 = performance.now()
      s.emitStructuredLog({ level: 'INFO', tenantId: TENANT_A, requestId: 'req-p2', traceId: 'trace-p2', event: `x ${LONG}`, context: { blob: LONG } })
      expect(performance.now() - t0).toBeLessThan(LIMIT_MS)
    })

    it('长串加 @ 的变体同样在时限内返回', () => {
      const s = svc()
      const t0 = performance.now()
      s.redactSensitivePayload(`${'a.'.repeat(50000)}@`)
      s.redactSensitivePayload(`${'1'.repeat(100000)}@${'1'.repeat(100000)}`)
      expect(performance.now() - t0).toBeLessThan(LIMIT_MS * 2)
    })
  })

  // ---------- P3 脱敏漏网 ----------
  describe('P3 脱敏漏网', () => {
    const redact = (p: unknown) => svc().redactSensitivePayload(p)

    it('字符串中嵌套 JSON 的敏感值被遮蔽', () => {
      const out = JSON.stringify(redact({ raw: '{"password":"p3Hunter2Secret","user":"ok"}', list: ['{"api_token":"p3NestedTok"}'] }))
      expect(out).not.toContain('p3Hunter2Secret')
      expect(out).not.toContain('p3NestedTok')
    })

    it('Basic、裸 password=、api_key:、X-Api-Key:、JWT 被遮蔽', () => {
      const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJwM2p3dCJ9.p3JwtSigAbc_def-123'
      const out = JSON.stringify(
        redact({
          a: 'Authorization: Basic cDNiYXNpY3VzZXI6cDNiYXNpY3B3',
          b: 'login failed password=p3BarePwd',
          c: 'config api_key: p3ApiKeyColon',
          d: 'header X-Api-Key: p3XApiKeyHdr',
          e: `token in body ${jwt} end`,
        }),
      )
      expect(out).not.toContain('cDNiYXNpY3VzZXI6cDNiYXNpY3B3')
      expect(out).not.toContain('p3BarePwd')
      expect(out).not.toContain('p3ApiKeyColon')
      expect(out).not.toContain('p3XApiKeyHdr')
      expect(out).not.toContain('eyJzdWIiOiJwM2p3dCJ9')
      expect(out).not.toContain('p3JwtSigAbc_def-123')
      expect(out).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9')
    })

    it('个人数据键 customerName/fullName/firstName/lastName/passport/cvv/pin/otp 的值被遮蔽（含嵌套）', () => {
      const out = JSON.stringify(
        redact({
          customerName: 'P3Cust Name',
          fullName: 'P3Full Name',
          firstName: 'P3First',
          lastName: 'P3Last',
          passport: 'P3PASSPORT99',
          cvv: 'P3CVV',
          pin: 'P3PIN',
          otp: 'P3OTP',
          nested: [{ first_name: 'P3SnakeFirst', Passport: 'P3NestedPass' }],
        }),
      )
      for (const s of ['P3Cust', 'P3Full', 'P3First', 'P3Last', 'P3PASSPORT99', 'P3CVV', 'P3PIN', 'P3OTP', 'P3SnakeFirst', 'P3NestedPass']) {
        expect(out).not.toContain(s)
      }
    })

    it('分隔写法手机号 138 0013 8000 / 138-0013-8000 被遮蔽', () => {
      const out = JSON.stringify(redact({ a: '联系 138 0013 8000', b: 'tel 138-0013-8000 thanks' }))
      expect(out).not.toContain('138 0013 8000')
      expect(out).not.toContain('138-0013-8000')
      expect(out).not.toContain('0013 8000')
      expect(out).not.toContain('0013-8000')
    })

    it('带 toJSON 的对象：结果是纯数据，不保留可执行 toJSON，且无法借 toJSON 泄露秘密', () => {
      const evil = {
        password: 'p3ToJsonPwd',
        toJSON() {
          return { leaked: 'p3ToJsonLeak', password: 'p3ToJsonPwd' }
        },
      }
      const res = redact({ wrapper: evil }) as Record<string, unknown>
      const wrapped = res.wrapper as Record<string, unknown>
      expect(typeof (wrapped as { toJSON?: unknown }).toJSON).not.toBe('function')
      const walk = (v: unknown): void => {
        expect(typeof v).not.toBe('function')
        if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x)
      }
      walk(res)
      const out = JSON.stringify(res)
      expect(out).not.toContain('p3ToJsonPwd')
    })

    it('Buffer / Uint8Array 输出为占位，而非逐字节数字', () => {
      const res = redact({ buf: Buffer.from('p3-binary-secret'), u8: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) }) as Record<string, unknown>
      for (const key of ['buf', 'u8'] as const) {
        const v = res[key]
        expect(typeof v).toBe('string')
        expect(Array.isArray(v)).toBe(false)
      }
      const out = JSON.stringify(res)
      expect(out).not.toContain('p3-binary-secret')
      expect(out).not.toMatch(/"0":\s*1/)
      expect(out).not.toContain('"type":"Buffer"')
    })

    it('不误伤：订单号、ISO 时间戳、UUID 保留', () => {
      const uuid = '16f00000-aaaa-4000-8000-000000000001'
      const res = redact({
        orderNo: 'ORD-20261202-0001',
        createdAt: '2026-12-02T08:30:00.000Z',
        requestId: uuid,
        note: `订单 ORD-20261202-0001 于 2026-12-02T08:30:00.000Z 关联 ${uuid}`,
      }) as Record<string, unknown>
      expect(res.orderNo).toBe('ORD-20261202-0001')
      expect(res.createdAt).toBe('2026-12-02T08:30:00.000Z')
      expect(res.requestId).toBe(uuid)
      expect(res.note).toBe(`订单 ORD-20261202-0001 于 2026-12-02T08:30:00.000Z 关联 ${uuid}`)
    })
  })

  // ---------- P4 SSRF ----------
  describe('P4 SSRF 尾点主机名与 IPv4 映射变体', () => {
    const blocked = ['https://localhost./hook', 'https://metadata.google.internal./computeMetadata/v1/', 'https://a.internal./hook', 'https://LOCALHOST./hook', 'https://[::ffff:0:7f00:1]/hook']
    for (const url of blocked) {
      it(`拒绝：${url}`, async () => {
        await expectAppErrorAsync(() => svc().assertSafePublicWebhookOrFetchUrl(url, PUBLIC_ONLY), 'forbidden')
      })
    }

  })
})
