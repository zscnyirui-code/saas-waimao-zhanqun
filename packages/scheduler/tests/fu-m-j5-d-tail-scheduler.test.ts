// FU-M-J5-D-TAIL L8 independent acceptance test (locked before implementation).
// Verifies INQUIRY_SLA_AND_RETENTION invokes optional deps.purgeExternalTenantSystems
// per tenant with a fresh UUID requestId without adding a 9th key to SCHEDULED_JOB_KEYS.

import { describe, expect, it, vi } from 'vitest'
import { createPlatformScheduler, SCHEDULED_JOB_KEYS } from '../src/index.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

describe('FU-M-J5-D-TAIL L8: scheduler retention hook', () => {
  it('keeps SCHEDULED_JOB_KEYS at 8 entries and invokes purgeExternalTenantSystems per tenant with unique UUID requestId', async () => {
    expect(SCHEDULED_JOB_KEYS).toHaveLength(8)

    const purgeSpy = vi.fn(async (_tenantId: string, _requestId: string) => ({ completed: true }))
    const fakeRuntime = {
      crmInquiries: {
        purgeExpiredInquiries: vi.fn(() => ({ deletedSpam: 0, deletedExpiredNormal: 0 })),
        findOverdueUnrespondedInquiries: vi.fn(() => []),
      },
      audit: {
        append: vi.fn(),
      },
    } as never

    const scheduler = createPlatformScheduler({
      runtime: fakeRuntime,
      getKnownTenantIds: () => ['tenant-alpha', 'tenant-beta'],
      purgeExternalTenantSystems: purgeSpy,
    })

    const outcome = await scheduler.runJob('INQUIRY_SLA_AND_RETENTION')
    expect(outcome.status).toBe('SUCCEEDED')
    expect(purgeSpy).toHaveBeenCalledTimes(2)
    const call1 = purgeSpy.mock.calls[0]
    const call2 = purgeSpy.mock.calls[1]
    expect(call1?.[0]).toBe('tenant-alpha')
    expect(call2?.[0]).toBe('tenant-beta')
    expect(call1?.[1]).toMatch(UUID_RE)
    expect(call2?.[1]).toMatch(UUID_RE)
    expect(call1?.[1]).not.toBe(call2?.[1])
    expect(outcome.summary.externalRetentionPurgeRuns).toBe(2)
  })
})
