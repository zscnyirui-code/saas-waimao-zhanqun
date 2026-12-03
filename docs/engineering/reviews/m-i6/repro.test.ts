// M-I6 交叉评审复现探针（每条按“缺陷存在”断言；PGlite，只读演示）：cd packages/growth-ops && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-i6
import { describe, it, expect } from 'vitest'
import { createSecurityAndObservabilityService, createEnvelopeCryptoVault } from '../../../../packages/growth-ops/src/i6-security-observability.ts'

const sec = createSecurityAndObservabilityService({ db: {} as any })
const pub = async () => ['93.184.216.34']

describe('I6 probes', () => {
  it('P1 redact: key variants & value secrets leak', () => {
    const out = JSON.stringify(
      sec.redactSensitivePayload({
        secretKey: ['SK', 'LEAK', '1'].join('-'),
        accessKey: ['AK', 'LEAK', '2'].join('-'),
        sessionToken: ['ST', 'LEAK', '3'].join('-'),
        bearerToken: ['BT', 'LEAK', '4'].join('-'),
        db_password_hash: ['PW', 'LEAK', '5'].join('-'),
        stripe_api_key: ['API', 'LEAK', '6'].join('-'),
        msg: 'Authorization: Bearer eyJLEAK7.payload.sig sk_live_LEAK8',
        buyerPhone: '13800138000',
        buyerPhone2: '+86 138 0013 8000',
        email2: 'alice%40buyer.example',
        email3: 'alice＠buyer.example',
        buyerName: 'Zhang San',
        address: '1 Infinite Loop',
      }),
    )
    console.log('P1', out)
    for (const s of ['SK-LEAK-1', 'AK-LEAK-2', 'ST-LEAK-3', 'BT-LEAK-4', 'PW-LEAK-5', 'API-LEAK-6', 'LEAK7', 'LEAK8', '13800138000', 'alice%40buyer'])
      expect(out).toContain(s)
  })
  it('P2 log event/requestId not sanitized', () => {
    const e = sec.emitStructuredLog({ level: 'INFO', tenantId: 't', requestId: 'r', traceId: 'x', event: 'inquiry from bob@x.example token=abc' })
    expect(e.event).toContain('bob@x.example')
  })
  it('P3 SLO NaN fail-open', () => {
    const r = sec.evaluateSloObjectives({ buyerSiteAvailabilityBps: NaN, inquiryIngestSuccessBps: NaN, publishSuccessBps: NaN, adminApiP95Ms: NaN })
    expect(r.allMet).toBe(true)
  })
  it('P4 alert case variant downgraded', () => {
    expect(sec.classifyAlertRouting('suspected_data_breach').paging).toBe('WORK_HOURS_ONLY')
    expect(sec.classifyAlertRouting(' INQUIRY_LOSS').paging).toBe('WORK_HOURS_ONLY')
  })
  it('P5 rate limit NaN/0 fail-open', () => {
    let allowed = 0
    for (let i = 0; i < 100; i++) if (sec.consumeTenantRateLimit({ tenantId: 'a', bucket: 'b', maxRequests: NaN, windowMs: 1000, nowMs: 1 }).allowed) allowed++
    expect(allowed).toBe(100)
    let a2 = 0
    for (let i = 0; i < 100; i++) if (sec.consumeTenantRateLimit({ tenantId: 'a', bucket: 'c', maxRequests: 1, windowMs: NaN, nowMs: 1 }).allowed) a2++
    expect(a2).toBe(100)
  })
  it('P6 SSRF: expanded IPv6 / NAT64 / 6to4 / ipv4-compat pass resolver', async () => {
    const passes: string[] = []
    for (const ip of ['0:0:0:0:0:0:0:1', '0000::1', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1', '::a9fe:a9fe', 'fec0::1', '::ffff:0:a9fe:a9fe']) {
      try {
        await sec.assertSafePublicWebhookOrFetchUrl('https://h.example.com/', async () => [ip])
        passes.push(ip)
      } catch {}
    }
    console.log('P6 passes', passes)
    expect(passes).toContain('0:0:0:0:0:0:0:1')
    expect(passes).toContain('64:ff9b::a9fe:a9fe')
  })
  it('P6b URL literal normalisation', async () => {
    const res: string[] = []
    for (const u of [
      'https://[::ffff:169.254.169.254]/',
      'https://0x7f000001/',
      'https://[0:0:0:0:0:0:0:1]/',
      'https://[64:ff9b::169.254.169.254]/',
      'https://93.184.216.34:6379/',
    ]) {
      try {
        await sec.assertSafePublicWebhookOrFetchUrl(u)
        res.push('PASS ' + u)
      } catch {
        res.push('BLOCK ' + u)
      }
    }
    console.log('P6b', res)
  })
  it('P7 upload sandbox bypasses', () => {
    const enc = (s: string) => new TextEncoder().encode(s)
    const r1 = sec.inspectUntrustedUploadInSandbox({ fileName: 'a.txt', declaredMime: 'text/html', bytes: enc('<script>alert(1)</script>') })
    const r2 = sec.inspectUntrustedUploadInSandbox({
      fileName: 'b.svg',
      declaredMime: 'image/svg+xml',
      bytes: enc(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript&#58;alert(1)"><text>x</text></a></svg>',
      ),
    })
    const r3 = sec.inspectUntrustedUploadInSandbox({
      fileName: 'c.xml',
      declaredMime: 'image/svg+xml; charset=utf-8',
      bytes: enc('<svg><script>alert(1)</script></svg>'),
    })
    const r4 = sec.inspectUntrustedUploadInSandbox({
      fileName: 'd.xhtml',
      declaredMime: 'application/xhtml+xml',
      bytes: enc('<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>'),
    })
    const r5 = sec.inspectUntrustedUploadInSandbox({ fileName: 'e.jpg', declaredMime: 'image/jpeg', bytes: enc('<html><script>alert(1)</script>') })
    console.log('P7', r1, r2, r3, r4, r5)
    expect([r1, r2, r3, r4, r5].every((r) => r.safe)).toBe(true)
  })
  it('P8 security.txt header injection', () => {
    const t = sec.renderSecurityTxt({ contactEmail: 'a@b.c\nContact: https://evil.example', policyUrl: 'x', expiresIso: 'never' })
    expect(t).toContain('Contact: https://evil.example')
    expect(t).toContain('Expires: never')
  })
  it('P9 vault: re-adding existing version silently replaces KEK -> old ciphertext undecryptable', () => {
    const v = createEnvelopeCryptoVault({ v1: 'k1' }, 'v1')
    const c = v.encryptField({ tenantId: 't', fieldName: 'f', plaintext: 'p' })
    v.addMasterKeyAndActivate('v1', 'other')
    expect(() => v.decryptField({ tenantId: 't', fieldName: 'f', ciphertext: c })).toThrow()
  })
  it('P10 supply-chain audit only checks file existence', () => {
    const a = sec.auditIncidentRunbooksAndSupplyChain()
    expect(a.compliant).toBe(true)
  })
})
