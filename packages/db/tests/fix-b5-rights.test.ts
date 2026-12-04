// FIX-B5-RIGHTS 验收：素材权利确认的数据库兜底（ADM-ASSET 安全预审 C3、P1）。
//
// 期望值来自任务目标（不取自实现）：
//   1. 素材已确认有权使用（rights_confirmed_by / rights_confirmed_at 有值）后，UPDATE 让 rights_issues 出现原来没有的项
//      → 两个确认字段自动变为 NULL。app_user 成员与 app_platform 两种身份都验证。
//   2. 问题只减不变（子集、相同集合、清空）时确认保持不变；只改别的列也不动确认。
//   3. 尚未确认的素材增加问题：不报错，仍未确认。
//   4. 复位后商户本人可以重新确认（rights_confirmed_by = 本人）；同一批问题重放写入不会再次复位（只生效一次）。
//      原有规则不回退：成员不能以别人的名义确认（42501）。
//   5. 原有规则不回退：产品主图、证书角色只能用实拍（UPLOADED），AI / 图库素材报 23514；主图必须是图片、视频角色必须是视频；
//      证书展示图只能用实拍；被主图或证书展示图使用的素材不能改成非实拍（23514）；证书授权书清空时 claim_scope 回退 MADE_BY_HOLDER。
//   6. 守卫读素材加行锁（FOR SHARE）。PGlite 单连接测不了并发，这里做的是【结构性断言】：
//      检查 pg_proc.prosrc 中 trg_product_asset_guard 与 trg_certificate_guard 读 asset 的语句带 FOR SHARE。
//   7. 跨租户：挂别家的素材被外键或策略拒绝；改不到别家素材的权利字段。
//
// 做法（夹具复制自 fix-b4-price-rls.test.ts）：库所有者（t.admin）以 app_platform 造数；每条探测在最后回滚的事务里，
// 以 SET LOCAL ROLE app_user 加 set_config(app.tenant_id / app.user_id / app.initiator=MEMBER) 模拟成员会话直接写库。
// 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'fb500000-0000-4000-8000-00000000000a'
const B = 'fb500000-0000-4000-8000-00000000000b'
const U = {
  owner: 'fb500000-1111-4000-8000-000000000001',
  editor: 'fb500000-1111-4000-8000-000000000003',
  ownerB: 'fb500000-1111-4000-8000-0000000000b1',
}
type Who = keyof typeof U

const PA = 'fb500000-5000-4000-8000-00000000000a'
const PA2 = 'fb500000-5000-4000-8000-00000000002a'
const PB = 'fb500000-5000-4000-8000-00000000000b'
const AS = {
  realImg: 'fb500000-2000-4000-8000-000000000001',
  realImg2: 'fb500000-2000-4000-8000-000000000002',
  realVid: 'fb500000-2000-4000-8000-000000000003',
  realDoc: 'fb500000-2000-4000-8000-000000000004',
  aiGen: 'fb500000-2000-4000-8000-000000000005',
  aiEdit: 'fb500000-2000-4000-8000-000000000006',
  stock: 'fb500000-2000-4000-8000-000000000007',
  bImg: 'fb500000-2000-4000-8000-0000000000b1',
}
const SF_A = 'fb500000-3000-4000-8000-000000000001'
const CERT_A = 'fb500000-4000-4000-8000-000000000001'
const CERT_B = 'fb500000-4000-4000-8000-0000000000b1'

let t: TestDb

class Rollback extends Error {}
async function rolledBack<R>(fn: (tx: Queryable) => Promise<R>): Promise<R> {
  let out: R | undefined
  try {
    await t.admin.transaction(async (tx) => {
      out = await fn(tx)
      throw new Rollback()
    })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
  return out as R
}

let sp = 0
type Outcome = { ok: true; rowCount: number; rows: Record<string, unknown>[] } | { ok: false; code: string; message: string }
async function attempt(tx: Queryable, sql: string, params: unknown[] = []): Promise<Outcome> {
  const name = `b5r_${++sp}`
  await tx.query(`SAVEPOINT ${name}`)
  try {
    const r = await tx.query<Record<string, unknown>>(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${name}`)
    return { ok: true, rowCount: r.rowCount, rows: r.rows }
  } catch (e) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`)
    return { ok: false, code: (e as { code?: string }).code ?? '?', message: (e as Error).message }
  }
}

async function asMember(tx: Queryable, who: Who, tenant: string = A): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_user')
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', 'MEMBER', true),
            set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
    [tenant, U[who]],
  )
}
async function asPlatform(tx: Queryable): Promise<void> {
  await tx.query('RESET ROLE')
  await tx.query('SET LOCAL ROLE app_platform')
}

type Rights = { issues: string[]; by: string | null; at_set: boolean }
/** 库里的真实情况（app_platform 看得到全部） */
async function rights(tx: Queryable, asset: string): Promise<Rights> {
  await asPlatform(tx)
  const r = await tx.query<{ issues: string[]; by: string | null; at_set: boolean }>(
    `SELECT rights_issues AS issues, rights_confirmed_by::text AS by, rights_confirmed_at IS NOT NULL AS at_set FROM asset WHERE id = $1`,
    [asset],
  )
  await tx.query('RESET ROLE')
  const row = r.rows[0]
  if (!row) throw new Error(`素材不存在：${asset}`)
  return { issues: [...row.issues].sort(), by: row.by, at_set: row.at_set }
}
/** 以平台身份把素材设成：给定问题集合 + 由 confirmer 确认（null 为未确认）。两条语句：先问题、后确认 */
async function prepRights(tx: Queryable, asset: string, issues: string[], confirmer: string | null): Promise<void> {
  await asPlatform(tx)
  await tx.query(`UPDATE asset SET rights_confirmed_by = NULL, rights_confirmed_at = NULL WHERE id = $1`, [asset])
  await tx.query(`UPDATE asset SET rights_issues = $2::text[] WHERE id = $1`, [asset, issues])
  if (confirmer) {
    await tx.query(`UPDATE asset SET rights_confirmed_by = $2, rights_confirmed_at = now() WHERE id = $1`, [asset, confirmer])
  }
  await tx.query('RESET ROLE')
  const now = await rights(tx, asset)
  expect(now, '前置状态').toEqual({ issues: [...issues].sort(), by: confirmer, at_set: confirmer !== null })
}
const setIssues = (tx: Queryable, asset: string, issues: string[]): Promise<Outcome> =>
  attempt(tx, `UPDATE asset SET rights_issues = $2::text[] WHERE id = $1`, [asset, issues])

function expectOk(o: Outcome, what: string): void {
  expect(o.ok ? 'ok' : `${o.code} ${o.message}`, what).toBe('ok')
}
function expectCode(o: Outcome, code: string, what: string, msg?: RegExp): void {
  expect(o.ok ? `执行成功（${o.rowCount} 行）` : o.code, `${what}：应当以 ${code} 被拒`).toBe(code)
  if (!o.ok && msg) expect(o.message, what).toMatch(msg)
}
function expectOneOf(o: Outcome, codes: string[], what: string): void {
  expect(o.ok, `${what}：应当被拒，实际执行成功`).toBe(false)
  if (!o.ok) expect(codes, `${what}：错误码 ${o.code}（${o.message}）`).toContain(o.code)
}

const CONFIRMED = (by: string): Omit<Rights, 'issues'> => ({ by, at_set: true })
const UNCONFIRMED = { by: null, at_set: false }

const attach = (tx: Queryable, asset: string, role: string, product = PA, tenant = A): Promise<Outcome> =>
  attempt(tx, `INSERT INTO product_asset (tenant_id, product_id, asset_id, role) VALUES ($1, $2, $3, $4)`, [tenant, product, asset, role])

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
         ($1, 'fix-b5r-a', 'B5R A Co', '素材甲', 'VN', 'lighting', '1.0'),
         ($2, 'fix-b5r-b', 'B5R B Co', '素材乙', 'MY', 'lighting', '1.0')`,
      [A, B],
    )
    for (const [k, id] of Object.entries(U)) {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [id, `b5r-${k}@example.com`, `b5r ${k}`])
    }
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER'), ($1, $3, 'EDITOR'), ($4, $5, 'OWNER')`, [
      A,
      U.owner,
      U.editor,
      B,
      U.ownerB,
    ])
    await tx.query(
      `INSERT INTO product (id, tenant_id, name_zh, slug) VALUES ($1, $2, '吸顶灯', 'b5r-ceiling'), ($3, $2, '筒灯', 'b5r-down'), ($4, $5, '风扇', 'b5r-fan')`,
      [PA, A, PA2, PB, B],
    )
    const assets: [string, string, string, string, string | null][] = [
      [AS.realImg, A, 'IMAGE', 'UPLOADED', null],
      [AS.realImg2, A, 'IMAGE', 'UPLOADED', null],
      [AS.realVid, A, 'VIDEO', 'UPLOADED', null],
      [AS.realDoc, A, 'DOCUMENT', 'UPLOADED', null],
      [AS.aiGen, A, 'IMAGE', 'AI_GENERATED', 'img-model-x'],
      [AS.aiEdit, A, 'IMAGE', 'AI_EDITED', 'img-model-x'],
      [AS.stock, A, 'IMAGE', 'LICENSED_STOCK', null],
      [AS.bImg, B, 'IMAGE', 'UPLOADED', null],
    ]
    let i = 0
    for (const [id, tenant, kind, origin, model] of assets) {
      i++
      const mime = kind === 'IMAGE' ? 'image/jpeg' : kind === 'VIDEO' ? 'video/mp4' : 'application/pdf'
      await tx.query(
        `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model)
         VALUES ($1, $2, $3, $4, $5, $6, 1000, $7, $8)`,
        [id, tenant, kind, origin, `b5r/${i}`, mime, i.toString(16).padStart(64, '0'), model],
      )
    }
    await tx.query(
      `INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1, $2, 'PDF', 'auth.pdf', 'application/pdf', 10, $3, 'b5r/auth')`,
      [SF_A, A, 'a'.repeat(64)],
    )
    await tx.query(
      `INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name) VALUES ($1, $2, 'CE', 'B5R-CE-1', 'B5R A Co'), ($3, $4, 'CE', 'B5R-CE-B', 'B5R B Co')`,
      [CERT_A, A, CERT_B, B],
    )
    await tx.query('RESET ROLE')
  })
}, 180_000)
afterAll(async () => {
  await t.close()
})

describe.skipIf(!FULL)('FIX-B5-RIGHTS · 已确认后出现新问题：确认自动复位', () => {
  it.each(['owner', 'editor'] as Who[])('app_user 成员（%s）把 {THIRD_PARTY_LOGO} 改成 {THIRD_PARTY_LOGO,FACE}：确认人、确认时间都变为 NULL', async (who) => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO'], U.owner)
      await asMember(tx, who)
      const o = await setIssues(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE'])
      expectOk(o, `${who} 增加权利问题`)
      expect(o.ok && o.rowCount).toBe(1)
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO'], ...UNCONFIRMED })
    })
  })

  it('app_platform 增加问题（{THIRD_PARTY_LOGO} → {THIRD_PARTY_LOGO,FACE}）：同样复位', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO'], U.owner)
      await asPlatform(tx)
      expectOk(await setIssues(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE']), '平台增加权利问题')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO'], ...UNCONFIRMED })
    })
  })

  it('换成另一项问题（{THIRD_PARTY_LOGO} → {FACE}，数量不变但出现了新项）：复位', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO'], U.owner)
      await asMember(tx, 'owner')
      expectOk(await setIssues(tx, AS.realImg, ['FACE']), '换成新问题')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE'], ...UNCONFIRMED })
    })
  })

  it('原来没有问题、已确认（{}）后检测出水印：复位', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, [], U.owner)
      await asPlatform(tx)
      expectOk(await setIssues(tx, AS.realImg, ['THIRD_PARTY_WATERMARK']), '从无到有')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['THIRD_PARTY_WATERMARK'], ...UNCONFIRMED })
    })
  })

  it('同一条 UPDATE 既增加问题又改别的列：仍复位', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['FACE'], U.owner)
      await asMember(tx, 'owner')
      expectOk(
        await attempt(tx, `UPDATE asset SET rights_issues = '{FACE,THIRD_PARTY_WATERMARK}', tags = '{x}' WHERE id = $1`, [AS.realImg]),
        '增加问题并改标签',
      )
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_WATERMARK'], ...UNCONFIRMED })
    })
  })
})

describe.skipIf(!FULL)('FIX-B5-RIGHTS · 问题只减不变：确认保持', () => {
  it('{THIRD_PARTY_LOGO,FACE} → {FACE}（去掉误报）：确认不变', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE'], U.owner)
      await asMember(tx, 'editor')
      expectOk(await setIssues(tx, AS.realImg, ['FACE']), '减少问题')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE'], ...CONFIRMED(U.owner) })
    })
  })

  it('写回相同集合（含顺序不同）：确认不变', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE'], U.owner)
      await asMember(tx, 'owner')
      expectOk(await setIssues(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE']), '同集合')
      expectOk(await setIssues(tx, AS.realImg, ['FACE', 'THIRD_PARTY_LOGO']), '同集合换顺序')
      expectOk(await attempt(tx, `UPDATE asset SET rights_issues = rights_issues WHERE id = $1`, [AS.realImg]), '原值写回')
      await asPlatform(tx)
      expectOk(await setIssues(tx, AS.realImg, ['FACE', 'THIRD_PARTY_LOGO']), '平台写回同集合')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO'], ...CONFIRMED(U.owner) })
    })
  })

  it('清空问题：确认不变', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE'], U.owner)
      await asMember(tx, 'owner')
      expectOk(await setIssues(tx, AS.realImg, []), '清空')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: [], ...CONFIRMED(U.owner) })
    })
  })

  it('只改别的列（替代文本、标签），不碰 rights_issues：确认不变', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['FACE'], U.owner)
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE asset SET tags = '{lobby}', alt_text = '{"en":"Lobby"}'::jsonb WHERE id = $1`, [AS.realImg]), '改标签')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE'], ...CONFIRMED(U.owner) })
    })
  })
})

describe.skipIf(!FULL)('FIX-B5-RIGHTS · 未确认的素材增加问题', () => {
  it.each(['member', 'platform'] as const)('%s 给未确认素材增加问题：不报错，仍未确认', async (as) => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO'], null)
      if (as === 'member') await asMember(tx, 'owner')
      else await asPlatform(tx)
      expectOk(await setIssues(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE', 'THIRD_PARTY_WATERMARK']), '未确认时增加问题')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO', 'THIRD_PARTY_WATERMARK'], ...UNCONFIRMED })
    })
  })
})

describe.skipIf(!FULL)('FIX-B5-RIGHTS · 复位后重新确认；重放只生效一次', () => {
  it('复位后，商户本人（编辑）可以重新确认：确认人为本人', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO'], U.owner)
      await asMember(tx, 'editor')
      expectOk(await setIssues(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE']), '增加问题')
      expect(await rights(tx, AS.realImg), '应先复位').toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO'], ...UNCONFIRMED })
      await asMember(tx, 'editor')
      const o = await attempt(tx, `UPDATE asset SET rights_confirmed_by = $2, rights_confirmed_at = now() WHERE id = $1`, [AS.realImg, U.editor])
      expectOk(o, '本人重新确认')
      expect(o.ok && o.rowCount).toBe(1)
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO'], ...CONFIRMED(U.editor) })
    })
  })

  it('检测结果重放：同一批问题再写入多次，只在第一次复位；重新确认后不再被复位', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['THIRD_PARTY_LOGO'], U.owner)
      await asPlatform(tx)
      expectOk(await setIssues(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE']), '第一次写入新问题')
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO'], ...UNCONFIRMED })
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE asset SET rights_confirmed_by = $2, rights_confirmed_at = now() WHERE id = $1`, [AS.realImg, U.owner]), '重新确认')
      for (let n = 0; n < 3; n++) {
        await asPlatform(tx)
        expectOk(await setIssues(tx, AS.realImg, ['THIRD_PARTY_LOGO', 'FACE']), `重放第 ${n + 1} 次`)
      }
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO'], ...CONFIRMED(U.owner) })
    })
  })

  it('原有规则不回退：成员不能以别人的名义确认（42501），确认保持为空', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.realImg, ['FACE'], null)
      await asMember(tx, 'editor')
      const o = await attempt(tx, `UPDATE asset SET rights_confirmed_by = $2, rights_confirmed_at = now() WHERE id = $1`, [AS.realImg, U.owner])
      expectCode(o, '42501', '编辑以所有者名义确认', /本人/)
      expect(await rights(tx, AS.realImg)).toEqual({ issues: ['FACE'], ...UNCONFIRMED })
    })
  })
})

describe.skipIf(!FULL)('FIX-B5-RIGHTS · 原有规则不回退：主图、证书图只能用实拍', () => {
  it.each([
    ['AI 生成', AS.aiGen],
    ['AI 编辑', AS.aiEdit],
    ['授权图库', AS.stock],
  ])('%s的素材挂产品主图、证书图：23514', async (_label, asset) => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectCode(await attach(tx, asset, 'MAIN'), '23514', '挂主图', /实拍/)
      expectCode(await attach(tx, asset, 'CERTIFICATE'), '23514', '挂证书图', /实拍/)
      expectOk(await attach(tx, asset, 'GALLERY'), '挂图集（对照：允许）')
    })
  })

  it('平台身份同样不能把 AI 素材挂主图（23514）', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      expectCode(await attach(tx, AS.aiGen, 'MAIN'), '23514', '平台挂主图', /实拍/)
    })
  })

  it('把图集里的 AI 素材改成主图：23514', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOk(await attach(tx, AS.aiGen, 'GALLERY'), '挂图集')
      expectCode(
        await attempt(tx, `UPDATE product_asset SET role = 'MAIN' WHERE product_id = $1 AND asset_id = $2`, [PA, AS.aiGen]),
        '23514',
        '改成主图',
        /实拍/,
      )
    })
  })

  it('主图必须是图片、视频角色必须是视频（23514）；实拍图片当主图、实拍视频当视频可以', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectCode(await attach(tx, AS.realVid, 'MAIN'), '23514', '视频当主图', /图片/)
      expectCode(await attach(tx, AS.realDoc, 'MAIN'), '23514', '文档当主图', /图片/)
      expectCode(await attach(tx, AS.realImg, 'VIDEO'), '23514', '图片当视频', /视频/)
      expectOk(await attach(tx, AS.realImg, 'MAIN'), '实拍图当主图')
      expectOk(await attach(tx, AS.realVid, 'VIDEO'), '实拍视频当视频')
      expectOk(await attach(tx, AS.realImg2, 'CERTIFICATE'), '实拍图当证书图')
    })
  })

  it('证书展示图只能用实拍：AI、图库素材 23514，实拍可以', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      for (const a of [AS.aiGen, AS.aiEdit, AS.stock]) {
        expectCode(await attempt(tx, `UPDATE certificate SET display_asset_id = $2 WHERE id = $1`, [CERT_A, a]), '23514', `证书展示图用 ${a}`, /实拍/)
      }
      const ok = await attempt(tx, `UPDATE certificate SET display_asset_id = $2 WHERE id = $1`, [CERT_A, AS.realImg])
      expectOk(ok, '实拍当证书展示图')
      expect(ok.ok && ok.rowCount).toBe(1)
      expectCode(
        await attempt(tx, `INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, display_asset_id) VALUES ($1, 'UL', 'B5R-UL-1', 'x', $2)`, [
          A,
          AS.stock,
        ]),
        '23514',
        '新证书用图库图',
        /实拍/,
      )
    })
  })

  it('被产品主图使用的素材不能改成非实拍（23514）；只在图集里用的可以改', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOk(await attach(tx, AS.realImg, 'MAIN'), '挂主图')
      expectOk(await attach(tx, AS.realImg2, 'GALLERY', PA2), '挂图集')
      expectCode(
        await attempt(tx, `UPDATE asset SET origin = 'AI_EDITED', ai_model = 'm' WHERE id = $1`, [AS.realImg]),
        '23514',
        '主图素材改成 AI 编辑',
        /实拍/,
      )
      expectCode(await attempt(tx, `UPDATE asset SET origin = 'LICENSED_STOCK' WHERE id = $1`, [AS.realImg]), '23514', '主图素材改成图库')
      expectOk(await attempt(tx, `UPDATE asset SET origin = 'AI_EDITED', ai_model = 'm' WHERE id = $1`, [AS.realImg2]), '图集素材改成 AI 编辑')
    })
  })

  it('被产品证书图角色使用的素材不能改成非实拍（23514）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOk(await attach(tx, AS.realImg2, 'CERTIFICATE'), '挂证书图')
      expectCode(await attempt(tx, `UPDATE asset SET origin = 'LICENSED_STOCK' WHERE id = $1`, [AS.realImg2]), '23514', '证书图素材改成图库')
    })
  })

  it('被证书展示图使用的素材不能改成非实拍（23514）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE certificate SET display_asset_id = $2 WHERE id = $1`, [CERT_A, AS.realImg]), '设展示图')
      expectCode(
        await attempt(tx, `UPDATE asset SET origin = 'AI_GENERATED', ai_model = 'm' WHERE id = $1`, [AS.realImg]),
        '23514',
        '展示图素材改成 AI 生成',
        /实拍/,
      )
    })
  })

  it('AI 素材不能改回实拍（23514）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectCode(await attempt(tx, `UPDATE asset SET origin = 'UPLOADED' WHERE id = $1`, [AS.aiGen]), '23514', 'AI 改实拍', /实拍/)
    })
  })

  it('证书授权书清空、持证人不是本公司：claim_scope 自动回退为 MADE_BY_HOLDER', async () => {
    await rolledBack(async (tx) => {
      await asPlatform(tx)
      await tx.query(`UPDATE certificate SET holder_is_self = false, authorization_file_id = $2, claim_scope = 'AS_HOLDER' WHERE id = $1`, [CERT_A, SF_A])
      await asMember(tx, 'owner')
      expectOk(await attempt(tx, `UPDATE certificate SET authorization_file_id = NULL WHERE id = $1`, [CERT_A]), '清空授权书')
      await asPlatform(tx)
      const r = await tx.query<{ claim_scope: string }>(`SELECT claim_scope FROM certificate WHERE id = $1`, [CERT_A])
      expect(r.rows[0]?.claim_scope).toBe('MADE_BY_HOLDER')
    })
  })
})

describe.skipIf(!FULL)('FIX-B5-RIGHTS · 守卫读素材加行锁（结构性断言）', () => {
  // 结构性断言：PGlite 只有一条连接，测不了两个事务的写偏斜；这里检查守卫函数读 asset 的语句带 FOR SHARE。
  it.each(['trg_product_asset_guard', 'trg_certificate_guard'])('%s 读 asset 时带 FOR SHARE', async (fn) => {
    const r = await t.admin.query<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = $1`, [fn])
    expect(r.rows.length, `${fn} 应当只有一个`).toBe(1)
    const src = (r.rows[0]?.src ?? '').replace(/--[^\n]*/g, '')
    expect(src, `${fn} 源码`).toMatch(/FROM\s+asset\b[^;]*\bFOR\s+SHARE\b/i)
  })

  it('加锁后守卫照常可用：成员挂实拍主图、设证书展示图成功（FOR SHARE 不因权限报错）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'editor')
      expectOk(await attach(tx, AS.realImg, 'MAIN'), '编辑挂主图')
      expectOk(await attempt(tx, `UPDATE certificate SET display_asset_id = $2 WHERE id = $1`, [CERT_A, AS.realImg2]), '编辑设证书展示图')
    })
  })
})

describe.skipIf(!FULL)('FIX-B5-RIGHTS · 跨租户', () => {
  it('甲的所有者把乙的素材挂到甲的产品：外键拒绝（23503），没有多出行', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectCode(await attach(tx, AS.bImg, 'GALLERY'), '23503', '挂乙的素材到图集')
      expectOneOf(await attach(tx, AS.bImg, 'MAIN'), ['23503', '23514'], '挂乙的素材为主图')
      await asPlatform(tx)
      const n = await tx.query(`SELECT 1 FROM product_asset WHERE asset_id = $1`, [AS.bImg])
      expect(n.rowCount).toBe(0)
    })
  })

  it('甲的所有者写一行乙租户的产品媒体：行级安全拒绝（42501）', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectCode(await attach(tx, AS.bImg, 'GALLERY', PB, B), '42501', '写乙的产品媒体')
    })
  })

  it('甲的证书展示图设成乙的素材：被拒（外键或守卫），证书不变', async () => {
    await rolledBack(async (tx) => {
      await asMember(tx, 'owner')
      expectOneOf(await attempt(tx, `UPDATE certificate SET display_asset_id = $2 WHERE id = $1`, [CERT_A, AS.bImg]), ['23503', '23514'], '展示图用乙的素材')
      await asPlatform(tx)
      const r = await tx.query<{ d: string | null }>(`SELECT display_asset_id::text AS d FROM certificate WHERE id = $1`, [CERT_A])
      expect(r.rows[0]?.d).toBeNull()
    })
  })

  it('甲的所有者改不到乙素材的权利问题与确认；乙的确认不被甲触发复位', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.bImg, ['FACE'], U.ownerB)
      await asMember(tx, 'owner')
      const o = await setIssues(tx, AS.bImg, ['FACE', 'THIRD_PARTY_LOGO'])
      if (o.ok) expect(o.rowCount, '甲改乙的素材').toBe(0)
      const c = await attempt(tx, `UPDATE asset SET rights_confirmed_by = NULL, rights_confirmed_at = NULL WHERE id = $1`, [AS.bImg])
      if (c.ok) expect(c.rowCount, '甲清乙的确认').toBe(0)
      expect(await rights(tx, AS.bImg)).toEqual({ issues: ['FACE'], ...CONFIRMED(U.ownerB) })
    })
  })

  it('乙的所有者在乙的上下文里增加问题：乙的确认照样复位（规则对各租户一致）', async () => {
    await rolledBack(async (tx) => {
      await prepRights(tx, AS.bImg, ['FACE'], U.ownerB)
      await asMember(tx, 'ownerB', B)
      expectOk(await setIssues(tx, AS.bImg, ['FACE', 'THIRD_PARTY_LOGO']), '乙增加问题')
      expect(await rights(tx, AS.bImg)).toEqual({ issues: ['FACE', 'THIRD_PARTY_LOGO'], ...UNCONFIRMED })
    })
  })
})
