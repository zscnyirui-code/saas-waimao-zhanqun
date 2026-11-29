// 验收测试：角色与权限矩阵、谁能改谁的角色、信任等级、自主度。
// 期望值全部抄自规格，不取自实现：
//   权限矩阵    docs/spec/00-共用规范.md §5.2（21 行 × 6 个角色）
//   角色        A2-01；可授权与审批人 A2-07；询盘可见范围 A2-06；联系方式 D2-08；转让所有权 A2-04
//   核销        E3-09（需财务角色并填备注）
//   信任等级    A4-01 至 A4-04
//   自主度      H6-01、H6-02
//   默认拒绝    docs/SECURITY.md 威胁清单：不认识的能力、等级、动作一律拒绝
// 实现里只借用“权限点叫什么名字、函数怎么调用”，不借用任何一格的取值。

import { describe, expect, it } from 'vitest'
import {
  ACTION_AUTONOMY,
  AUTONOMY_LEVELS,
  AppError,
  PERMISSIONS,
  PERMISSION_MATRIX,
  ROLES,
  TRUST_LEVELS,
  TRUST_REQUIREMENTS,
  accessOf,
  assertCan,
  assertTrust,
  autonomyAllowed,
  can,
  canAssignRole,
  grantablePermissions,
  isPermission,
  isRole,
  permissionsOf,
  trustAllows,
} from '../src/index.ts'
import type { AutonomousAction, AutonomyLevel, Condition, Member, Permission, Role, TrustCapability, TrustLevel } from '../src/index.ts'

/** 运行 fn，要求它抛出 AppError，并把这个错误交回来检查 */
function 抛出的错误(fn: () => unknown): AppError {
  try {
    fn()
  } catch (e) {
    if (e instanceof AppError) return e
    throw new Error(`抛出的不是 AppError：${String(e)}`)
  }
  throw new Error('应当抛出错误，但没有抛')
}

// ---------------------------------------------------------------- 规格 §5.2 的矩阵，逐格照抄

/** A2-01 的六个角色，按矩阵的列顺序 */
const 角色列 = [
  ['所有者', 'OWNER'],
  ['管理员', 'ADMIN'],
  ['编辑', 'EDITOR'],
  ['业务', 'SALES'],
  ['财务', 'FINANCE'],
  ['只读', 'VIEWER'],
] as const satisfies readonly (readonly [string, Role])[]

/** ✓ 可操作，○ 只读，空白为不可见；“可授权”与括号里的限定照规格原文 */
type 格 = '✓' | '○' | '可授权' | '' | '✓（可限本人）' | '○（不含联系方式）' | '✓（需所有者同意）'

//    资源与动作                    权限点                      所有者 管理员 编辑      业务              财务                  只读
const 矩阵: readonly (readonly [string, Permission, 格, 格, 格, 格, 格, 格])[] = [
  ['成员与角色', 'member.manage', '✓', '✓', '', '', '', ''],
  ['钱包、充值与预算', 'wallet.manage', '✓', '○', '', '', '✓', ''],
  ['资料上传、事实确认', 'fact.manage', '✓', '✓', '✓', '', '', '○'],
  ['产品与素材', 'product.manage', '✓', '✓', '✓', '○', '', '○'],
  ['编辑页面', 'page.edit', '✓', '✓', '✓', '', '', '○'],
  ['发布与回滚', 'site.publish', '✓', '✓', '可授权', '', '', ''],
  ['域名', 'domain.manage', '✓', '✓', '', '', '', ''],
  ['查看询盘', 'inquiry.view', '✓', '✓', '', '✓（可限本人）', '○', '○（不含联系方式）'],
  ['回复询盘', 'inquiry.reply', '✓', '✓', '', '✓', '', ''],
  ['导出询盘与客户', 'inquiry.export', '✓', '✓', '', '', '', ''],
  ['创建报价', 'quote.create', '✓', '✓', '', '✓', '✓', ''],
  ['批准并发送报价', 'quote.send', '✓', '✓', '', '可授权', '', ''],
  ['连接支付机构、改收款账户', 'psp.manage', '✓', '', '', '', '✓（需所有者同意）', ''],
  ['创建收款请求', 'payment_request.create', '✓', '✓', '', '✓', '✓', ''],
  ['退款', 'refund.create', '✓', '', '', '', '✓', ''],
  ['连接社媒账号', 'social.connect', '✓', '✓', '', '', '', ''],
  ['签署与撤销常设授权', 'autopilot.grant', '✓', '✓', '', '', '', ''],
  ['改内容计划、取消帖子', 'content_plan.manage', '✓', '✓', '✓', '', '', ''],
  ['企业验证', 'kyb.manage', '✓', '', '', '', '', ''],
  ['查看审计日志', 'audit.view', '✓', '✓', '', '', '', ''],
  ['删除租户、导出全部数据', 'tenant.delete_export', '✓', '', '', '', '', ''],
]

/** 矩阵之外、由功能点单独要求的权限：E3-09 银行转账核销“需财务角色并填备注” */
const 矩阵之外的权限: readonly Permission[] = ['payment.reconcile']

/** 括号里的限定在代码里叫什么 */
const 限定对应: Record<string, Condition> = {
  可限本人: 'own_only_if_configured',
  不含联系方式: 'redact_contact',
  需所有者同意: 'owner_consent_required',
}

type 记号 = '✓' | '○' | '可授权' | ''

function 解析(原文: 格): { 记号: 记号; 限定: Condition[] } {
  const m = /^(✓|○|可授权|)(?:（(.+)）)?$/.exec(原文)
  if (!m) throw new Error(`矩阵里有认不出的格子：${原文}`)
  const 限定文字 = m[2]
  if (限定文字 === undefined) return { 记号: m[1] as 记号, 限定: [] }
  const 限定 = 限定对应[限定文字]
  if (限定 === undefined) throw new Error(`矩阵里有认不出的限定：${限定文字}`)
  return { 记号: m[1] as 记号, 限定: [限定] }
}

function 格子(行: (typeof 矩阵)[number], 列: number): { 记号: 记号; 限定: Condition[] } {
  const 原文 = 行[列 + 2]
  if (原文 === undefined || !/^(✓|○|可授权|)/.test(原文)) throw new Error('矩阵行的列数不对')
  return 解析(原文 as 格)
}

const 级别: Record<记号, 'write' | 'read' | 'none'> = { '✓': 'write', '○': 'read', 可授权: 'none', '': 'none' }

describe('角色（A2-01）', () => {
  it('恰好六个：所有者、管理员、编辑、业务、财务、只读', () => {
    expect([...ROLES].sort()).toEqual(角色列.map(([, r]) => r).sort())
  })

  it('isRole 只认这六个取值，大小写敏感，不认别的类型', () => {
    for (const [, r] of 角色列) expect(isRole(r)).toBe(true)
    for (const v of ['owner', 'SUPERADMIN', 'PLATFORM_ADMIN', '', ' OWNER', null, undefined, 1, {}, ['OWNER']]) expect(isRole(v)).toBe(false)
  })
})

describe('权限矩阵的范围（A2-02：矩阵在代码里只定义一处）', () => {
  it('代码里的权限点 = 矩阵 21 行 + E3-09 的核销，不多不少', () => {
    const 规格 = [...矩阵.map(([, p]) => p), ...矩阵之外的权限]
    expect(new Set(规格).size).toBe(22)
    expect([...PERMISSIONS].sort()).toEqual([...规格].sort())
    expect(Object.keys(PERMISSION_MATRIX).sort()).toEqual([...规格].sort())
  })

  it('每个权限点对应的正是规格里那一行（按行名核对）', () => {
    for (const [行名, 权限] of 矩阵) expect(PERMISSION_MATRIX[权限].label, 权限).toBe(行名)
  })

  it('isPermission 只认矩阵里的权限点', () => {
    for (const [, 权限] of 矩阵) expect(isPermission(权限)).toBe(true)
    for (const v of ['member', 'member.manage ', 'MEMBER.MANAGE', 'toString', '__proto__', '', null, undefined, 0]) expect(isPermission(v)).toBe(false)
  })

  it('抄写核对：21 行 × 6 列共 126 格；每个角色各有多少格可操作、只读、可授权、不可见，与对着规格原表逐列数出来的一致', () => {
    //          规格原表里逐列数出来的：  ✓   ○  可授权  空白
    const 逐列数出: Record<Role, readonly [number, number, number, number]> = {
      OWNER: [21, 0, 0, 0],
      ADMIN: [16, 1, 0, 4],
      EDITOR: [4, 0, 1, 16],
      SALES: [4, 1, 1, 15],
      FINANCE: [5, 1, 0, 15],
      VIEWER: [0, 4, 0, 17],
    }
    expect(矩阵).toHaveLength(21)
    角色列.forEach(([角色名, 角色], 列) => {
      // 测试里抄的这一列
      const 抄的: Record<记号, number> = { '✓': 0, '○': 0, 可授权: 0, '': 0 }
      for (const 行 of 矩阵) 抄的[格子(行, 列).记号] += 1
      expect([抄的['✓'], 抄的['○'], 抄的.可授权, 抄的['']], `测试里抄的 ${角色名} 一列`).toEqual(逐列数出[角色])
      // 实现里的这一列
      const 实现 = { 可操作: 0, 只读: 0, 可授权: 0, 不可见: 0 }
      for (const [, 权限] of 矩阵) {
        const a = accessOf({ role: 角色 }, 权限)
        if (a.grantable) 实现.可授权 += 1
        else if (a.level === 'write') 实现.可操作 += 1
        else if (a.level === 'read') 实现.只读 += 1
        else 实现.不可见 += 1
      }
      expect([实现.可操作, 实现.只读, 实现.可授权, 实现.不可见], `实现里的 ${角色名} 一列`).toEqual(逐列数出[角色])
    })
  })
})

describe('§5.2 权限矩阵逐格', () => {
  for (const 行 of 矩阵) {
    const [行名, 权限] = 行
    describe(`${行名}（${权限}）`, () => {
      角色列.forEach(([角色名, 角色], 列) => {
        const { 记号, 限定 } = 格子(行, 列)
        const 显示 = 记号 === '' ? '不可见' : 记号 === '✓' ? '可操作' : 记号 === '○' ? '只读' : '可授权'
        const 限定说明 = 限定.length > 0 ? `，附带限定 ${限定.join('、')}` : ''

        it(`${角色名}：${显示}${限定说明}`, () => {
          const 成员: Member = { role: 角色 }
          const a = accessOf(成员, 权限)
          expect(a.level).toBe(级别[记号])
          expect(a.grantable).toBe(记号 === '可授权')
          expect([...a.conditions]).toEqual(限定)

          // read 模式：只读和可操作都通过；write 模式：只有可操作通过
          expect(can(成员, 权限, 'read')).toBe(记号 === '✓' || 记号 === '○')
          expect(can(成员, 权限, 'write')).toBe(记号 === '✓')

          if (记号 !== '可授权') {
            // 只有“可授权”的格子吃单独授权：别的格子即使带着这项授权，结果也不变
            const 带授权: Member = { role: 角色, grants: [权限] }
            expect(can(带授权, 权限, 'write')).toBe(记号 === '✓')
            expect(can(带授权, 权限, 'read')).toBe(记号 === '✓' || 记号 === '○')
          }
        })
      })
    })
  }
})

describe('只读与可操作在 read / write 两种模式下的区别', () => {
  it('只读的格子：read 通过，write 被拒并抛 forbidden（403）', () => {
    const 只读格: [Role, Permission][] = [
      ['ADMIN', 'wallet.manage'],
      ['VIEWER', 'fact.manage'],
      ['SALES', 'product.manage'],
      ['VIEWER', 'product.manage'],
      ['VIEWER', 'page.edit'],
      ['FINANCE', 'inquiry.view'],
      ['VIEWER', 'inquiry.view'],
    ]
    for (const [role, 权限] of 只读格) {
      expect(() => assertCan({ role }, 权限, 'read'), `${role} ${权限}`).not.toThrow()
      const e = 抛出的错误(() => assertCan({ role }, 权限, 'write'))
      expect(e.code).toBe('forbidden')
      expect(e.status).toBe(403)
    }
  })

  it('不传模式时按“可操作”判断：只读的角色不通过', () => {
    expect(can({ role: 'VIEWER' }, 'page.edit')).toBe(false)
    expect(can({ role: 'ADMIN' }, 'wallet.manage')).toBe(false)
    expect(can({ role: 'OWNER' }, 'wallet.manage')).toBe(true)
    expect(() => assertCan({ role: 'VIEWER' }, 'fact.manage')).toThrow(AppError)
    expect(() => assertCan({ role: 'EDITOR' }, 'fact.manage')).not.toThrow()
  })

  it('不可见的格子：read 和 write 都被拒，错误码 forbidden', () => {
    for (const 模式 of ['read', 'write'] as const) {
      const e = 抛出的错误(() => assertCan({ role: 'SALES' }, 'wallet.manage', 模式))
      expect(e.code).toBe('forbidden')
      expect(e.status).toBe(403)
    }
  })

  it('A2 验收：每个权限点，用没有权限的角色去“操作”都被拒', () => {
    for (const 行 of 矩阵) {
      const [行名, 权限] = 行
      角色列.forEach(([角色名, 角色], 列) => {
        const { 记号 } = 格子(行, 列)
        const 调用 = (): unknown => assertCan({ role: 角色 }, 权限, 'write')
        if (记号 === '✓') expect(调用, `${行名} × ${角色名}`).not.toThrow()
        else expect(抛出的错误(调用).code, `${行名} × ${角色名}`).toBe('forbidden')
      })
    }
  })

  it('不认识的角色一律不可见', () => {
    const 冒牌 = { role: 'SUPERADMIN' as string as Role }
    for (const [, 权限] of 矩阵) {
      expect(can(冒牌, 权限, 'read'), 权限).toBe(false)
      expect(can(冒牌, 权限, 'write'), 权限).toBe(false)
    }
  })

  it('不认识的权限点不放行（返回 false 或抛错都算，不能返回 true）', () => {
    const 冒牌权限 = 'tenant.do_anything' as string as Permission
    let 结果: boolean
    try {
      结果 = can({ role: 'OWNER' }, 冒牌权限, 'read')
    } catch {
      结果 = false
    }
    expect(结果).toBe(false)
  })
})

describe('括号里的限定', () => {
  it('业务查看询盘：可限本人（A2-06），由调用方按租户设置落实', () => {
    expect([...assertCan({ role: 'SALES' }, 'inquiry.view', 'read')]).toEqual(['own_only_if_configured'])
    expect([...assertCan({ role: 'SALES' }, 'inquiry.view', 'write')]).toEqual(['own_only_if_configured'])
  })

  it('只读角色查看询盘：不含联系方式（D2-08）', () => {
    expect([...assertCan({ role: 'VIEWER' }, 'inquiry.view', 'read')]).toEqual(['redact_contact'])
  })

  it('财务连接支付机构、改收款账户：需所有者同意', () => {
    expect([...assertCan({ role: 'FINANCE' }, 'psp.manage', 'write')]).toEqual(['owner_consent_required'])
  })

  it('没有括号的格子不带任何限定：所有者、管理员、财务看询盘都是完整的', () => {
    expect([...assertCan({ role: 'OWNER' }, 'inquiry.view')]).toEqual([])
    expect([...assertCan({ role: 'ADMIN' }, 'inquiry.view')]).toEqual([])
    expect([...assertCan({ role: 'FINANCE' }, 'inquiry.view', 'read')]).toEqual([])
    expect([...assertCan({ role: 'OWNER' }, 'psp.manage')]).toEqual([])
  })

  it('全矩阵只有三格带限定', () => {
    const 带限定: string[] = []
    for (const [, 权限] of 矩阵) for (const [, 角色] of 角色列) if (accessOf({ role: 角色 }, 权限).conditions.length > 0) 带限定.push(`${权限}/${角色}`)
    expect(带限定.sort()).toEqual(['inquiry.view/SALES', 'inquiry.view/VIEWER', 'psp.manage/FINANCE'])
  })
})

describe('“可授权”的格子：默认不可，单独授权后可操作', () => {
  it('编辑默认不能发布与回滚', () => {
    const 编辑: Member = { role: 'EDITOR' }
    expect(can(编辑, 'site.publish', 'write')).toBe(false)
    expect(can(编辑, 'site.publish', 'read')).toBe(false)
    expect(accessOf(编辑, 'site.publish')).toMatchObject({ level: 'none', grantable: true })
    const e = 抛出的错误(() => assertCan(编辑, 'site.publish'))
    expect(e.code).toBe('forbidden')
  })

  it('编辑被单独授权后可以发布与回滚', () => {
    const 编辑: Member = { role: 'EDITOR', grants: ['site.publish'] }
    expect(can(编辑, 'site.publish', 'write')).toBe(true)
    expect(can(编辑, 'site.publish', 'read')).toBe(true)
    expect(accessOf(编辑, 'site.publish').level).toBe('write')
    expect(() => assertCan(编辑, 'site.publish')).not.toThrow()
  })

  it('业务默认不能批准并发送报价（E1 验收：没有报价权限的成员无法发送）', () => {
    const 业务: Member = { role: 'SALES' }
    expect(can(业务, 'quote.send', 'write')).toBe(false)
    expect(accessOf(业务, 'quote.send')).toMatchObject({ level: 'none', grantable: true })
    expect(抛出的错误(() => assertCan(业务, 'quote.send')).code).toBe('forbidden')
    // 创建报价不受影响
    expect(can(业务, 'quote.create', 'write')).toBe(true)
  })

  it('业务被单独授权后可以批准并发送报价', () => {
    const 业务: Member = { role: 'SALES', grants: ['quote.send'] }
    expect(can(业务, 'quote.send', 'write')).toBe(true)
    expect(accessOf(业务, 'quote.send').level).toBe('write')
  })

  it('授权是按权限点给的：拿着别的授权不算数', () => {
    expect(can({ role: 'EDITOR', grants: ['quote.send'] }, 'site.publish')).toBe(false)
    expect(can({ role: 'SALES', grants: ['site.publish'] }, 'quote.send')).toBe(false)
    expect(can({ role: 'EDITOR', grants: [] }, 'site.publish')).toBe(false)
    expect(can({ role: 'EDITOR', grants: ['site.publish '] }, 'site.publish')).toBe(false)
  })

  it('授权只对矩阵里写了“可授权”的那一格有效：编辑拿到报价授权、业务拿到发布授权都没用', () => {
    expect(can({ role: 'EDITOR', grants: ['quote.send'] }, 'quote.send', 'read')).toBe(false)
    expect(can({ role: 'SALES', grants: ['site.publish'] }, 'site.publish', 'read')).toBe(false)
    expect(can({ role: 'VIEWER', grants: ['site.publish', 'quote.send'] }, 'site.publish')).toBe(false)
    expect(can({ role: 'VIEWER', grants: ['site.publish', 'quote.send'] }, 'quote.send')).toBe(false)
    expect(can({ role: 'FINANCE', grants: ['quote.send'] }, 'quote.send')).toBe(false)
  })

  it('空白格不能靠授权越过：管理员拿不到退款、企业验证、删除租户', () => {
    const 管理员: Member = { role: 'ADMIN', grants: ['refund.create', 'kyb.manage', 'tenant.delete_export', 'psp.manage'] }
    for (const 权限 of ['refund.create', 'kyb.manage', 'tenant.delete_export', 'psp.manage'] as const) {
      expect(can(管理员, 权限, 'write'), 权限).toBe(false)
      expect(can(管理员, 权限, 'read'), 权限).toBe(false)
    }
  })

  it('只读格不能靠授权变成可操作：只读角色改不了事实，管理员动不了钱包', () => {
    expect(can({ role: 'VIEWER', grants: ['fact.manage'] }, 'fact.manage', 'write')).toBe(false)
    expect(can({ role: 'ADMIN', grants: ['wallet.manage'] }, 'wallet.manage', 'write')).toBe(false)
    expect(can({ role: 'ADMIN', grants: ['wallet.manage'] }, 'wallet.manage', 'read')).toBe(true)
  })

  it('全矩阵只有两格可授权：编辑的发布与回滚、业务的批准并发送报价', () => {
    expect(grantablePermissions('EDITOR')).toEqual(['site.publish'])
    expect(grantablePermissions('SALES')).toEqual(['quote.send'])
    for (const 角色 of ['OWNER', 'ADMIN', 'FINANCE', 'VIEWER'] as const) expect(grantablePermissions(角色), 角色).toEqual([])
  })
})

describe('permissionsOf：界面一次取走的结果与矩阵一致', () => {
  角色列.forEach(([角色名, 角色], 列) => {
    it(`${角色名}`, () => {
      const 全部 = permissionsOf({ role: 角色 })
      for (const 行 of 矩阵) {
        const [行名, 权限] = 行
        const { 记号, 限定 } = 格子(行, 列)
        expect(全部[权限].level, 行名).toBe(级别[记号])
        expect(全部[权限].grantable, 行名).toBe(记号 === '可授权')
        expect([...全部[权限].conditions], 行名).toEqual(限定)
      }
    })
  })

  it('带着授权取：编辑的发布与回滚变成可操作，别的不变', () => {
    const 无 = permissionsOf({ role: 'EDITOR' })
    const 有 = permissionsOf({ role: 'EDITOR', grants: ['site.publish'] })
    expect(无['site.publish'].level).toBe('none')
    expect(有['site.publish'].level).toBe('write')
    for (const [, 权限] of 矩阵) if (权限 !== 'site.publish') expect(有[权限].level, 权限).toBe(无[权限].level)
  })
})

describe('E3-09 核销银行转账：需财务角色', () => {
  it('财务可以核销', () => {
    expect(can({ role: 'FINANCE' }, 'payment.reconcile', 'write')).toBe(true)
  })

  it('所有者可以核销（与退款、改收款账户同一口径：所有者加财务）', () => {
    expect(can({ role: 'OWNER' }, 'payment.reconcile', 'write')).toBe(true)
  })

  it('管理员、编辑、业务、只读都不能核销，也拿不到授权', () => {
    for (const 角色 of ['ADMIN', 'EDITOR', 'SALES', 'VIEWER'] as const) {
      expect(can({ role: 角色 }, 'payment.reconcile', 'write'), 角色).toBe(false)
      expect(can({ role: 角色, grants: ['payment.reconcile'] }, 'payment.reconcile', 'write'), 角色).toBe(false)
      expect(抛出的错误(() => assertCan({ role: 角色 }, 'payment.reconcile')).code).toBe('forbidden')
    }
  })
})

describe('谁能改谁的角色（§5.2 成员与角色；A2-04 所有权转让走单独流程）', () => {
  const 非所有者角色 = ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const

  it('编辑、业务、财务、只读不能改任何人的角色，也不能加新成员', () => {
    for (const 操作人 of ['EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const) {
      for (const 现在 of [null, ...非所有者角色]) {
        for (const 改成 of 非所有者角色) expect(canAssignRole({ role: 操作人 }, 现在, 改成), `${操作人}: ${String(现在)} → ${改成}`).toBe(false)
      }
    }
  })

  it('所有者和管理员可以在五个非所有者角色之间任意调整，也可以给新成员定角色', () => {
    for (const 操作人 of ['OWNER', 'ADMIN'] as const) {
      for (const 现在 of [null, ...非所有者角色]) {
        for (const 改成 of 非所有者角色) expect(canAssignRole({ role: 操作人 }, 现在, 改成), `${操作人}: ${String(现在)} → ${改成}`).toBe(true)
      }
    }
  })

  it('谁都不能经普通的改角色把人提成所有者：转让所有权要双方确认加 24 小时冷静期', () => {
    for (const [, 操作人] of 角色列) {
      for (const 现在 of [null, ...非所有者角色]) expect(canAssignRole({ role: 操作人 }, 现在, 'OWNER'), `${操作人}: ${String(现在)} → OWNER`).toBe(false)
    }
  })

  it('谁都不能经普通的改角色动所有者：管理员不行，所有者自己降级也不行', () => {
    for (const [, 操作人] of 角色列) {
      for (const 改成 of ROLES) expect(canAssignRole({ role: 操作人 }, 'OWNER', 改成), `${操作人}: OWNER → ${改成}`).toBe(false)
    }
  })

  it('单独授权不能让人获得改角色的能力（成员与角色一行没有“可授权”）', () => {
    expect(canAssignRole({ role: 'EDITOR', grants: ['member.manage'] }, 'VIEWER', 'EDITOR')).toBe(false)
    expect(canAssignRole({ role: 'FINANCE', grants: ['member.manage'] }, null, 'ADMIN')).toBe(false)
  })
})

// ---------------------------------------------------------------- 信任等级（A4-01 至 A4-04）

//    能力                       代码里的键                  T0     T1     T2     出处
// R-062（FRZ-04 统稿，所有者已确认默认值）补两项：连接支付机构（含新增收款账户与付款链接、沙箱收款，E2-01）要 T1；
// 银行转账与付款链接这两种线下收款要 T1（A4-02 规定 T0 不能收款，它们又不属在线收款）；经支付机构的正式收款维持 T2（A4-04）。
const 信任门槛: readonly (readonly [string, TrustCapability, boolean, boolean, boolean, string])[] = [
  ['发布到平台子域名', 'site.publish_subdomain', true, true, true, 'A4-02'],
  ['解除 noindex，可被收录', 'site.indexable', false, true, true, 'A4-02、A4-03'],
  ['绑自有域名', 'domain.bind_custom', false, true, true, 'A4-02、A4-03'],
  ['开社媒自动发布', 'social.autopublish', false, true, true, 'A4-02、A4-03'],
  ['展示证书徽章', 'site.certificate_badge', false, true, true, 'A4-03'],
  ['经支付机构的正式收款（在线收款）', 'payment.collect_online', false, false, true, 'A4-02、A4-04、R-062'],
  ['连接支付机构、新增收款账户与付款链接、沙箱收款', 'psp.connect', false, true, true, 'E2-01、R-062'],
  ['线下收款（银行转账、付款链接）', 'payment.collect_offline', false, true, true, 'A4-02、R-062'],
]

describe('信任等级各能力的门槛（A4-01 至 A4-04）', () => {
  it('三个等级，由低到高：T0 邮箱已验证、T1 企业已验证、T2 支付机构审核通过', () => {
    expect([...TRUST_LEVELS]).toEqual(['T0', 'T1', 'T2'])
  })

  it('代码里登记的高风险能力都在规格的表里，没有漏测的', () => {
    expect(Object.keys(TRUST_REQUIREMENTS).sort()).toEqual(信任门槛.map(([, k]) => k).sort())
  })

  for (const [能力, 键, t0, t1, t2, 出处] of 信任门槛) {
    const 期望: readonly (readonly [TrustLevel, boolean])[] = [
      ['T0', t0],
      ['T1', t1],
      ['T2', t2],
    ]
    for (const [等级, 允许] of 期望) {
      it(`${等级} ${允许 ? '可以' : '不能'}${能力}（${出处}）`, () => {
        expect(trustAllows(等级, 键)).toBe(允许)
        if (允许) {
          expect(() => assertTrust(等级, 键)).not.toThrow()
        } else {
          const e = 抛出的错误(() => assertTrust(等级, 键))
          expect(e.code).toBe('trust_level_required')
          expect(e.status).toBe(403)
        }
      })
    }
  }

  it('A4 验收：未到 T1 的租户绑定域名、开启自动发布一律被拒', () => {
    expect(抛出的错误(() => assertTrust('T0', 'domain.bind_custom')).code).toBe('trust_level_required')
    expect(抛出的错误(() => assertTrust('T0', 'social.autopublish')).code).toBe('trust_level_required')
  })

  it('逐级解锁：低等级能做的，高等级都能做', () => {
    for (const [, 键] of 信任门槛) {
      if (trustAllows('T0', 键)) expect(trustAllows('T1', 键), 键).toBe(true)
      if (trustAllows('T1', 键)) expect(trustAllows('T2', 键), 键).toBe(true)
    }
  })

  it('不认识的等级一律不放行', () => {
    const 冒牌 = 'T9' as string as TrustLevel
    for (const [, 键] of 信任门槛) expect(trustAllows(冒牌, 键), 键).toBe(false)
  })

  it('不认识的能力一律不放行：没登记门槛的高风险能力不能默认对 T0 开放', () => {
    const 冒牌能力 = 'payment.collect_onlin' as string as TrustCapability // 少打一个字母
    let 结果: boolean
    try {
      结果 = trustAllows('T0', 冒牌能力)
    } catch {
      结果 = false
    }
    expect(结果).toBe(false)
  })

  it('不认识的能力对最高等级 T2 也不放行，对象原型上的名字（constructor、toString、__proto__）也不算能力', () => {
    for (const 名字 of ['payment.collect_onlin', 'tenant.do_anything', 'constructor', 'toString', '__proto__', 'hasOwnProperty', '']) {
      for (const 等级 of ['T0', 'T1', 'T2'] as const) {
        let 结果: boolean
        try {
          结果 = trustAllows(等级, 名字 as string as TrustCapability)
        } catch {
          结果 = false
        }
        expect(结果, `${等级} ${JSON.stringify(名字)}`).toBe(false)
        expect(() => assertTrust(等级, 名字 as string as TrustCapability), `${等级} ${JSON.stringify(名字)}`).toThrow()
      }
    }
  })
})

// ---------------------------------------------------------------- 自主度（H6-01、H6-02）

//    规格里的动作                         代码里的键                 默认   最高可调到  “可否调整”一栏的原文
const 自主度表: readonly (readonly [string, AutonomousAction, AutonomyLevel, AutonomyLevel, string])[] = [
  ['确认事实', 'fact.confirm', 'L0', 'L0', '不可'],
  ['发布网站', 'site.publish', 'L1', 'L1', '事实同步、证书到期撤下之外不可调'],
  ['发布网站：事实同步、证书到期撤下', 'site.publish_fact_sync', 'L1', 'L2', '可授权为 L2'],
  ['社媒发帖', 'social.post', 'L2', 'L2', '可改为 L1'],
  ['社媒发帖：TikTok', 'social.post_tiktok', 'L1', 'L1', '固定 L1'],
  ['给买家的自动回执', 'inquiry.auto_receipt', 'L2', 'L2', '可关闭'],
  ['回复询盘', 'inquiry.reply', 'L1', 'L1', '不可'],
  ['发送报价、形式发票', 'quote.send', 'L1', 'L1', '不可'],
  ['退款', 'refund.create', 'L0', 'L0', '不可'],
  ['改收款账户', 'psp.change_payout', 'L0', 'L0', '不可'],
  ['改域名', 'domain.change', 'L0', 'L0', '不可'],
  ['发布站内文章', 'article.publish', 'L1', 'L2', '满足条件后可升 L2'],
  ['回复社媒评论', 'social.reply_comment', 'L1', 'L2', '常见问题类可授权为 L2'],
  ['删除数据', 'data.delete', 'L0', 'L0', '不可'],
  ['导出数据', 'data.export', 'L0', 'L0', '不可'],
]

const 等级序: Record<AutonomyLevel, number> = { L0: 0, L1: 1, L2: 2 }

describe('自主度：各动作的默认值与上限（H6-02 的表逐行）', () => {
  it('提供 L0、L1、L2 三级；L3 完全自主，本方案不提供（H6-01）', () => {
    expect([...AUTONOMY_LEVELS]).toEqual(['L0', 'L1', 'L2'])
  })

  it('代码里登记的动作都在 H6-02 的表里，没有漏测的', () => {
    expect(Object.keys(ACTION_AUTONOMY).sort()).toEqual(自主度表.map(([, k]) => k).sort())
  })

  for (const [动作, 键, 默认, 上限, 原文] of 自主度表) {
    describe(`${动作}（${键}）：默认 ${默认}，${原文}`, () => {
      it(`默认等级是 ${默认}`, () => {
        expect(ACTION_AUTONOMY[键].default).toBe(默认)
        expect(autonomyAllowed(键, 默认)).toBe(true)
      })

      for (const 等级 of ['L0', 'L1', 'L2'] as const) {
        if (等级序[等级] > 等级序[上限]) {
          it(`不允许调到 ${等级}`, () => {
            expect(autonomyAllowed(键, 等级)).toBe(false)
          })
        } else if (等级序[等级] > 等级序[默认]) {
          it(`可以升到 ${等级}`, () => {
            expect(autonomyAllowed(键, 等级)).toBe(true)
          })
        }
      }
    })
  }

  it('社媒发帖可以从 L2 改为 L1（每条都由人确认）', () => {
    expect(autonomyAllowed('social.post', 'L1')).toBe(true)
  })

  it('只能人做的动作（L0）一个都升不上去：确认事实、退款、改收款账户、改域名、删除数据、导出数据', () => {
    for (const 键 of ['fact.confirm', 'refund.create', 'psp.change_payout', 'domain.change', 'data.delete', 'data.export'] as const) {
      expect(autonomyAllowed(键, 'L1'), 键).toBe(false)
      expect(autonomyAllowed(键, 'L2'), 键).toBe(false)
    }
  })

  it('价格永远由人批准：发送报价、回复询盘升不到 L2（E1-04 不提供自动化选项）', () => {
    expect(autonomyAllowed('quote.send', 'L2')).toBe(false)
    expect(autonomyAllowed('inquiry.reply', 'L2')).toBe(false)
  })

  it('TikTok 固定 L1：即使别的平台是 L2，它也升不上去', () => {
    expect(autonomyAllowed('social.post', 'L2')).toBe(true)
    expect(autonomyAllowed('social.post_tiktok', 'L2')).toBe(false)
  })

  it('L3 对任何动作都不允许（H6-01：本方案不提供）', () => {
    const l3 = 'L3' as string as AutonomyLevel
    const 被放行的 = 自主度表.map(([, 键]) => 键).filter((键) => autonomyAllowed(键, l3))
    expect(被放行的).toEqual([])
  })

  it('不认识的等级写法（小写、数字、空串）对任何动作都不允许', () => {
    for (const 写法 of ['l2', 'L 2', '2', 'L4', 'L-1', '']) {
      const 被放行的 = 自主度表.map(([, 键]) => 键).filter((键) => autonomyAllowed(键, 写法 as string as AutonomyLevel))
      expect(被放行的, JSON.stringify(写法)).toEqual([])
    }
  })

  it('H6-02 的表里没有的动作不能交给 AI 起草或自动执行：不认识的动作一律不允许调到 L1、L2', () => {
    for (const 名字 of ['payment.send_money', 'tenant.delete', 'fact.confirm ', 'constructor', 'toString', '__proto__', '']) {
      for (const 等级 of ['L1', 'L2'] as const) {
        let 结果: boolean
        try {
          结果 = autonomyAllowed(名字 as string as AutonomousAction, 等级)
        } catch {
          结果 = false
        }
        expect(结果, `${JSON.stringify(名字)} ${等级}`).toBe(false)
      }
    }
  })
})
