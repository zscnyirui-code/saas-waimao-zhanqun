// D4-01/05: the company's purchasing lead changes, not the history of each buyer.
// The owner context and completed step-up are fixtures. No network, files or real recipients.
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, TenantContext } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub, type EnrichedCompanyAccountView } from '../src/index.ts'

const tenantId = 'tier-export-fixture'
const owner: TenantContext = {
  tenantId,
  userId: 'merchant-owner',
  membershipId: 'owner-membership',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'companies',
  ip: null,
  country: 'MY',
}
const works = 'fixture-works.example'
const studio = 'fixture-studio.example'
const header = 'contactId,email,name,companyDomain,jobTitle,tierTag,inquiryCount'
type Contact = EnrichedCompanyAccountView['contacts'][number]

it('reconciles the VIP and regular lists with the company view before, during and after a purchasing handover', async () => {
  const { mail } = createAdapterSuite({ profile: 'local' })
  expect(mail.impl).toBe('sandbox')
  await mail.provisionTenant(tenantId, 'provision-tier-export')
  const unexpected = vi.fn((): never => {
    throw new Error('Unexpected external call, wallet change or fact lookup')
  })
  let clock = Date.parse('2026-12-14T08:00:00Z')
  const entries: AuditEntry[] = []
  const deps = {
    mail,
    now: () => new Date(clock),
    audit: {
      async record(entry: AuditEntry) {
        entries.push(entry)
      },
    },
    factsForTenant: unexpected,
    walletForTenant: () => ({
      available: async () => ({ availableMicros: 0, currency: 'USD' as const }),
      hold: unexpected,
      charge: unexpected,
      release: unexpected,
      settle: unexpected,
    }),
  }
  const crm = createCrmInquiriesService(deps)
  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm,
    channelSender: unexpected,
    outboundWebhookSender: unexpected,
    resolveWebhookHostIps: unexpected,
  })

  async function intake(email: string, name: string, message: string) {
    clock += 15 * 60_000 // Distinct projects, not supplements inside the ten-minute merge window.
    await mail.addSuppression(tenantId, email)
    const { inquiry } = await crm.submitInquiry({
      tenantId,
      idempotencyKey: 'fixture-' + clock,
      entryKind: 'CONTACT_FORM',
      buyerName: name,
      buyerEmail: email,
      message,
      hasValidMxRecord: true,
      turnstileVerified: true,
      sourceIpForRateLimit: '192.0.2.24',
      resolvedCountryCode: 'VN',
    })
    expect(inquiry).toMatchObject({ status: 'NEW', buyerEmail: email, mergedSubmissionCount: 1 })
    return { contactId: inquiry.contactId, email, name }
  }

  const original = await intake('purchasing@' + works, 'Desk A', 'Please send the desk lamp dimensions.')
  const successor = await intake('projects@' + works, 'Desk B', 'What finishes are available for the wall lamp?')
  const other = await intake('buyer@' + studio, 'Desk C', 'Do you have a catalogue of ceiling lights?')
  expect(await intake(original.email, original.name, 'Which model would suit a new reading room?')).toEqual(original)
  expect(new Set([original.contactId, successor.contactId, other.contactId]).size).toBe(3)
  const inbox = crm.listMerchantInquiries(owner)
  expect(inbox).toHaveLength(4)

  const lead = { ...original, tierTag: 'VIP', jobTitle: 'Purchasing lead', inquiryCount: 2 } as const
  const deputy = { ...successor, tierTag: 'NORMAL', jobTitle: 'Project buyer', inquiryCount: 1 } as const
  const peer = { ...other, tierTag: 'NORMAL', jobTitle: null, inquiryCount: 1 } as const
  const former = { ...lead, tierTag: 'NORMAL', jobTitle: 'Planning' } as const
  const promoted = { ...deputy, tierTag: 'VIP', jobTitle: 'Purchasing lead' } as const
  const tag = (buyer: Contact) => hub.enrichAndTagContact(owner, { email: buyer.email, tierTag: buyer.tierTag, jobTitle: buyer.jobTitle ?? undefined })
  const receipts: { requestId: string; tierTagFilter: string | null; exportedCount: number }[] = []

  async function snapshot(first: Contact, second: Contact) {
    const groups = hub.listCompanyAccountsByDomain(owner)
    expect(groups).toHaveLength(2)
    const account = groups.find((row) => row.companyDomain === works)
    expect(account).toMatchObject({ tenantId, totalInquiries: 3 })
    expect(account?.contacts).toHaveLength(2)
    expect(account?.contacts).toEqual(expect.arrayContaining([first, second]))
    expect(groups.find((row) => row.companyDomain === studio)).toEqual({ tenantId, companyDomain: studio, totalInquiries: 1, contacts: [peer] })

    const lists: string[] = []
    for (const tierTag of ['VIP', 'NORMAL', undefined] as const) {
      const requestId = 'export-' + (receipts.length + 1)
      const csv = await hub.exportFilteredContactsCsv({ ...owner, requestId }, { stepUpVerified: true, tierTag })
      const rows = [first, second, peer].filter((person) => !tierTag || person.tierTag === tierTag)
      // All fixture fields are comma-free. Preserve duplicate rows in the comparison, without requiring a sort order.
      const expected = rows.map((person) =>
        [person.contactId, person.email, person.name, person === peer ? studio : works, person.jobTitle, person.tierTag, person.inquiryCount].join(','),
      )
      const [title, ...body] = csv.split('\n')
      expect(title).toBe(header)
      expect(body.sort()).toEqual(expected.sort())
      lists.push(csv)
      receipts.push({ requestId, tierTagFilter: tierTag ?? null, exportedCount: rows.length })
      expect(entries.filter((e) => e.action === 'contact.export_csv')).toMatchObject(
        receipts.map((metadata) => ({ tenantId, actor: { type: 'USER', id: owner.userId }, targetType: 'contact', metadata })),
      )
    }
    return { groups, lists }
  }

  await tag(lead)
  await tag(deputy)
  const before = await snapshot(lead, deputy)
  const saved = structuredClone(before)
  await tag(former)
  const vacancy = await snapshot(former, deputy)
  expect(vacancy.lists[0]).toBe(header)
  await tag(promoted)
  await snapshot(former, promoted)
  expect(before).toStrictEqual(saved)
  expect(receipts.map((row) => row.exportedCount)).toEqual([1, 2, 3, 0, 3, 3, 1, 2, 3])
  expect(crm.listMerchantInquiries(owner)).toStrictEqual(inbox)
  expect(mail.listInboxForTenant(tenantId)).toEqual([])
  expect(unexpected).not.toHaveBeenCalled()
})
