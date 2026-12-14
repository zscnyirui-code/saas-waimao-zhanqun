// J5-13：只验证合成结论的交接与持久化，不向上游查询许可、维护或安全通告。
import { randomBytes, randomUUID } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import { createTestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgOssGovernanceService } from '../src/index.ts'

it('季度复查审计拒写不消除待办；换班重试后重新初始化目录仍保留复查和审计', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const first = { staffId: randomUUID(), reason: '合成季度复查初班' }
    const next = { staffId: randomUUID(), reason: '合成季度复查接班' }
    const ops = () => createEntryDb(fixture.appDriver, 'ops')
    const service = () =>
      createPgOssGovernanceService({
        db: ops(),
        suite: createAdapterSuite({ profile: 'local', signingSecret: randomBytes(32).toString('hex') }),
      })
    const reader = ops()
    await reader.asPlatform(first, async (tx) => {
      for (const { staffId } of [first, next]) {
        await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,'Fixture',now())", [staffId, `${staffId}@example.test`])
        await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staffId])
      }
    })

    const writer = service()
    const successor = service()
    const catalog = await writer.seedComponentRegistry(first)
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000)
    const past = { componentKey: 'logto', reviewNote: '合成上期复查记录', reviewedAt: daysAgo(120) }
    const peer = { componentKey: 'umami', reviewNote: '另一项合成复查记录', reviewedAt: daysAgo(100) }
    await writer.recordQuarterlyReview(first, past)
    await writer.recordQuarterlyReview(first, peer)

    // 每次都从另一个入口重读，核对所有组件的标识和复查字段，而不是复用写入返回值。
    async function snapshot() {
      const due = await service().listComponentsDueForReview(next)
      return reader.asPlatform(next, async (tx) => {
        const components = await tx.query<{ id: string; key: string; status: string; last_reviewed_at: Date | null; review_note: string | null }>(
          'SELECT id, key, status, last_reviewed_at, review_note FROM oss_component ORDER BY key',
        )
        const reviews = await tx.query<{ id: string }>(
          `SELECT id, actor_type, staff_id, actor_id, access_reason, tenant_id, target_type, target_id, metadata
             FROM audit_log WHERE action = 'j5.component.reviewed' ORDER BY id`,
        )
        return { due, components: components.rows, reviews: reviews.rows }
      })
    }

    const before = await snapshot()
    const target = before.components.find((row) => row.key === past.componentKey)
    if (!target) throw new Error('缺少合成复查目标')
    expect(target).toMatchObject({ status: 'ADOPTED', last_reviewed_at: past.reviewedAt, review_note: past.reviewNote })
    expect(before.components).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'dify', status: 'REJECTED' }), expect.objectContaining({ key: 'postiz', status: 'CANDIDATE' })]),
    )
    const adopted = before.components.filter((row) => row.status === 'ADOPTED').map((row) => row.key)
    expect(before.due.map((row) => row.key).sort()).toEqual(adopted.sort())
    expect(before.due.find((row) => row.key === past.componentKey)?.lastReviewedAt).toEqual(past.reviewedAt)
    expect(before.due.find((row) => row.key === peer.componentKey)?.lastReviewedAt).toEqual(peer.reviewedAt)
    expect(before.reviews).toHaveLength(2)
    expect(before.reviews).toContainEqual(expect.objectContaining({ staff_id: first.staffId, target_id: target.id }))

    const review = { componentKey: past.componentKey, reviewedAt: daysAgo(1), reviewNote: '合成结论：维护活跃、许可无变化、无待处理通告' }
    // 将故障准确限定在当前测试库的一次审计写入，不改已有约束或业务行。
    await fixture.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT fixture_j5_review
      CHECK (action <> 'j5.component.reviewed' OR target_id IS DISTINCT FROM '${target.id}'::uuid) NOT VALID`)
    try {
      await expect(writer.recordQuarterlyReview(first, review)).rejects.toMatchObject({ code: '23514', constraint: 'fixture_j5_review' })
      expect(await snapshot()).toEqual(before)
    } finally {
      await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT fixture_j5_review')
    }

    await successor.recordQuarterlyReview(next, review)
    const after = await snapshot()
    expect(after.due).toEqual(before.due.filter((row) => row.key !== review.componentKey))
    expect(after.components).toEqual(
      before.components.map((row) => (row.id === target.id ? { ...row, last_reviewed_at: review.reviewedAt, review_note: review.reviewNote } : row)),
    )
    expect(after.reviews).toHaveLength(before.reviews.length + 1)
    expect(after.reviews).toEqual(expect.arrayContaining(before.reviews))
    expect(after.reviews.filter((row) => !before.reviews.some((old) => old.id === row.id))).toEqual([
      {
        id: expect.any(String),
        actor_type: 'STAFF',
        actor_id: next.staffId,
        staff_id: next.staffId,
        access_reason: next.reason,
        tenant_id: null,
        target_type: 'oss_component',
        target_id: target.id,
        metadata: { key: review.componentKey, reviewedAtIso: review.reviewedAt.toISOString() },
      },
    ])

    expect(await successor.seedComponentRegistry(next)).toEqual(catalog)
    expect(await snapshot()).toEqual(after)
  } finally {
    await fixture.close()
  }
}, 120_000)
