// C3-PUCK-D 安全审查后的回归验收：服务端角色权限、模型来源文字清理、网关入口。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据用库所有者连接切到 app_platform；被测函数只拿 t.db。
//
// 假设（规格没写死的地方）：
// - 期望值从 packages/core 的 PERMISSION_MATRIX 推导（经 can()），不硬编码角色名单；另加一条“矩阵里 page.edit 的写角色恰是 OWNER/ADMIN/EDITOR”作为基线锚点。
// - 停用成员按 membership.status = 'SUSPENDED'（0110 迁移）造。
// - “截到 300 个字符”按 JS 字符串 length 计（只用 BMP 字符测边界）；清理顺序：去控制字符 → 去首尾空白 → 截断。
// - assertMemberCan 拒绝时抛 AppError，code 为 'forbidden'；通过时 resolve 为 undefined。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError, can, type ModelGateway, type ModelRequest, type ModelResponse, PERMISSION_MATRIX, ROLES, type Role } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createGatewayProposer, MAX_AI_SUMMARY, sanitizeModelText } from '../src/editor/ai-gateway-proposer.ts'
import { getModelGateway } from '../src/server/model-gateway.ts'
import { assertMemberCan, memberCan } from '../src/server/permissions.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 造数据

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}

interface Org {
  tenantId: string
  users: Record<Role, string>
}

/** 一个租户、每个角色一个在任成员 */
async function seedOrg(): Promise<Org> {
  const tenantId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  const users = {} as Record<Role, string>
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Test Co', '测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `puckdr-${tag}`],
    )
    for (const role of ROLES) {
      const uid = randomUUID()
      users[role] = uid
      await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [uid, `${role.toLowerCase()}-${tag}@example.com`, role])
      await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, uid, role])
    }
  })
  return { tenantId, users }
}

async function addUser(): Promise<string> {
  const uid = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [uid, `x-${tag}@example.com`]))
  return uid
}

async function expectForbidden(p: Promise<unknown>): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe('forbidden')
}

let A: Org
let B: Org

beforeAll(async () => {
  A = await seedOrg()
  B = await seedOrg()
}, 120_000)

// ---------------------------------------------------------------- 1. memberCan / assertMemberCan

describe('memberCan：page.edit 按库里角色与权限矩阵', () => {
  it('基线：矩阵里 page.edit 可写的角色是 OWNER、ADMIN、EDITOR，SALES、FINANCE、VIEWER 不可写', () => {
    const writers = ROLES.filter((r) => can({ role: r }, 'page.edit', 'write'))
    expect([...writers].sort()).toEqual(['ADMIN', 'EDITOR', 'OWNER'])
    expect(PERMISSION_MATRIX['page.edit']).toBeDefined()
  })

  for (const role of ROLES) {
    it(`${role}：write 与 read 结果与矩阵一致`, async () => {
      const session = { tenantId: A.tenantId, userId: A.users[role] }
      expect(await memberCan(t.db, session, 'page.edit', 'write')).toBe(can({ role }, 'page.edit', 'write'))
      expect(await memberCan(t.db, session, 'page.edit')).toBe(can({ role }, 'page.edit', 'write'))
      expect(await memberCan(t.db, session, 'page.edit', 'read')).toBe(can({ role }, 'page.edit', 'read'))
    })

    it(`${role}：assertMemberCan(write) 不可写时抛 forbidden，可写时通过`, async () => {
      const session = { tenantId: A.tenantId, userId: A.users[role] }
      if (can({ role }, 'page.edit', 'write')) {
        await expect(assertMemberCan(t.db, session, 'page.edit')).resolves.toBeUndefined()
        await expect(assertMemberCan(t.db, session, 'page.edit', 'write')).resolves.toBeUndefined()
      } else {
        await expectForbidden(assertMemberCan(t.db, session, 'page.edit'))
        await expectForbidden(assertMemberCan(t.db, session, 'page.edit', 'write'))
      }
    })

    it(`${role}：assertMemberCan(read) 与矩阵一致`, async () => {
      const session = { tenantId: A.tenantId, userId: A.users[role] }
      if (can({ role }, 'page.edit', 'read')) await expect(assertMemberCan(t.db, session, 'page.edit', 'read')).resolves.toBeUndefined()
      else await expectForbidden(assertMemberCan(t.db, session, 'page.edit', 'read'))
    })
  }

  it('明确的反例：SALES、FINANCE、VIEWER 写 page.edit 被拒；VIEWER 可读、SALES 不可读（按矩阵）', async () => {
    for (const role of ['SALES', 'FINANCE', 'VIEWER'] as const) {
      expect(await memberCan(t.db, { tenantId: A.tenantId, userId: A.users[role] }, 'page.edit', 'write')).toBe(false)
    }
    expect(await memberCan(t.db, { tenantId: A.tenantId, userId: A.users.VIEWER }, 'page.edit', 'read')).toBe(PERMISSION_MATRIX['page.edit'].marks.VIEWER !== '-')
    expect(await memberCan(t.db, { tenantId: A.tenantId, userId: A.users.SALES }, 'page.edit', 'read')).toBe(PERMISSION_MATRIX['page.edit'].marks.SALES !== '-')
  })

  it('跨租户：B 的所有者拿 A 的租户号，读写都被拒', async () => {
    const session = { tenantId: A.tenantId, userId: B.users.OWNER }
    expect(await memberCan(t.db, session, 'page.edit', 'write')).toBe(false)
    expect(await memberCan(t.db, session, 'page.edit', 'read')).toBe(false)
    await expectForbidden(assertMemberCan(t.db, session, 'page.edit'))
    await expectForbidden(assertMemberCan(t.db, session, 'page.edit', 'read'))
  })

  it('跨租户：A 的 EDITOR 拿 B 的租户号被拒；回到自己租户仍可写', async () => {
    expect(await memberCan(t.db, { tenantId: B.tenantId, userId: A.users.EDITOR }, 'page.edit')).toBe(false)
    await expectForbidden(assertMemberCan(t.db, { tenantId: B.tenantId, userId: A.users.EDITOR }, 'page.edit'))
    expect(await memberCan(t.db, { tenantId: A.tenantId, userId: A.users.EDITOR }, 'page.edit')).toBe(true)
  })

  it('不是任何租户成员的用户被拒', async () => {
    const uid = await addUser()
    const session = { tenantId: A.tenantId, userId: uid }
    expect(await memberCan(t.db, session, 'page.edit', 'write')).toBe(false)
    expect(await memberCan(t.db, session, 'page.edit', 'read')).toBe(false)
    await expectForbidden(assertMemberCan(t.db, session, 'page.edit'))
  })

  it('不存在的用户号、不存在的租户号被拒', async () => {
    expect(await memberCan(t.db, { tenantId: A.tenantId, userId: randomUUID() }, 'page.edit')).toBe(false)
    expect(await memberCan(t.db, { tenantId: randomUUID(), userId: A.users.OWNER }, 'page.edit')).toBe(false)
    await expectForbidden(assertMemberCan(t.db, { tenantId: randomUUID(), userId: A.users.OWNER }, 'page.edit'))
  })

  it('停用（SUSPENDED）的 EDITOR、ADMIN 被拒；恢复 ACTIVE 后又可写', async () => {
    const org = await seedOrg()
    for (const role of ['EDITOR', 'ADMIN'] as const) {
      const session = { tenantId: org.tenantId, userId: org.users[role] }
      expect(await memberCan(t.db, session, 'page.edit')).toBe(true)
      await asPlat((q) =>
        q(`UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = $1 AND user_id = $2`, [org.tenantId, org.users[role]]),
      )
      expect(await memberCan(t.db, session, 'page.edit', 'write')).toBe(false)
      expect(await memberCan(t.db, session, 'page.edit', 'read')).toBe(false)
      await expectForbidden(assertMemberCan(t.db, session, 'page.edit'))
      await asPlat((q) =>
        q(`UPDATE membership SET status = 'ACTIVE', suspended_at = NULL WHERE tenant_id = $1 AND user_id = $2`, [org.tenantId, org.users[role]]),
      )
      expect(await memberCan(t.db, session, 'page.edit')).toBe(true)
    }
  })

  it('改角色立即生效：EDITOR 降为 VIEWER 后写被拒、读按矩阵', async () => {
    const org = await seedOrg()
    const session = { tenantId: org.tenantId, userId: org.users.EDITOR }
    expect(await memberCan(t.db, session, 'page.edit')).toBe(true)
    await asPlat((q) => q(`UPDATE membership SET role = 'VIEWER' WHERE tenant_id = $1 AND user_id = $2`, [org.tenantId, org.users.EDITOR]))
    expect(await memberCan(t.db, session, 'page.edit', 'write')).toBe(can({ role: 'VIEWER' }, 'page.edit', 'write'))
    expect(await memberCan(t.db, session, 'page.edit', 'read')).toBe(can({ role: 'VIEWER' }, 'page.edit', 'read'))
    await expectForbidden(assertMemberCan(t.db, session, 'page.edit'))
  })

  it('同一会话重复调用结果稳定，且不改动 membership', async () => {
    const before = await asPlat((q) => q(`SELECT id, role, status, updated_at FROM membership WHERE tenant_id = $1 ORDER BY id`, [A.tenantId]))
    for (let i = 0; i < 3; i++) {
      expect(await memberCan(t.db, { tenantId: A.tenantId, userId: A.users.SALES }, 'page.edit')).toBe(false)
      expect(await memberCan(t.db, { tenantId: A.tenantId, userId: A.users.OWNER }, 'page.edit')).toBe(true)
    }
    const after = await asPlat((q) => q(`SELECT id, role, status, updated_at FROM membership WHERE tenant_id = $1 ORDER BY id`, [A.tenantId]))
    expect(after).toEqual(before)
  })
})

// ---------------------------------------------------------------- 2. sanitizeModelText

const STRIPPED: number[] = [
  ...Array.from({ length: 0x20 }, (_, i) => i),
  ...Array.from({ length: 0xa0 - 0x7f }, (_, i) => 0x7f + i),
  0x061c,
  ...Array.from({ length: 0x2010 - 0x200b }, (_, i) => 0x200b + i),
  ...Array.from({ length: 0x202f - 0x2028 }, (_, i) => 0x2028 + i),
  ...Array.from({ length: 0x206a - 0x2060 }, (_, i) => 0x2060 + i),
  0xfeff,
]
const hex = (c: number) => `U+${c.toString(16).toUpperCase().padStart(4, '0')}`

describe('sanitizeModelText', () => {
  for (const c of STRIPPED) {
    it(`去掉 ${hex(c)}`, () => {
      const ch = String.fromCharCode(c)
      expect(sanitizeModelText(`ab${ch}cd${ch}${ch}ef`)).toBe('abcdefef'.slice(0, 0) + 'abcdef')
    })
  }

  it('边界外的相邻字符保留：U+0020、U+007E、U+00A0（NBSP）、U+061B、U+200A、U+2010、U+2027、U+202F、U+205F、U+206A', () => {
    for (const c of [0x7e, 0xa0, 0x061b, 0x200a, 0x2010, 0x2027, 0x202f, 0x205f, 0x206a]) {
      const ch = String.fromCharCode(c)
      expect(sanitizeModelText(`a${ch}b`)).toBe(`a${ch}b`)
    }
    expect(sanitizeModelText('a b')).toBe('a b')
  })

  it('普通中英文、空格、emoji、NBSP 原样保留', () => {
    const s = 'Changed headline 把标题改成“工厂直供” 🚀✅ 价格 USD'
    expect(sanitizeModelText(s)).toBe(s)
  })

  it('双向控制符不能颠倒显示顺序：RLO/LRI/PDI 被去掉', () => {
    expect(sanitizeModelText('safe‮txt.exe')).toBe('safetxt.exe')
    expect(sanitizeModelText('⁦x⁩y⁧z')).toBe('xyz')
  })

  it('去首尾空白（包括去掉控制字符后露出的空白）', () => {
    expect(sanitizeModelText('   hello  ')).toBe('hello')
    expect(sanitizeModelText('\n\t  hi there \r\n')).toBe('hi there')
    expect(sanitizeModelText('​  hi  ﻿')).toBe('hi')
  })

  it('换行、制表符在中间也被去掉（属于 C0）', () => {
    expect(sanitizeModelText('a\nb\tc\r')).toBe('abc')
  })

  it('截到 300 个字符', () => {
    expect(MAX_AI_SUMMARY).toBe(300)
    expect(sanitizeModelText('x'.repeat(400))).toBe('x'.repeat(300))
    expect(sanitizeModelText('中'.repeat(301))).toBe('中'.repeat(300))
    expect(sanitizeModelText('y'.repeat(300))).toBe('y'.repeat(300))
  })

  it('先去控制字符再截断：控制字符不占 300 的名额', () => {
    const s = '‮'.repeat(100) + 'z'.repeat(300)
    expect(sanitizeModelText(s)).toBe('z'.repeat(300))
  })

  it('结果长度永远不超过 300，且不含任何被清理字符', () => {
    const junk = STRIPPED.map((c) => String.fromCharCode(c)).join('')
    const out = sanitizeModelText(`${junk}${'ab'.repeat(200)}${junk}`)
    expect(out.length).toBeLessThanOrEqual(300)
    for (const c of STRIPPED) expect(out.includes(String.fromCharCode(c))).toBe(false)
    expect(out).toBe('ab'.repeat(150))
  })

  it('幂等：清理两次与一次相同', () => {
    const s = '  ‮Abc 中文 🚀 ​ ' + 'q'.repeat(400)
    const once = sanitizeModelText(s)
    expect(sanitizeModelText(once)).toBe(once)
  })

  it('全是控制字符或空白时结果为空字符串', () => {
    expect(sanitizeModelText('\u0000‮ ​\n')).toBe('')
  })
})

// ---------------------------------------------------------------- 2b. 网关提议器的 summary 按同一套清理

function fakeGateway(output: unknown): ModelGateway {
  return {
    async invoke<T = unknown>(_req: ModelRequest): Promise<ModelResponse<T>> {
      return {
        output: output as T,
        endpointKey: 'fake-endpoint',
        usedFallback: false,
        usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 },
        costMicrosUsd: 0,
        promptVersion: 'site.patch@test',
        callId: 'call-1',
      }
    },
  }
}

const page = { root: { props: { title: 'Home' } }, content: [] } as unknown as PageData
const ops = [{ op: 'replace', path: '/root/props/title', value: 'New' }]

describe('网关提议器 summary 清理', () => {
  it('summary 含 U+202E 时结果里没有它', async () => {
    const p = createGatewayProposer(fakeGateway({ ops, summary: 'Changed ‮headline' }))
    const r = await p.propose({ page, instruction: 'x', locale: 'en' } as never)
    expect(r.summary).toBe('Changed headline')
    expect(r.summary.includes('‮')).toBe(false)
  })

  it('summary 与 sanitizeModelText 结果一致（各类不可见字符、首尾空白、超长）', async () => {
    const raw = `  ⁦​改了标题\u0007 🚀 ok﻿ ${'w'.repeat(400)}  `
    const p = createGatewayProposer(fakeGateway({ ops, summary: raw }))
    const r = await p.propose({ page, instruction: 'x', locale: 'zh-CN' } as never)
    expect(r.summary).toBe(sanitizeModelText(raw))
    expect(r.summary.length).toBeLessThanOrEqual(300)
    expect(r.summary.startsWith('改了标题 🚀 ok')).toBe(true)
  })
})

// ---------------------------------------------------------------- 3. getModelGateway

describe('getModelGateway', () => {
  it('凭据未配时对任何会话返回 null', () => {
    expect(getModelGateway({ tenantId: randomUUID(), userId: randomUUID() })).toBeNull()
  })
})
