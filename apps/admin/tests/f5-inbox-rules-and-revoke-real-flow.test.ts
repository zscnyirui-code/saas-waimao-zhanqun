// /marketing/interactions, F5-04 / F5-05 with F3-01 "撤销立即生效": a rule typed with the Chinese comma works, and turning the
// FAQ authorization off here also takes back the replies it approved. Posts the page's own form fields to the real route.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'zh-CN' }))

import { GET as loadQueue } from '@/app/api/merchant/workflows/runs/route'
import { GET as loadInbox, POST as postInbox } from '@/app/api/r3/interactions/route'

const ORIGIN = 'https://admin.neutral-host.test'
const TEMPLATE = '我们周一至周五 9:00 至 18:00 营业。'
interface Item {
  id: string
  senderDisplayName: string
  status: string
  intentTier: string
  autoReplied: boolean
  aiReplyDraft: string | null
  approvedAt: string | null
  approvedBy: string | null
}

describe('social inbox rules and the FAQ authorization', () => {
  let tdb: TestDb
  const people: Record<string, AdminSession> = {}
  const person = (who: string): AdminSession => {
    const found = people[who]
    if (!found) throw new Error(who)
    return found
  }

  /** Submits a form of the page: the answer is a redirect back, with `error` in the address when refused. */
  const submit = async (who: string, fields: Record<string, string>): Promise<string | null> => {
    ctx.session = person(who)
    const form = new FormData()
    for (const [k, v] of Object.entries({ ...fields, returnTo: '/marketing/interactions?platform=ALL&kind=ALL&view=ACTIVE' })) form.set(k, v)
    const res = await postInbox(new Request(`${ORIGIN}/api/r3/interactions`, { method: 'POST', headers: { origin: ORIGIN, accept: 'text/html' }, body: form }))
    expect(res.status).toBe(303)
    return new URL(res.headers.get('location') ?? '').searchParams.get('error')
  }
  const inbox = async (who: string, view = 'ALL') => {
    ctx.session = person(who)
    const res = await loadInbox(new Request(`${ORIGIN}/api/r3/interactions?view=${view}`))
    expect(res.status).toBe(200)
    return (await res.json()) as { items: Item[]; autoreplyGrant: { standingGrantActive: boolean } }
  }
  const received = async (who: string, sender: string, bodyText: string): Promise<Item> => {
    const error = await submit(who, { action: 'create_interaction', platform: 'FACEBOOK', interactionKind: 'COMMENT', senderDisplayName: sender, bodyText })
    expect(error).toBeNull()
    return item(who, sender)
  }
  const item = async (who: string, sender: string): Promise<Item> => {
    const found = (await inbox(who)).items.find((i) => i.senderDisplayName === sender)
    if (!found) throw new Error(`not in the inbox: ${sender}`)
    return found
  }
  const rule = (who: string, keywordPattern: string, actionKind: string) =>
    submit(who, {
      action: 'create_rule',
      ruleName: `${actionKind} rule`,
      keywordPattern,
      actionKind,
      faqCategory: 'BUSINESS_HOURS',
      replyTemplate: actionKind === 'AUTO_REPLY_FAQ' ? TEMPLATE : '',
      dailyCap: '30',
    })
  const authorize = (who: string, active: boolean) => submit(who, { action: 'update_autoreply_grant', standingGrantActive: String(active) })

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id::text AS id`, params)).rows[0]?.id ?? ''
      for (const slug of ['comma', 'comma-other', 'revoke', 'revoke-other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['OWNER', 'SALES']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
      }
    })
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('a FAQ rule whose keywords are separated by the Chinese comma answers a message with any one of them', async () => {
    expect(await rule('comma:OWNER', '营业时间，出货港', 'AUTO_REPLY_FAQ')).toBeNull()

    const first = await received('comma:OWNER', 'First keyword', '你好，请问你们的营业时间是？')
    const second = await received('comma:OWNER', 'Second keyword', '你好，出货港在哪里？')
    expect([first.aiReplyDraft, second.aiReplyDraft]).toEqual([TEMPLATE, TEMPLATE])

    const unrelated = await received('comma:OWNER', 'No keyword', '你好，你们参加展会吗？')
    expect(unrelated.aiReplyDraft).not.toBe(TEMPLATE)
    // The rule belongs to one workspace.
    const elsewhere = await received('comma-other:OWNER', 'Other workspace', '你好，请问你们的营业时间是？')
    expect(elsewhere.aiReplyDraft).not.toBe(TEMPLATE)
  })

  it('a hide-spam rule separated by the Chinese comma hides the message', async () => {
    expect(await rule('comma:OWNER', '兼职刷单，加群领红包', 'HIDE_SPAM')).toBeNull()
    const spam = await received('comma:OWNER', 'Spammer', '加群领红包，名额有限')
    expect([spam.status, spam.intentTier]).toEqual(['HIDDEN', 'SPAM'])
  })

  it('turning the FAQ authorization off in the inbox returns its undelivered replies to a person', async () => {
    for (const who of ['revoke:OWNER', 'revoke-other:OWNER']) {
      expect(await rule(who, 'business hours, office hours', 'AUTO_REPLY_FAQ')).toBeNull()
      expect(await authorize(who, true)).toBeNull()
      expect(await received(who, 'Auto', 'What are your business hours?')).toMatchObject({ status: 'APPROVED', autoReplied: true })
    }
    const byHand = await received('revoke:OWNER', 'By hand', 'Do you visit the Frankfurt fair?')
    expect(await submit('revoke:OWNER', { action: 'approve_reply', interactionId: byHand.id, replyDraft: 'Yes, see you there.' })).toBeNull()

    // Refused role: nothing changes.
    expect(await authorize('revoke:SALES', false)).toBe('forbidden_autoreply_grant_role')
    expect(await item('revoke:OWNER', 'Auto')).toMatchObject({ status: 'APPROVED', autoReplied: true })

    expect(await authorize('revoke:OWNER', false)).toBeNull()
    expect((await inbox('revoke:OWNER')).autoreplyGrant.standingGrantActive).toBe(false)
    const returned = await item('revoke:OWNER', 'Auto')
    expect(returned).toMatchObject({ status: 'DRAFTED', autoReplied: false, approvedAt: null, approvedBy: null, aiReplyDraft: TEMPLATE })
    ctx.session = person('revoke:OWNER')
    const queue = (await (await loadQueue()).json()) as { approvals: { id: string }[] }
    expect(queue.approvals.map((a) => a.id)).toEqual([returned.id])

    // A person's own approval and the other workspace are not touched.
    expect(await item('revoke:OWNER', 'By hand')).toMatchObject({ status: 'APPROVED', aiReplyDraft: 'Yes, see you there.' })
    expect(await item('revoke-other:OWNER', 'Auto')).toMatchObject({ status: 'APPROVED', autoReplied: true })

    // Sending the form again does not take back what a person approved in the meantime.
    expect(await submit('revoke:OWNER', { action: 'approve_reply', interactionId: returned.id, replyDraft: TEMPLATE })).toBeNull()
    expect(await authorize('revoke:OWNER', false)).toBeNull()
    expect(await item('revoke:OWNER', 'Auto')).toMatchObject({ status: 'APPROVED', autoReplied: false })
  })
})
