// D3-09: draft only, with a synthetic clock and local adapters. No scheduled delivery.
import { createAdapterSuite } from '@platform/adapters'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'

const tenantId = 'tenant-day14'
const day = 86_400_000
const sentAtIso = '2028-02-21T16:05:00.123+08:00'
const sent = Date.parse(sentAtIso)
const quote = (quoteId: string, viewed: boolean, replied = false) => ({
  quoteId,
  inquiryId: 'inq-' + quoteId,
  sentAtIso,
  buyerViewedAtIso: viewed ? new Date(sent + 1_000).toISOString() : null,
  buyerRepliedAtIso: replied ? new Date(sent + 2_000).toISOString() : null,
})

function generate(elapsed: number, ...quotes: ReturnType<typeof quote>[]) {
  const { mail } = createAdapterSuite({ profile: 'local' })
  const send = vi.spyOn(mail, 'sendMail')
  const channelSender = vi.fn(async () => ({ ok: true }))
  const walletForTenant = vi.fn((): never => {
    throw new Error('draft must not access billing')
  })
  const deps = {
    mail,
    now: () => new Date(sent + elapsed),
    audit: { record: async () => {} },
    walletForTenant,
    factsForTenant: (): never => {
      throw new Error('no fact lookup needed')
    },
  }
  const hub = createNotificationsAndCrmProHub({ ...deps, crm: createCrmInquiriesService(deps), channelSender })
  const drafts = hub.generateUnviewedQuoteFollowUpDrafts({ tenantId, quotes })
  expect(send).not.toHaveBeenCalled()
  expect(channelSender).not.toHaveBeenCalled()
  expect(walletForTenant).not.toHaveBeenCalled()
  expect(mail.listInboxForTenant(tenantId)).toStrictEqual([])
  return drafts
}

const unseen = quote('unseen', false)
const seen = quote('seen', true)
const answered = quote('answered', true, true)

it('keeps the unread-only day 3 reminder and both unreplied day 7 drafts until just before day 14', () => {
  expect(generate(3 * day - 1, unseen, seen)).toStrictEqual([])
  expect(generate(3 * day, unseen, seen, answered)).toMatchObject([{ quoteId: 'unseen', stage: 'DAY_3_GENTLE' }])
  expect(generate(7 * day - 1, seen)).toStrictEqual([])
  for (const elapsed of [7 * day, 14 * day - 1]) {
    expect(generate(elapsed, unseen, seen, answered)).toMatchObject([
      { quoteId: 'unseen', stage: 'DAY_7_FOLLOWUP' },
      { quoteId: 'seen', stage: 'DAY_7_FOLLOWUP' },
    ])
  }
})

it.each([14 * day, 14 * day + 1, 15 * day])('returns exactly one distinct day 14 draft per unreplied quote at %i ms', (elapsed) => {
  const drafts = generate(elapsed, unseen, answered, seen)
  expect(drafts).toHaveLength(2)
  for (const item of [unseen, seen]) {
    const previous = generate(7 * day, item)[0]
    const current = drafts.find((draft) => draft.quoteId === item.quoteId)
    expect(current?.stage).toBe('DAY_14_FOLLOWUP')
    expect(current?.draftSubject.trim()).toBeTruthy()
    expect(current?.draftBody.trim()).toBeTruthy()
    expect(current?.draftSubject.trim()).not.toBe(previous?.draftSubject.trim())
    expect(current?.draftBody.trim()).not.toBe(previous?.draftBody.trim())
  }
})

it('never generates a follow-up after a reply, even without a tracked view', () => {
  for (const elapsed of [3 * day, 7 * day, 14 * day, 30 * day]) {
    expect(generate(elapsed, answered, quote('untracked', false, true))).toStrictEqual([])
  }
})
