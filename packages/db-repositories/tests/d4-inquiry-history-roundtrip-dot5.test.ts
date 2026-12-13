// D4-01 / D4-03（仅询盘历史）：只预置商户与成员，联系人及询盘一律经写入仓储创建。
import { createTestDb } from '@platform/db/testing'
import { listContactInquiryHistoryInDb } from '@platform/db-repositories/contact-inquiry-history'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories } from '../src/index.ts'

const tenantId = 'd4050000-0000-4000-8000-000000000001'
const userId = 'd4050000-0000-4000-8000-000000000002'

it('同一买家的表单与邮件双向可见，跨渠道同编号不误合并，同渠道重放不新增，另一同名买家独立', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ('${tenantId}','history-shop','History Shop','示例商户','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account (id,email,display_name) VALUES ('${userId}','owner@example.test','Owner');
      INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');`)

    const writer = createPgDatabaseRepositories(createEntryDb(t.appDriver, 'worker'))
    const reader = createEntryDb(t.appDriver, 'admin')
    const history = (id: string) => listContactInquiryHistoryInDb(reader, tenantId, userId, id)
    const admit = (channel: 'WEB_FORM' | 'EMAIL', externalRef: string, buyerEmail: string) =>
      writer.insertInquiryInDb({
        tenantId,
        channel,
        externalRef,
        buyerEmail,
        buyerName: 'Alex',
        buyerCountry: 'MY',
        message: channel === 'WEB_FORM' ? 'Please quote 100 lamps.' : 'Can I order a sample first?',
      })
    const form = () => admit('WEB_FORM', 'sample-1', 'Alex@Example.test')
    const mail = () => admit('EMAIL', 'sample-1', 'alex@example.test')
    const first = await form()
    expect(first.deduplicated).toBe(false)
    const webId = first.inquiry.id
    expect(await history(webId)).toEqual([])

    const other = await admit('WEB_FORM', 'sample-2', 'other@example.test')
    expect(other.deduplicated).toBe(false)
    const second = await mail()
    expect(second.deduplicated).toBe(false)
    const mailId = second.inquiry.id
    const otherId = other.inquiry.id
    expect(new Set([webId, mailId, otherId]).size).toBe(3)

    // 时间取自已提交的记录，不依赖系统时钟或三次写入的时间差。
    const snapshot = () =>
      reader.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const { rows } = await tx.query<{ id: string; contact_id: string | null; received_at: Date | string }>(
          'SELECT id, contact_id, received_at FROM inquiry WHERE tenant_id=$1 ORDER BY id',
          [tenantId],
        )
        return rows.map((row) => ({ id: row.id, contactId: row.contact_id, receivedAtIso: new Date(row.received_at).toISOString() }))
      })
    const before = await snapshot()
    expect(before.map((row) => row.id)).toEqual([webId, mailId, otherId].sort())
    const web = before.find((row) => row.id === webId)
    const email = before.find((row) => row.id === mailId)
    const unrelated = before.find((row) => row.id === otherId)
    expect(web?.contactId).toBeTruthy()
    expect(email?.contactId).toBe(web?.contactId)
    expect(unrelated?.contactId).toBeTruthy()
    expect(unrelated?.contactId).not.toBe(web?.contactId)

    const checkHistories = async () => {
      expect(await history(webId)).toStrictEqual([{ id: mailId, status: 'NEW', channel: 'EMAIL', receivedAtIso: email?.receivedAtIso }])
      expect(await history(mailId)).toStrictEqual([{ id: webId, status: 'NEW', channel: 'WEB_FORM', receivedAtIso: web?.receivedAtIso }])
      expect(await history(otherId)).toStrictEqual([])
    }
    await checkHistories()
    expect(await form()).toMatchObject({ deduplicated: true, inquiry: { id: webId } })
    expect(await mail()).toMatchObject({ deduplicated: true, inquiry: { id: mailId } })
    expect(await snapshot()).toStrictEqual(before)
    await checkHistories()
  } finally {
    await t.close()
  }
}, 120_000)
