// 由非实现方编写的第二轮锁定验收测试（FIX-M-I6-F round2）。实现方不得修改本文件。
// 依据：docs/engineering/fix-m-i6-f-spec.md（A2、B1、B2）与安全预审中级发现：
//   中-1 全角折叠回归与 NFKC；中-2 键名清洗性能与长键；中-3 sanitizeLogId 对分隔符形个人数据。
// 纯函数测试，不连数据库。测试数据全部为合成占位值；卡号、IBAN、证件号形字面量用拼接构造。

import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

const TENANT_A = '16000000-0000-4000-8000-0000000000f1'
const REQ_UUID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const TRACE_HEX = '4bf92f3577b34da6a3ce929d0e0e4736'

type LogInput = Parameters<ReturnType<typeof svc>['emitStructuredLog']>[0]

function emit(over: Record<string, unknown> = {}) {
  return svc().emitStructuredLog({
    level: 'INFO',
    tenantId: TENANT_A,
    requestId: REQ_UUID,
    traceId: TRACE_HEX,
    event: 'inquiry.received',
    context: {},
    ...over,
  } as unknown as LogInput)
}

function expectAbsent(label: string, haystack: string, needles: readonly string[]) {
  for (const n of needles) {
    expect(haystack.includes(n), `${label}：输出里不应出现 ${JSON.stringify(n)}，实际 ${haystack.slice(0, 400)}`).toBe(false)
  }
}

const toFullWidth = (s: string) => s.replace(/[A-Za-z0-9@.\-+]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
// 把输出做 NFKC 并去掉所有非字母数字字符，用来检查“可还原”的数字段
const folded = (s: string) => s.normalize('NFKC').replace(/[^A-Za-z0-9@.]/g, '')

// ================================================================ 中-1 全角折叠与 NFKC
describe('FIX-M-I6-F round2 · 中-1 全角文本脱敏（NFKC）', () => {
  const redactNote = (note: string) => JSON.stringify(svc().redactSensitivePayload({ note }))

  const ID_DIGITS = '110105' + '19491231' + '002'
  const IBAN_DIGITS = '89' + '3704' + '0044' + '0532' + '0130' + '00'
  const PHONE_DIGITS = '138' + '0013' + '8000'

  const cases: Array<[string, string, string[]]> = [
    ['全角 ID 前缀接身份证', 'ＩＤ' + '110105' + '19491231' + '002X', ['19491231', ID_DIGITS]],
    ['全角 IBAN 前缀接 IBAN', 'ＩＢＡＮ' + 'DE' + IBAN_DIGITS, ['370400440532013000', IBAN_DIGITS]],
    ['账号＋全角 No 接 IBAN', '账号Ｎｏ' + 'DE' + IBAN_DIGITS, ['370400440532013000', IBAN_DIGITS]],
    ['全角 Tel 接手机号', 'Ｔｅｌ+86' + PHONE_DIGITS, [PHONE_DIGITS]],
    ['全角数字身份证＋全角连字符', toFullWidth('110105') + '－' + toFullWidth('19491231') + '－' + toFullWidth('002') + 'Ｘ', ['19491231']],
    ['全角数字身份证＋全角空格', toFullWidth('110105') + '　' + toFullWidth('19491231') + '　' + toFullWidth('002') + 'Ｘ', ['19491231']],
    [
      '全角 IBAN 全角空格分组',
      ['ＤＥ８９', '３７０４', '００４４', '０５３２', '０１３０', '００'].join('　'),
      ['370400440532013000', '3704', '0532', '0130'],
    ],
  ]

  for (const [label, text, digitNeedles] of cases) {
    it(`${label}：不残留原串、全角数字段或其 ASCII 数字段`, () => {
      const out = redactNote(`备注 ${text} 结束`)
      // 原串本身
      expectAbsent(label, out, [text])
      // 原文的全角数字形
      expectAbsent(label, out, digitNeedles.map(toFullWidth))
      // 折叠后可还原的 ASCII 数字段
      expectAbsent(label, folded(out), digitNeedles)
      expect(out).toContain('结束')
    })
  }

  it('全角邮箱 ｂｏｂ＠ｅｘａｍｐｌｅ．ｃｏｍ：不残留原串，折叠后也不出现邮箱', () => {
    const fw = 'ｂｏｂ＠ｅｘａｍｐｌｅ．ｃｏｍ'
    const out = redactNote(`联系 ${fw} 结束`)
    expectAbsent('全角邮箱', out, [fw, 'ｂｏｂ＠', '＠ｅｘａｍｐｌｅ'])
    expectAbsent('全角邮箱(折叠)', folded(out), ['bob@example.com', 'bob@', '@example.com'])
    expect(out).toContain('结束')
  })

  it('放行：普通无敏感文本（含中文全角标点与短数字）原样不变', () => {
    const value = {
      note: '客户需要 200 件 SKU-1001，交期三周，谢谢！',
      memo: '请于下周一回复，Thanks。',
      ref: 'ORD-2026-0042',
    }
    expect(svc().redactSensitivePayload(value)).toEqual(value)
  })
})

// ================================================================ 中-2 键名清洗性能与长键
describe('FIX-M-I6-F round2 · 中-2 键名清洗性能预算与长键', () => {
  it('1999 个 8192 字符的 "1-" 重复键：同步调用 < 500ms', () => {
    const obj: Record<string, number> = {}
    for (let i = 0; i < 1999; i++) {
      const k = `k${i}_` + '1-'.repeat(4096)
      obj[k.slice(0, 8192)] = i
    }
    const t0 = performance.now()
    svc().redactSensitivePayload(obj)
    const dt = performance.now() - t0
    expect(dt, `耗时 ${dt.toFixed(1)}ms`).toBeLessThan(500)
  })

  it('1999 个 50KB 全角字符键：同步调用 < 1000ms', () => {
    const obj: Record<string, number> = {}
    const body = '１－'.repeat(25_000)
    for (let i = 0; i < 1999; i++) obj[`k${i}_` + body] = i
    const t0 = performance.now()
    svc().redactSensitivePayload(obj)
    const dt = performance.now() - t0
    expect(dt, `耗时 ${dt.toFixed(1)}ms`).toBeLessThan(1000)
  })

  it('单个 2,000,000 字符全角值：同步调用 < 500ms', () => {
    const value = { note: '１－'.repeat(1_000_000) }
    const t0 = performance.now()
    svc().redactSensitivePayload(value)
    const dt = performance.now() - t0
    expect(dt, `耗时 ${dt.toFixed(1)}ms`).toBeLessThan(500)
  })

  it('长键（>128 字符）：输出键名不是原键，输出中不出现原长键内容', () => {
    const longKeys = ['a'.repeat(129), 'shipping_note_' + 'x'.repeat(200), 'k_' + '1-'.repeat(100)]
    const obj: Record<string, string> = {}
    for (const k of longKeys) obj[k] = 'v'
    const out = svc().redactSensitivePayload(obj) as Record<string, unknown>
    const outKeys = Object.keys(out)
    expect(outKeys).toHaveLength(longKeys.length)
    const json = JSON.stringify(out)
    for (const k of longKeys) {
      expect(outKeys.includes(k), `长键 ${k.slice(0, 20)}… 不应原样作为输出键`).toBe(false)
      expect(json.includes(k), `输出中不应出现长键原文 ${k.slice(0, 20)}…`).toBe(false)
    }
    for (const ok of outKeys) {
      expect(ok.length, `输出键 ${ok.slice(0, 40)} 应为短占位`).toBeLessThanOrEqual(128)
    }
  })
})

// ================================================================ 中-3 sanitizeLogId
describe('FIX-M-I6-F round2 · 中-3 requestId / traceId 分隔符形个人数据', () => {
  const bad = [
    ['手机号连字符分组', '138' + '-1234-' + '5678'],
    ['身份证 18 位', '110105' + '19491231' + '002X'],
    ['卡号连字符分组', '4111' + '-1111-' + '1111' + '-1111'],
    ['IBAN', 'DE89' + '3704' + '0044' + '0532' + '0130' + '00'],
  ] as const

  for (const field of ['requestId', 'traceId'] as const) {
    for (const [label, v] of bad) {
      it(`${field} 为${label}：写 [INVALID_ID]，日志条目中不出现原值`, () => {
        const entry = emit({ [field]: v })
        expect(entry[field], `${field}=${v}`).toBe('[INVALID_ID]')
        expectAbsent(`${field} ${label}`, JSON.stringify(entry), [v])
      })
    }

    it(`放行：${field} 为 req-abc123 与 UUID 原样保留`, () => {
      for (const ok of ['req-abc123', REQ_UUID]) {
        expect(emit({ [field]: ok })[field], `${field}=${ok}`).toBe(ok)
      }
    })
  }
})
