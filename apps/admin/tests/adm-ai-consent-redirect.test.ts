// Page item #92 /settings/ai/consent: with a database it is the same page as the real consent record (#99).
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/components/app-shell', () => ({ AppShell: () => null }))
vi.mock('@/server/session', () => ({ requireSession: async () => ({ tenantId: 't', userId: 'u' }) }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import SettingsAiConsentPage from '@/app/settings/ai/consent/page'

describe('#92 AI processing consent', () => {
  it('opens the real consent page', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    await expect(SettingsAiConsentPage()).rejects.toMatchObject({ digest: expect.stringContaining(';/settings/model/consent;') })
    vi.unstubAllEnvs()
  })
})
