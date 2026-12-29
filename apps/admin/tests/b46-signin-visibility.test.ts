// @vitest-environment node
// Batch 46: the directory says when sign-in times are withheld, so no screen claims "never signed in".
import { randomUUID } from 'node:crypto'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { LiveMembers } from '@/components/desktop/settings-live-sections'
import { loadMembersDirectoryApiPayloadFromDb } from '@/server/team-members-pg'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const TENANT = randomUUID()
const OWNER = randomUUID()
const VIEWER = randomUUID()
let tdb: TestDb

beforeAll(async () => {
  tdb = await createTestDb()
  await tdb.db.asPlatform({ staffId: randomUUID(), reason: 'test' }, async (tx) => {
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'signins', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    for (const [id, role] of [
      [OWNER, 'OWNER'],
      [VIEWER, 'VIEWER'],
    ]) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${role}@b46.test`, role])
      await tx.query('INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)', [TENANT, id, role])
    }
  })
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

const as = (userId: string) => loadMembersDirectoryApiPayloadFromDb(createEntryDb(tdb.appDriver, 'admin'), { tenantId: TENANT, userId } as never)

it('marks the times a role may not see, and none for the owner or oneself', async () => {
  const seen = async (userId: string) => Object.fromEntries((await as(userId))?.members.map((m) => [m.role, m.lastLoginHidden === true]) ?? [])
  expect(await seen(OWNER)).toEqual({ OWNER: false, VIEWER: false })
  expect(await seen(VIEWER)).toEqual({ OWNER: true, VIEWER: false })
})

it('writes that the role cannot see it in the settings overview', () => {
  const rows = [{ name: 'O', email: 'o@b46.test', role: 'OWNER', lastLoginAt: null, lastLoginHidden: true }]
  const html = renderToStaticMarkup(
    h(LiveMembers, { locale: 'en', timeZone: 'UTC', members: { seatLimit: 10, rows }, head: ['Name', 'Email', 'Role', 'Last sign-in'] }),
  )
  expect(html).toContain('Not visible to your role')
  expect(html).not.toContain('Not set')
})
