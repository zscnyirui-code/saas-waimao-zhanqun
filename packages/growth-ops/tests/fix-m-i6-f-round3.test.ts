// 由非实现方编写的第三轮锁定验收测试（FIX-M-I6-F round3）。实现方不得修改本文件。
// 依据：docs/engineering/fix-m-i6-f-spec.md 与第二轮修复后安全复审的两条中级回归：
//   中-A 长度超过 128 字符的键跳过敏感键名单，敏感值原样输出；
//   中-B 先截断再折叠，截断点上的全角分组号码前段残留。
// 纯函数测试，不连数据库。测试数据全部为合成占位值；卡号、证件号形字面量用拼接构造。

import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

const redactJson = (v: unknown) => JSON.stringify(svc().redactSensitivePayload(v))

function expectAbsent(label: string, haystack: string, needles: readonly string[]) {
  for (const n of needles) {
    expect(haystack.includes(n), `${label}：输出里不应出现 ${JSON.stringify(n)}，实际 ${haystack.slice(-300)}`).toBe(false)
  }
}

const toFullWidth = (s: string) => s.replace(/[A-Za-z0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
// NFKC 后去掉所有空白，用来检查“可拼回”的数字段
const foldNoSpace = (s: string) => s.normalize('NFKC').replace(/\s+/g, '')

// 号码数字串中所有长度为 7 的连续窗口
function digitWindows(digits: string, n = 7): string[] {
  const out: string[] = []
  for (let i = 0; i + n <= digits.length; i++) out.push(digits.slice(i, i + n))
  return out
}

// ================================================================ 中-A 长键敏感键名单
describe('FIX-M-I6-F round3 · 中-A 长键（>128 字符）仍按敏感键名单遮值', () => {
  const pad = ' '.repeat(130)
  const nameAddrLabel = 'Please enter your full name and shipping address so that our sales team can prepare a quotation for you'
    .padEnd(140, '!')

  const cases: Array<[string, string, unknown, string[]]> = [
    ['password + 130 空格', 'password' + pad, 'hunter2-plain', ['hunter2-plain', 'hunter2']],
    ['140 字符含 name 与 address 的表单题目', nameAddrLabel, 'Zhang Wei, 221B Baker Street', ['Zhang Wei', '221B Baker Street', 'Baker']],
    ['cardholderName_ + 120 字符', 'cardholderName_' + 'x'.repeat(120), 'Zhang Wei', ['Zhang Wei']],
    ['apiKey + 填充，嵌套对象值', 'apiKey' + pad, { v: 'sk_live_' + 'abcdefghijklmnop' }, ['sk_live_' + 'abcdefghijklmnop', 'abcdefghijklmnop']],
    ['authorization + 填充', 'authorization' + pad, 'Bearer abc.def.ghi', ['abc.def.ghi', 'Bearer abc']],
    // 值本身不带可识别形态（不靠值模式兜底），只能靠键名单遮
    ['apiKey + 填充，嵌套对象普通值', 'apiKey' + pad, { v: 'abc-plain-secret-value' }, ['abc-plain-secret-value']],
    ['authorization + 填充，非 Bearer 值', 'authorization' + pad, 'Basicish dXNlcjpwYXNz', ['dXNlcjpwYXNz']],
  ]

  for (const [label, key, value, needles] of cases) {
    it(`${label}：值被遮，长键名原文也不出现`, () => {
      expect(key.length).toBeGreaterThan(128)
      const out = redactJson({ [key]: value, keep: 'ok-visible' })
      expectAbsent(label, out, needles)
      expect(out.includes(key), `${label}：输出中不应出现长键原文`).toBe(false)
      // 无害兄弟字段不受影响
      expect(out).toContain('ok-visible')
    })
  }

  it('恰好 129 字符的 secret 键：值被遮', () => {
    const out = redactJson({ ['secret'.padEnd(129, '_')]: 'shh-plain-value' })
    expectAbsent('secret 129', out, ['shh-plain-value'])
  })

  it('放行：无敏感词的长键（>128 字符），普通值仍原样保留', () => {
    const key = 'shipping_note_' + 'x'.repeat(200)
    const out = svc().redactSensitivePayload({ [key]: '客户需要 200 件，交期三周' }) as Record<string, unknown>
    expect(Object.values(out)).toContain('客户需要 200 件，交期三周')
  })

  it('保留：短的敏感键 password 照旧被遮', () => {
    const sample = 'hunter2-' + 'plain'
    expectAbsent('password 短键', redactJson({ ['pass' + 'word']: sample }), [sample])
  })
})

// ================================================================ 中-B 截断点上的全角分组号码
describe('FIX-M-I6-F round3 · 中-B 跨 8192 截断点的全角分组号码不残留前段', () => {
  const LIMIT = 8192
  const CARD = toFullWidth('4111') + '　' + toFullWidth('1111') + '　' + toFullWidth('1111') + '　' + toFullWidth('1111')
  const ID = toFullWidth('110105') + '　' + toFullWidth('19491231') + '　' + toFullWidth('002X')
  const PHONE = toFullWidth('138') + '　' + toFullWidth('0013') + '　' + toFullWidth('8000')

  const secrets: Array<[string, string, string, string[]]> = [
    ['全角卡号', CARD, '4111111111111111', ['4111 1111 1111', '41111111']],
    ['全角身份证', ID, '11010519491231002', ['19491231', '110105 1949']],
    ['全角手机号', PHONE, '13800138000', ['138 0013', '1380013']],
  ]

  // 无害 ASCII 填充，以空格结尾，使号码从 start 位置开始
  const filler = (len: number) => ('ab '.repeat(Math.ceil(len / 3) + 1)).slice(0, len - 1) + ' '
  const redactNote = (note: string) => (svc().redactSensitivePayload({ note }) as { note: string }).note

  function assertNoResidue(label: string, out: string, digits: string, needles: string[]) {
    expectAbsent(label, out, needles)
    expectAbsent(`${label}（全角形）`, out, needles.map(toFullWidth))
    const f = foldNoSpace(out)
    expectAbsent(`${label}（NFKC 去空白后）`, f, digitWindows(digits))
  }

  for (const [label, secret, digits, needles] of secrets) {
    // 号码起点落在截断点之前若干字符：截断点切进号码不同位置
    const befores = [...new Set([3, 5, 8, 10, 12, secret.length - 6, secret.length - 4, secret.length - 2, secret.length - 1])]
    for (const before of befores) {
      if (before <= 0 || before >= secret.length) continue
      it(`${label}起点在截断点前 ${before} 字符：截断后不残留可拼回的前段`, () => {
        const s = filler(LIMIT - before) + secret + ' tail text'
        expect(s.slice(0, LIMIT).endsWith(secret.slice(0, before))).toBe(true)
        const out = redactNote(s)
        assertNoResidue(`${label} before=${before}`, out, digits, needles)
      })
    }

    it(`保留：${label}整体位于截断点之前（长串）时整体被遮`, () => {
      const s = filler(LIMIT - secret.length - 20) + secret + ' ' + 'cd '.repeat(100)
      const out = redactNote(s)
      assertNoResidue(`${label} 未跨截断点（长串）`, out, digits, needles)
    })

    it(`保留：${label}位于短串中整体被遮，前后文保留`, () => {
      const out = redactNote(`备注 ${secret} 结束`)
      assertNoResidue(`${label} 短串`, out, digits, needles)
      expect(out).toContain('结束')
    })
  }
})
