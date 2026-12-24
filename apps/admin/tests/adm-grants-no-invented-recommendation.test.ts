// #49 /marketing/grants/workbench: no promotion metric is computed, so the page must not show a recommendation.
import { describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GET as grants } from '@/app/api/merchant/automation/grants/route'
import { resolveGrantsSnapshotFromHttp, resolveWorkflowsSnapshotFromHttp } from '@/app/marketing/grants/workbench/automation-grants-model'
import { AutomationGrantsWorkbench } from '@/app/marketing/grants/workbench/automation-grants-workbench'

describe('#49 standing grants workbench', () => {
  it('shows no autonomy recommendation from the real grants payload', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    const tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
                      VALUES ('acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`)
      await tx.query(`INSERT INTO user_account (email, display_name) VALUES ('boss@x.test', 'boss')`)
      return (
        await tx.query<{ tenantId: string; userId: string }>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = 'acme' AND u.email = 'boss@x.test'
           RETURNING tenant_id::text AS "tenantId", user_id::text AS "userId"`,
        )
      ).rows
    })
    who.session = rows[0] ?? null

    const res = await grants()
    const html = renderToStaticMarkup(
      createElement(AutomationGrantsWorkbench, {
        locale: 'en',
        workspaceShortRef: 'ORG-1',
        accountShortRef: 'ACT-1',
        scopeKey: 's',
        autoFetch: false,
        initialGrantsSnapshot: resolveGrantsSnapshotFromHttp(res.status, await res.json()),
        initialWorkflowsSnapshot: resolveWorkflowsSnapshotFromHttp(200, { runs: [], approvals: [] }),
      }),
    )
    expect(html).toContain('data-autonomy-tier="1"')
    expect(html).toContain('data-action="open-sign-faq"')
    expect(html).not.toContain('autonomy-upgrade-card')
    vi.unstubAllEnvs()
    await tdb.close()
  }, 120_000)
})
