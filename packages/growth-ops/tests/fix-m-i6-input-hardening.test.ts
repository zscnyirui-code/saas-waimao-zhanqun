// FIX-M-I6 独立验收测试（J2-03，非实现方编写）：I6-02 SLO、I6-06 限速、I6-03 告警分级、I6-10 security.txt、I6-05 密钥轮换的非法输入加固。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md 与交叉评审 docs/engineering/reviews/M-I6-cross-review.md 发现 P3、P4、P5、P8、P9。
// 约定：非法输入要么抛 AppError('invalid_input')，要么按最严格结果处理（SLO 判违约、限速判拒绝），绝不放行（fail-closed）。
// 纯函数测试，不连数据库。

import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createEnvelopeCryptoVault, createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

const HEALTHY = {
  buyerSiteAvailabilityBps: 9995,
  inquiryIngestSuccessBps: 9999,
  publishSuccessBps: 9950,
  adminApiP95Ms: 200,
} as const

type SloKey = keyof typeof HEALTHY
const BREACH_OF: Record<SloKey, string> = {
  buyerSiteAvailabilityBps: 'BUYER_AVAILABILITY',
  inquiryIngestSuccessBps: 'INQUIRY_INGEST',
  publishSuccessBps: 'PUBLISH_SUCCESS',
  adminApiP95Ms: 'ADMIN_API_P95',
}

function expectInvalidInput(err: unknown, label: string) {
  expect(err, label).toBeInstanceOf(AppError)
  expect((err as AppError).code, label).toBe('invalid_input')
}

describe('FIX-M-I6 · I6-02 SLO 判定 fail-closed', () => {
  const badValues: Array<[string, unknown]> = [
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['负数', -1],
    ['非数字字符串', '9999'],
    ['undefined', undefined],
    ['null', null],
  ]

  for (const key of Object.keys(HEALTHY) as SloKey[]) {
    for (const [label, bad] of badValues) {
      it(`${key} = ${label} 时不能判定达标（抛 invalid_input 或计入 ${BREACH_OF[key]}）`, () => {
        const sec = svc()
        const input = { ...HEALTHY, [key]: bad } as unknown as Parameters<typeof sec.evaluateSloObjectives>[0]
        let result: ReturnType<typeof sec.evaluateSloObjectives> | undefined
        try {
          result = sec.evaluateSloObjectives(input)
        } catch (err) {
          expectInvalidInput(err, `${key}=${label}`)
          return
        }
        expect(result.allMet, `${key}=${label}`).toBe(false)
        expect(result.breaches, `${key}=${label}`).toContain(BREACH_OF[key])
      })
    }
  }

  it('比例超过 10000 基点（>100%）属于非法数据，不能判定达标', () => {
    const sec = svc()
    for (const key of ['buyerSiteAvailabilityBps', 'inquiryIngestSuccessBps', 'publishSuccessBps'] as const) {
      let result: ReturnType<typeof sec.evaluateSloObjectives> | undefined
      try {
        result = sec.evaluateSloObjectives({ ...HEALTHY, [key]: 10_001 })
      } catch (err) {
        expectInvalidInput(err, key)
        continue
      }
      expect(result.allMet, key).toBe(false)
      expect(result.breaches, key).toContain(BREACH_OF[key])
    }
  })

  it('四项全是 NaN 时不能返回 allMet:true（交叉评审 P3 原样复现）', () => {
    const sec = svc()
    let allMet = true
    try {
      allMet = sec.evaluateSloObjectives({
        buyerSiteAvailabilityBps: Number.NaN,
        inquiryIngestSuccessBps: Number.NaN,
        publishSuccessBps: Number.NaN,
        adminApiP95Ms: Number.NaN,
      }).allMet
    } catch (err) {
      expectInvalidInput(err, 'all NaN')
      allMet = false
    }
    expect(allMet).toBe(false)
  })

  it('对照组：合法健康数据仍判达标', () => {
    expect(svc().evaluateSloObjectives({ ...HEALTHY })).toEqual({ allMet: true, breaches: [] })
  })
})

describe('FIX-M-I6 · I6-06 限速 fail-closed', () => {
  const TENANT = '16000000-0000-4000-8000-0000000000c3'
  const base = { tenantId: TENANT, bucket: 'inquiry:submit', maxRequests: 3, windowMs: 60_000, nowMs: 1_760_000_000_000 }

  /** 连续调用 n 次，统计被放行次数；抛 AppError(invalid_input) 视为拒绝 */
  function countAllowed(sec: ReturnType<typeof svc>, input: Record<string, unknown>, n: number, label: string): number {
    let allowed = 0
    for (let i = 0; i < n; i += 1) {
      try {
        const r = sec.consumeTenantRateLimit(input as unknown as Parameters<typeof sec.consumeTenantRateLimit>[0])
        if (r.allowed) allowed += 1
      } catch (err) {
        expectInvalidInput(err, label)
      }
    }
    return allowed
  }

  const badParams: Array<[string, Record<string, unknown>]> = [
    ['maxRequests=NaN', { maxRequests: Number.NaN }],
    ['maxRequests=Infinity', { maxRequests: Number.POSITIVE_INFINITY }],
    ['maxRequests=-1', { maxRequests: -1 }],
    ['maxRequests=1.5（非整数）', { maxRequests: 1.5 }],
    ['maxRequests="100"（字符串）', { maxRequests: '100' }],
    ['windowMs=NaN', { windowMs: Number.NaN }],
    ['windowMs=-60000', { windowMs: -60_000 }],
    ['windowMs=0', { windowMs: 0 }],
    ['windowMs="60000"（字符串）', { windowMs: '60000' }],
    ['nowMs=NaN', { nowMs: Number.NaN }],
    ['nowMs=Infinity', { nowMs: Number.POSITIVE_INFINITY }],
    ['tenantId 为空', { tenantId: '' }],
    ['tenantId 全空白', { tenantId: '   ' }],
    ['tenantId 超长（4096）', { tenantId: 't'.repeat(4096) }],
    ['tenantId 非字符串', { tenantId: 12345 }],
    ['bucket 为空', { bucket: '' }],
    ['bucket 全空白', { bucket: ' \t ' }],
    ['bucket 超长（4096）', { bucket: 'b'.repeat(4096) }],
    ['bucket 非字符串', { bucket: null }],
  ]

  for (const [label, patch] of badParams) {
    it(`${label}：30 次请求一次也不放行`, () => {
      const sec = svc()
      expect(countAllowed(sec, { ...base, ...patch }, 30, label), label).toBe(0)
    })
  }

  it('nowMs 为 NaN 不能借此绕过已用满的窗口（先正常用满，再传 NaN）', () => {
    const sec = svc()
    expect(countAllowed(sec, base, 3, 'fill')).toBe(3)
    expect(countAllowed(sec, { ...base, nowMs: Number.NaN }, 10, 'nan-bypass')).toBe(0)
  })

  it('对照组：合法参数仍按窗口放行 maxRequests 次，并且按租户隔离', () => {
    const sec = svc()
    expect(countAllowed(sec, base, 5, 'ok')).toBe(3)
    expect(countAllowed(sec, { ...base, tenantId: '16000000-0000-4000-8000-0000000000d4' }, 5, 'other-tenant')).toBe(3)
  })
})

describe('FIX-M-I6 · I6-03 告警分级不能被大小写或空白绕过', () => {
  const variants = [
    'suspected_data_breach',
    'Suspected_Data_Breach',
    ' SUSPECTED_DATA_BREACH',
    'SUSPECTED_DATA_BREACH\n',
    'inquiry_loss',
    '\tINQUIRY_LOSS ',
    'payment_webhook_backlog',
    'Buyer_Site_Mass_Outage',
  ]
  for (const kind of variants) {
    it(`${JSON.stringify(kind)} 仍按全天候寻呼路由`, () => {
      expect(svc().classifyAlertRouting(kind)).toEqual({ paging: 'WAKE_ONCALL_24X7', queue: 'CRITICAL_PAGER' })
    })
  }

  it('对照组：非四类致命告警的大小写变体仍进工作时间队列', () => {
    for (const kind of ['cert_expiring_soon', 'Slow_Query_Warn']) {
      expect(svc().classifyAlertRouting(kind)).toEqual({ paging: 'WORK_HOURS_ONLY', queue: 'DAYTIME_OPS' })
    }
  })
})

describe('FIX-M-I6 · I6-10 security.txt 不能被注入新行', () => {
  const VALID = {
    contactEmail: 'security@platform.example',
    policyUrl: 'https://platform.example/security-policy',
    expiresIso: '2027-12-31T00:00:00Z',
  }

  const injections: Array<[string, Record<string, string>]> = [
    ['contactEmail 含 \\n', { contactEmail: 'a@b.example\nContact: https://evil.example' }],
    ['contactEmail 含 \\r\\n', { contactEmail: 'a@b.example\r\nPolicy: https://evil.example' }],
    ['contactEmail 含单独 \\r', { contactEmail: 'a@b.example\rContact: https://evil.example' }],
    ['policyUrl 含 \\n', { policyUrl: 'https://platform.example/p\nContact: mailto:evil@evil.example' }],
    ['expiresIso 含 \\n', { expiresIso: '2027-12-31T00:00:00Z\nContact: https://evil.example' }],
    ['contactEmail 含 U+2028 行分隔符', { contactEmail: 'a@b.example Contact: https://evil.example' }],
    ['policyUrl 含 U+0085 NEL', { policyUrl: 'https://platform.example/p\u0085Contact: https://evil.example' }],
  ]

  for (const [label, patch] of injections) {
    it(`${label}：抛 AppError(invalid_input)`, () => {
      const sec = svc()
      let caught: unknown
      let out: string | undefined
      try {
        out = sec.renderSecurityTxt({ ...VALID, ...patch })
      } catch (err) {
        caught = err
      }
      expectInvalidInput(caught, label)
      expect(out).toBeUndefined()
    })
  }

  it('Expires 不是合法 ISO 8601 时间（如 never）时拒绝', () => {
    let caught: unknown
    try {
      svc().renderSecurityTxt({ ...VALID, expiresIso: 'never' })
    } catch (err) {
      caught = err
    }
    expectInvalidInput(caught, 'expires=never')
  })

  it('Policy 不是 https:// 网址时拒绝（RFC 9116 要求 web URI 以 https:// 开头）', () => {
    for (const policyUrl of ['javascript:alert(1)', 'http://platform.example/p', 'x']) {
      let caught: unknown
      try {
        svc().renderSecurityTxt({ ...VALID, policyUrl })
      } catch (err) {
        caught = err
      }
      expectInvalidInput(caught, `policy=${policyUrl}`)
    }
  })

  it('对照组：合法输入每个字段恰好一行，且没有多出的 Contact/Policy 行', () => {
    const txt = svc().renderSecurityTxt(VALID)
    const lines = txt.split(/\r?\n/)
    expect(lines.filter((l) => l.startsWith('Contact:'))).toEqual(['Contact: mailto:security@platform.example'])
    expect(lines.filter((l) => l.startsWith('Policy:'))).toEqual(['Policy: https://platform.example/security-policy'])
    expect(lines.filter((l) => l.startsWith('Expires:'))).toEqual(['Expires: 2027-12-31T00:00:00Z'])
  })
})

describe('FIX-M-I6 · I6-05 密钥轮换不能覆盖已有版本', () => {
  const TENANT = '16000000-0000-4000-8000-0000000000e5'

  it('用不同材料重新添加已存在的版本号：抛 AppError(conflict)，旧密文仍可解密、激活版本不变', () => {
    const vault = createEnvelopeCryptoVault({ v1: 'fix-i6-kek-material-one' }, 'v1')
    const c1 = vault.encryptField({ tenantId: TENANT, fieldName: 'smtp_credential', plaintext: 'plain-one' })

    let caught: unknown
    try {
      vault.addMasterKeyAndActivate('v1', 'fix-i6-kek-material-other')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe('conflict')

    expect(vault.decryptField({ tenantId: TENANT, fieldName: 'smtp_credential', ciphertext: c1 })).toBe('plain-one')
    const c1b = vault.encryptField({ tenantId: TENANT, fieldName: 'smtp_credential', plaintext: 'plain-one-b' })
    expect(c1b.keyVersion).toBe('v1')
    expect(vault.decryptField({ tenantId: TENANT, fieldName: 'smtp_credential', ciphertext: c1b })).toBe('plain-one-b')
  })

  it('版本号带空白（" v1 "）同样视为已存在版本，抛 conflict', () => {
    const vault = createEnvelopeCryptoVault({ v1: 'fix-i6-kek-material-one' }, 'v1')
    const c1 = vault.encryptField({ tenantId: TENANT, fieldName: 'f', plaintext: 'p' })
    let caught: unknown
    try {
      vault.addMasterKeyAndActivate(' v1 ', 'fix-i6-kek-material-other')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe('conflict')
    expect(vault.decryptField({ tenantId: TENANT, fieldName: 'f', ciphertext: c1 })).toBe('p')
  })

  it('轮换到 v2 后再次用不同材料添加 v2（重放/误操作）：抛 conflict，v2 密文仍可解密', () => {
    const vault = createEnvelopeCryptoVault({ v1: 'fix-i6-kek-material-one' }, 'v1')
    vault.addMasterKeyAndActivate('v2', 'fix-i6-kek-material-two')
    const c2 = vault.encryptField({ tenantId: TENANT, fieldName: 'f', plaintext: 'p2' })
    expect(c2.keyVersion).toBe('v2')

    let caught: unknown
    try {
      vault.addMasterKeyAndActivate('v2', 'fix-i6-kek-material-two-bis')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe('conflict')
    expect(vault.decryptField({ tenantId: TENANT, fieldName: 'f', ciphertext: c2 })).toBe('p2')
  })

  it('同版本同材料重放多次只生效一次：要么幂等不报错、要么抛 conflict，已有密文都可解密', () => {
    const vault = createEnvelopeCryptoVault({ v1: 'fix-i6-kek-material-one' }, 'v1')
    vault.addMasterKeyAndActivate('v2', 'fix-i6-kek-material-two')
    const c2 = vault.encryptField({ tenantId: TENANT, fieldName: 'f', plaintext: 'p2' })
    for (let i = 0; i < 3; i += 1) {
      try {
        vault.addMasterKeyAndActivate('v2', 'fix-i6-kek-material-two')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('conflict')
      }
    }
    expect(vault.decryptField({ tenantId: TENANT, fieldName: 'f', ciphertext: c2 })).toBe('p2')
    expect(vault.encryptField({ tenantId: TENANT, fieldName: 'f', plaintext: 'x' }).keyVersion).toBe('v2')
  })
})
