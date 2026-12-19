// Wave 4 Track-5 P1 D1-PUBLIC-INQUIRY-TARGET-READ-PG 独立 PostgreSQL / PGlite 验收测试（J2-03）：
// 基于全量迁移 PGlite + DB_ENTRY=edge（仅 app_public）验证 readPublicInquirySiteTargetInDb / requirePublicInquirySiteTargetInDb：
//   1) 严格要求 edge 入口（非 edge 抛 forbidden），非法 input/pointer 结构抛 invalid_input，空/非法 hostname 或非 UUID pointer 返回 null；
//   2) 只读事务（SET TRANSACTION READ ONLY）下经 app_public 查询 edge_route 与 LIVE site_release，返回精确四键
//      { tenantId, siteId, releaseId, canonicalSiteUrl }（有 canonical_hostname 时优先采用首选域名），且 app_public 绝不读取 inquiry；
//   3) 边缘指针与数据库真值不一致时一律失败关闭（null / not_found）：跨租户指针篡改、指向已替代旧版本、storagePrefix 越界或不匹配、
//      pointer.hostname 与请求 hostname 不一致；
//   4) 站点状态与 SUBDOMAIN_ONLY 自定义域名门禁：FROZEN / OFFLINE 站点拒绝收单，SUBDOMAIN_ONLY 下非平台子域名在传入 platformSiteRootDomain 时被拦截。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { readPublicInquirySiteTargetInDb, requirePublicInquirySiteTargetInDb } from '../src/public-inquiry-target-read.ts'

const uid = (n: number) => `d17a0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const SITE_A = uid(11)
const SITE_B = uid(12)
const OWNER_A = uid(21)
const OWNER_B = uid(22)

const REL_A_OLD = uid(101)
const REL_A_LIVE = uid(102)
const REL_B_LIVE = uid(103)
const QA_A_OLD = uid(201)
const QA_A_LIVE = uid(202)
const QA_B_LIVE = uid(203)

const HOST_A_SUB = 'alpha-target.sites.neutral-host.test'
const HOST_A_PRIMARY = 'www.alpha-target.example'
const HOST_A_ALIAS = 'rfq.alpha-target.example'
const HOST_A_FROZEN = 'frozen-alpha.sites.neutral-host.test'
const HOST_A_OFFLINE = 'offline-alpha.sites.neutral-host.test'
const HOST_A_UNVERIFIED_CUSTOM = 'custom-unverified.alpha-target.example'
const HOST_B_SUB = 'bravo-target.sites.neutral-host.test'

const PREFIX_A_LIVE = `releases/${TENANT_A}/${REL_A_LIVE}/`
const PREFIX_B_LIVE = `releases/${TENANT_B}/${REL_B_LIVE}/`

describe('D1-PUBLIC-INQUIRY-TARGET-READ-PG · 公开询盘站点目标归属与发布状态真库只读解析验收', () => {
  let fx: TestDb
  let edgeDb: Db
  let adminDb: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    edgeDb = createEntryDb(fx.appDriver, 'edge')
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'alpha-target', 'Alpha Target Export Ltd.', '阿尔法目标站点', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'bravo-target', 'Bravo Target Industrial Ltd.', '布拉沃目标站点', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner.a@d1-target.example', 'Owner A'),
           ($2::uuid, 'owner.b@d1-target.example', 'Owner B')`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($2::uuid, $4::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, TENANT_B, OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales)
         VALUES
           ($1::uuid, $3::uuid, 'en', ARRAY['en', 'zh-CN']::text[]),
           ($2::uuid, $4::uuid, 'en', ARRAY['en']::text[])`,
        [SITE_A, SITE_B, TENANT_A, TENANT_B],
      )

      // 租户 A：先建 V1 LIVE 再升级为 V2 LIVE（V1 转为 SUPERSEDED）
      for (const [relId, qaId, prefix] of [
        [REL_A_OLD, QA_A_OLD, `releases/${TENANT_A}/${REL_A_OLD}/`],
        [REL_A_LIVE, QA_A_LIVE, PREFIX_A_LIVE],
      ] as const) {
        await tx.query(
          `INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, '{"schemaVersion":1}'::jsonb, '[]'::jsonb, $4::uuid)`,
          [relId, TENANT_A, SITE_A, OWNER_A],
        )
        await tx.query(`INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1::uuid, $2::uuid, $3::uuid, 'd1-target')`, [
          qaId,
          TENANT_A,
          relId,
        ])
        await tx.query(`UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1::uuid`, [qaId])
        await tx.query(
          `UPDATE site_release SET qa_report_id = $2::uuid, status = 'READY', storage_prefix = $3, content_hash = repeat('a', 64) WHERE id = $1::uuid`,
          [relId, qaId, prefix],
        )
      }
      await tx.query(`UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = $1::uuid`, [REL_A_OLD])
      await tx.query(`UPDATE site_release SET status = 'SUPERSEDED' WHERE id = $1::uuid`, [REL_A_OLD])
      await tx.query(`UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = $1::uuid`, [REL_A_LIVE])
      await tx.query(`UPDATE site SET current_release_id = $2::uuid WHERE id = $1::uuid`, [SITE_A, REL_A_LIVE])

      // 租户 B：V1 LIVE
      await tx.query(
        `INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, '{"schemaVersion":1}'::jsonb, '[]'::jsonb, $4::uuid)`,
        [REL_B_LIVE, TENANT_B, SITE_B, OWNER_B],
      )
      await tx.query(`INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1::uuid, $2::uuid, $3::uuid, 'd1-target')`, [
        QA_B_LIVE,
        TENANT_B,
        REL_B_LIVE,
      ])
      await tx.query(`UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1::uuid`, [QA_B_LIVE])
      await tx.query(
        `UPDATE site_release SET qa_report_id = $2::uuid, status = 'READY', storage_prefix = $3, content_hash = repeat('b', 64) WHERE id = $1::uuid`,
        [REL_B_LIVE, QA_B_LIVE, PREFIX_B_LIVE],
      )
      await tx.query(`UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = $1::uuid`, [REL_B_LIVE])
      await tx.query(`UPDATE site SET current_release_id = $2::uuid WHERE id = $1::uuid`, [SITE_B, REL_B_LIVE])

      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES
           ($1, $7::uuid, $9::uuid, $11::uuid, 'SUBDOMAIN_ONLY'),
           ($2, $7::uuid, $9::uuid, $11::uuid, 'NORMAL'),
           ($3, $7::uuid, $9::uuid, $11::uuid, 'NORMAL'),
           ($4, $7::uuid, $9::uuid, $11::uuid, 'FROZEN'),
           ($5, $7::uuid, $9::uuid, $11::uuid, 'OFFLINE'),
           ($6, $7::uuid, $9::uuid, $11::uuid, 'SUBDOMAIN_ONLY'),
           ($8, $10::uuid, $12::uuid, $13::uuid, 'SUBDOMAIN_ONLY')`,
        [
          HOST_A_SUB,
          HOST_A_PRIMARY,
          HOST_A_ALIAS,
          HOST_A_FROZEN,
          HOST_A_OFFLINE,
          HOST_A_UNVERIFIED_CUSTOM,
          TENANT_A,
          HOST_B_SUB,
          SITE_A,
          TENANT_B,
          REL_A_LIVE,
          SITE_B,
          REL_B_LIVE,
        ],
      )
      // 0965 trg_edge_route_status 在 INSERT 时按 tenant.site_status 覆盖，此处用 UPDATE 固定各测试路由状态与首选域名
      await tx.query(`UPDATE edge_route SET site_status = 'NORMAL' WHERE hostname IN ($1, $2)`, [HOST_A_PRIMARY, HOST_A_ALIAS])
      await tx.query(`UPDATE edge_route SET canonical_hostname = $1 WHERE hostname = $2`, [HOST_A_PRIMARY, HOST_A_ALIAS])
      await tx.query(`UPDATE edge_route SET site_status = 'FROZEN' WHERE hostname = $1`, [HOST_A_FROZEN])
      await tx.query(`UPDATE edge_route SET site_status = 'OFFLINE' WHERE hostname = $1`, [HOST_A_OFFLINE])
      await tx.query(`UPDATE edge_route SET site_status = 'SUBDOMAIN_ONLY' WHERE hostname = $1`, [HOST_A_UNVERIFIED_CUSTOM])
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('1. 最小权限入口守卫与畸形入参失败关闭：非 edge 入口抛 forbidden，非对象入参抛 invalid_input，坏域名/非 UUID 指针返回 null', async () => {
    await expect(
      readPublicInquirySiteTargetInDb(adminDb, {
        hostname: HOST_A_SUB,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })

    await expect(readPublicInquirySiteTargetInDb(edgeDb, null as never)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(readPublicInquirySiteTargetInDb(edgeDb, { hostname: HOST_A_SUB, pointer: null as never })).rejects.toMatchObject({
      code: 'invalid_input',
    })

    expect(
      await readPublicInquirySiteTargetInDb(edgeDb, {
        hostname: '   ',
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
    ).toBeNull()

    expect(
      await readPublicInquirySiteTargetInDb(edgeDb, {
        hostname: HOST_A_SUB,
        pointer: { tenantId: 'not-a-uuid', releaseId: REL_A_LIVE },
      }),
    ).toBeNull()

    expect(
      await readPublicInquirySiteTargetInDb(edgeDb, {
        hostname: HOST_A_SUB,
        pointer: { tenantId: TENANT_A, releaseId: 'rel-non-uuid' },
      }),
    ).toBeNull()
  })

  it('2. 正常已上线平台子域与首选自有域解析：规范化大小写/尾点、遵循 canonical_hostname、严格只含 4 键，且 require 版在缺失时抛 not_found', async () => {
    const subResolved = await requirePublicInquirySiteTargetInDb(edgeDb, {
      hostname: `  ${HOST_A_SUB.toUpperCase()}.  `,
      platformSiteRootDomain: 'sites.neutral-host.test',
      pointer: {
        hostname: HOST_A_SUB,
        tenantId: TENANT_A,
        releaseId: REL_A_LIVE,
        storagePrefix: PREFIX_A_LIVE,
      },
    })
    expect(Object.keys(subResolved).sort()).toEqual(['canonicalSiteUrl', 'releaseId', 'siteId', 'tenantId'])
    expect(subResolved).toEqual({
      tenantId: TENANT_A,
      siteId: SITE_A,
      releaseId: REL_A_LIVE,
      canonicalSiteUrl: `https://${HOST_A_SUB}/`,
    })

    // 别名自有域 rfq.alpha-target.example 应解析到 canonical_hostname www.alpha-target.example
    const aliasResolved = await requirePublicInquirySiteTargetInDb(edgeDb, {
      hostname: HOST_A_ALIAS,
      platformSiteRootDomain: 'sites.neutral-host.test',
      pointer: {
        tenantId: TENANT_A,
        releaseId: REL_A_LIVE,
        storagePrefix: PREFIX_A_LIVE.slice(0, -1),
      },
    })
    expect(aliasResolved).toEqual({
      tenantId: TENANT_A,
      siteId: SITE_A,
      releaseId: REL_A_LIVE,
      canonicalSiteUrl: `https://${HOST_A_PRIMARY}/`,
    })

    await expect(
      requirePublicInquirySiteTargetInDb(edgeDb, {
        hostname: 'unknown-merchant.sites.neutral-host.test',
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('3. 指针与数据库真值不一致、跨租户伪造、旧版 SUPERSEDED、冻结/下线站点与 SUBDOMAIN_ONLY 自定义域越界一律拒绝', async () => {
    // 跨租户篡改：请求 A 域名但指针声称属于 B（或反之）
    expect(
      await readPublicInquirySiteTargetInDb(edgeDb, {
        hostname: HOST_A_SUB,
        pointer: { tenantId: TENANT_B, releaseId: REL_B_LIVE },
      }),
    ).toBeNull()

    // pointer.hostname 与请求 hostname 不一致
    expect(
      await readPublicInquirySiteTargetInDb(edgeDb, {
        hostname: HOST_A_SUB,
        pointer: { hostname: HOST_B_SUB, tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
    ).toBeNull()

    // 边缘指针滞后指向已 SUPERSEDED 的旧版 REL_A_OLD
    expect(
      await readPublicInquirySiteTargetInDb(edgeDb, {
        hostname: HOST_A_SUB,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_OLD },
      }),
    ).toBeNull()

    // storagePrefix 与 site_release.storage_prefix 不匹配或跨租户前缀越界
    expect(
      await readPublicInquirySiteTargetInDb(edgeDb, {
        hostname: HOST_A_SUB,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE, storagePrefix: PREFIX_B_LIVE },
      }),
    ).toBeNull()

    // FROZEN 与 OFFLINE 站点禁止收单
    for (const blockedHost of [HOST_A_FROZEN, HOST_A_OFFLINE]) {
      expect(
        await readPublicInquirySiteTargetInDb(edgeDb, {
          hostname: blockedHost,
          pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
        }),
      ).toBeNull()
    }

    // SUBDOMAIN_ONLY 状态下，传入 platformSiteRootDomain 时拒绝非平台根域下的自定义域名收单
    expect(
      await readPublicInquirySiteTargetInDb(edgeDb, {
        hostname: HOST_A_UNVERIFIED_CUSTOM,
        platformSiteRootDomain: 'sites.neutral-host.test',
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
    ).toBeNull()
  })
})
