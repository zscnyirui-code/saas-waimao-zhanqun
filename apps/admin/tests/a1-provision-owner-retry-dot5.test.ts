// A1-02 × A2-05. Synthetic local provisioning only: no public signup, OTP, domain, brand or external onboarding.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { readMemberTenantState } from '@platform/db-repositories/member-tenant-state'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as pack } from '../src/app/api/merchant/industry-pack/upgrade-preview/route'
import { GET as kyb } from '../src/app/api/merchant/kyb/status/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

async function read(handler: typeof pack, path: string) {
  const response = await handler(new Request(`https://merchant.example.test/api/merchant/${path}`))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

it('开户事务末尾中断不留残片；同一申请重试后唯一店主能重复读回未完成的开通状态', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const staffId = randomUUID()
    const tenantId = randomUUID()
    const userId = randomUUID()
    const input = {
      tenantId,
      slug: 'owner-retry',
      legalName: 'Fixture Lighting',
      displayNameZh: '示例灯具',
      country: 'MY',
      industryPack: 'lighting',
      industryPackVersion: '1.0',
      ownerUserId: userId,
      ownerEmail: 'owner@retry.example',
      ownerDisplayName: 'Fixture owner',
      staffId,
      reason: '合成商户开户回读验收',
    }
    const ops = createEntryDb(fixture.appDriver, 'ops')
    const { provisionTenantInDb } = createPgDatabaseRepositories(ops)
    await ops.asPlatform({ staffId, reason: '合成运营员夹具' }, async (tx) => {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'ops@retry.example','Fixture operator')", [staffId])
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staffId])
    })

    // Independent transactions; include row versions so that a read that rewrites identical values also fails.
    function snapshot() {
      return ops.asPlatform({ staffId, tenantId, reason: '核对开户事务结果' }, async (tx) => ({
        tenants: (await tx.query('SELECT id, slug, status, xmin::text FROM tenant WHERE id=$1 OR slug=$2', [tenantId, input.slug])).rows,
        users: (await tx.query('SELECT id, email, xmin::text FROM user_account WHERE id=$1 OR email=$2', [userId, input.ownerEmail])).rows,
        members: (await tx.query('SELECT user_id, role, status, xmin::text FROM membership WHERE tenant_id=$1', [tenantId])).rows,
        receipts: (
          await tx.query<{ id: string }>(
            `SELECT id, actor_type, actor_id, staff_id, access_reason, target_type, target_id, metadata, xmin::text
           FROM audit_log WHERE tenant_id=$1 AND action='tenant.provision'`,
            [tenantId],
          )
        ).rows,
        cases: (await tx.query('SELECT id FROM kyb_case WHERE tenant_id=$1', [tenantId])).rows,
        workflows: (await tx.query('SELECT id FROM workflow_run WHERE tenant_id=$1', [tenantId])).rows,
      }))
    }

    const empty = await snapshot()
    expect(empty).toEqual({ tenants: [], users: [], members: [], receipts: [], cases: [], workflows: [] })
    // Only add a temporary failure to the private fixture. All existing checks and append-only auditing stay active.
    await fixture.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT fixture_a1_receipt
      CHECK (tenant_id IS DISTINCT FROM '${tenantId}'::uuid OR action <> 'tenant.provision') NOT VALID`)
    try {
      await expect(provisionTenantInDb(input)).rejects.toMatchObject({ code: '23514', constraint: 'fixture_a1_receipt' })
      expect(await snapshot()).toEqual(empty)
    } finally {
      await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT fixture_a1_receipt')
    }

    expect(await provisionTenantInDb(input)).toEqual({ tenantId })
    const committed = await snapshot()
    expect(committed).toMatchObject({
      tenants: [{ id: tenantId, slug: input.slug, status: 'ONBOARDING' }],
      users: [{ id: userId, email: input.ownerEmail }],
      members: [{ user_id: userId, role: 'OWNER', status: 'ACTIVE' }],
      receipts: [
        {
          id: expect.any(String),
          actor_type: 'STAFF',
          actor_id: staffId,
          staff_id: staffId,
          access_reason: input.reason,
          target_type: 'TENANT',
          target_id: tenantId,
          metadata: { ownerUserId: userId, slug: input.slug, industryPack: 'lighting', industryPackVersion: '1.0' },
        },
      ],
      cases: [],
      workflows: [],
    })

    // Only the request session and the connection supplier are fixtures. Each round uses a fresh merchant DB handle.
    for (let i = 0; i < 2; i++) {
      const admin = createEntryDb(fixture.appDriver, 'admin')
      getDb.mockResolvedValue(admin)
      currentSession.mockResolvedValue({ tenantId, userId })
      const state = await admin.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, readMemberTenantState)
      expect(state).toEqual({ status: 'ONBOARDING' })
      const logs = await createPgDatabaseRepositories(admin).listTenantAuditLogsFromDb(tenantId, userId)
      expect(logs.filter((row) => row.action === 'tenant.provision')).toEqual([
        { id: committed.receipts[0]?.id, action: 'tenant.provision', actorType: 'STAFF' },
      ])
      expect(await read(pack, 'industry-pack/upgrade-preview')).toMatchObject({
        pinned: { packCode: 'lighting', version: '1.0', status: 'PUBLISHED' },
      })
      expect(await read(kyb, 'kyb/status')).toEqual({ case: null })
      expect(await snapshot()).toEqual(committed)
    }
  } finally {
    await fixture.close()
  }
}, 120_000)
