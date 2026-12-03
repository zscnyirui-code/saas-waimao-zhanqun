// FIX-M-I6-B 独立验收测试（J2-03，非实现方编写）：I6-03 告警分级对零宽字符与全角写法的规范化。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-03 告警分级：买家站大面积不可用、询盘丢失、收款回调积压、疑似数据泄露 7x24 叫醒值班）；
// M-I6 修复后安全审查低级余项：告警名里夹零宽字符或写成全角时规范化不到位，关键告警降成工作时间处理。
// 约定（接口）：classifyAlertRouting(kind) 先做 Unicode 兼容规范化（NFKC，全角转半角、U+3000 转空格）并去掉零宽与软连字符
//   （U+200B、U+200C、U+200D、U+2060、U+FEFF、U+00AD），再按“空白与连字符视同下划线、大小写不敏感”匹配；
//   关键告警返回 { paging: 'WAKE_ONCALL_24X7', queue: 'CRITICAL_PAGER' }，其余返回 { paging: 'WORK_HOURS_ONLY', queue: 'DAYTIME_OPS' }。
//   规范化后多出字符（如 INQUIRY_LOSSX、全角的 INQUIRY_LOSS２）不得被当成关键告警。
// 纯函数测试，不连数据库。

import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

function classify(kind: string) {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db }).classifyAlertRouting(kind)
}

const CRITICAL = { paging: 'WAKE_ONCALL_24X7', queue: 'CRITICAL_PAGER' }
const DAYTIME = { paging: 'WORK_HOURS_ONLY', queue: 'DAYTIME_OPS' }

const INVISIBLES: Array<[string, string]> = [
  ['​', 'U+200B 零宽空格'],
  ['‌', 'U+200C 零宽不连字'],
  ['‍', 'U+200D 零宽连字'],
  ['⁠', 'U+2060 词连接符'],
  ['﻿', 'U+FEFF 零宽不换行空格'],
  ['­', 'U+00AD 软连字符'],
]

const CRITICAL_KINDS = ['BUYER_SITE_MASS_OUTAGE', 'INQUIRY_LOSS', 'PAYMENT_WEBHOOK_BACKLOG', 'SUSPECTED_DATA_BREACH']

describe('FIX-M-I6-B · 关键告警名夹零宽字符仍叫醒值班', () => {
  for (const [ch, label] of INVISIBLES) {
    for (const kind of CRITICAL_KINDS) {
      // 在单词中间（第 3 个字符后）和下划线两侧各插一处
      const us = kind.indexOf('_')
      const tampered = `${kind.slice(0, 3)}${ch}${kind.slice(3, us)}${ch}${kind.slice(us)}`
      it(`${label} 插入 ${kind}：CRITICAL_PAGER`, () => {
        expect(classify(tampered)).toEqual(CRITICAL)
      })
    }
    it(`${label} 插在小写写法 inquiry loss 里：CRITICAL_PAGER`, () => {
      expect(classify(`inq${ch}uiry loss`)).toEqual(CRITICAL)
    })
  }
})

describe('FIX-M-I6-B · 全角写法仍叫醒值班', () => {
  const FULLWIDTH: Array<[string, string]> = [
    ['ＩＮＱＵＩＲＹ＿ＬＯＳＳ', '全角大写加全角下划线'],
    ['ｐａｙｍｅｎｔ－ｗｅｂｈｏｏｋ－ｂａｃｋｌｏｇ', '全角小写加全角连字符'],
    ['suspected　data　breach', 'U+3000 全角空格'],
    ['ＢＵＹＥＲ　ＳＩＴＥ　ＭＡＳＳ　ＯＵＴＡＧＥ', '全角字母加全角空格'],
  ]
  for (const [kind, label] of FULLWIDTH) {
    it(`${label} ${kind}：CRITICAL_PAGER`, () => {
      expect(classify(kind)).toEqual(CRITICAL)
    })
  }
  it('全角与零宽混用：Ｉ\\u200BＮＱＵＩＲＹ＿ＬＯＳＳ 为 CRITICAL_PAGER', () => {
    expect(classify('Ｉ​ＮＱＵＩＲＹ＿ＬＯＳＳ')).toEqual(CRITICAL)
  })
})

describe('FIX-M-I6-B · 现有写法不变、相近名字不升级', () => {
  it('buyer site mass outage、INQUIRY-LOSS 依旧 CRITICAL_PAGER', () => {
    expect(classify('buyer site mass outage')).toEqual(CRITICAL)
    expect(classify('INQUIRY-LOSS')).toEqual(CRITICAL)
  })

  const NON_CRITICAL: Array<[string, string]> = [
    ['INFO​_NOTICE', '普通告警夹零宽字符'],
    ['INQUIRY_LOSSX', '多一个字母'],
    ['ＩＮＱＵＩＲＹ＿ＬＯＳＳ２', '全角写法多一个全角数字'],
    ['INQUIRY_LOS', '少一个字母'],
    ['', '空串'],
  ]
  for (const [kind, label] of NON_CRITICAL) {
    it(`${label} ${JSON.stringify(kind)}：WORK_HOURS_ONLY / DAYTIME_OPS`, () => {
      expect(classify(kind)).toEqual(DAYTIME)
    })
  }
})
