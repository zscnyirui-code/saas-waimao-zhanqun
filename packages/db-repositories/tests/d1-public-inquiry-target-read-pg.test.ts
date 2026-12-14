// D1-PUBLIC-INQUIRY-TARGET-READ-PG 独立验收测试（J2-03 TDD 先行锁定）：
// 在全量迁移 PGlite 隔离库中核验公开询盘请求的内部只读站点归属解析（resolvePublicInquiryTargetInDb）：
// 1. 仅允许最小权限 edge 入口（db.roles === ['app_public']），在原有公开事务内核实 edge_route 与同租户同站点 LIVE site_release，零写库、不触碰 inquiry；
// 2. 双站隔离：已认证主域（NORMAL + canonical_hostname IS NULL）与平台子域（SUBDOMAIN_ONLY）各自精确返回 { tenantId, siteId } 最小内部归属；
// 3. 失配与防猜测：未知路由、跨租户指针失配、已替代旧版本或未上线候选版本、存储前缀失配、301 跳转辅域别名、空版本路由、未规范化主机名及夹带请求正文字段一律拒绝；
// 4. 冻结、下线与无法验证失败关闭：FROZEN / OFFLINE 路由一律拒绝，恢复可服务状态后可正常核实；驱动异常时失败关闭不猜测。

import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repositories from '@platform/db-repositories'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

interface TrustedPointer {
  readonly tenantId: string
  readonly releaseId: string
  readonly hostname?: string
  readonly storagePrefix?: string
}

interface ResolveInput {
  readonly hostname: string
  readonly pointer: TrustedPointer
}

interface VerifiedTarget {
  readonly tenantId: string
  readonly siteId: string
}

type ResolveTargetFn = (db: Db, input: ResolveInput) => Promise<VerifiedTarget>

function loadResolveFn(): ResolveTargetFn {
  const fn = (repositories as unknown as { resolvePublicInquiryTargetInDb?: ResolveTargetFn }).resolvePublicInquiryTargetInDb
  if (typeof fn !== 'function') {
    throw new Error('Missing public repository export resolvePublicInquiryTargetInDb')
  }
  return fn
}

const uid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_A = uid('d17a0001', 1)
const TENANT_B = uid('d17b0002', 2)
const TENANT_C = uid('d17c0003', 3)

const USER_A = uid('d17a1111', 1)
const USER_B = uid('d17b1111', 2)
const USER_C = uid('d17c1111', 3)

const SITE_A = uid('d17a3333', 1)
const SITE_B = uid('d17b3333', 2)
const SITE_C = uid('d17c3333', 3)

const REL_A_SUPERSEDED = uid('d17a9999', 1)
const REL_A_LIVE = uid('d17a9999', 2)
const REL_A_READY = uid('d17a9999', 3)
const REL_B_LIVE = uid('d17b9999', 1)

const QA_A_1 = uid('d17aaaaa', 1)
const QA_A_2 = uid('d17aaaaa', 2)
const QA_A_3 = uid('d17aaaaa', 3)
const QA_B_1 = uid('d17baaaa', 1)

const DOM_A_PRIMARY = uid('d17adddd', 1)
const DOM_A_REDIRECT = uid('d17adddd', 2)

const HOST_A_PRIMARY = 'www.alpha-valve.example'
const HOST_A_REDIRECT = 'alpha-valve.example'
const HOST_A_SUBDOMAIN = 'alpha-valve.sites.test'
const HOST_B_SUBDOMAIN = 'beta-lighting.sites.test'
const HOST_C_UNPUBLISHED = 'gamma-draft.sites.test'

const PREFIX_A_LIVE = `releases/${TENANT_A}/${REL_A_LIVE}/`
const PREFIX_B_LIVE = `releases/${TENANT_B}/${REL_B_LIVE}/`

let fx: TestDb
let edge: Db
let adminEntryDb: Db

async function expectAppErrorCode(promise: Promise<unknown>, allowedCodes: readonly string[]): Promise<AppError> {
  try {
    await promise
    throw new Error(`Expected AppError(${allowedCodes.join('|')}), but promise resolved`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(allowedCodes).toContain(appErr.code)
    return appErr
  }
}

beforeAll(async () => {
  const files = loadMigrations()
  expect(files.some((f) => f.name === '0460_c7_edge_route.sql')).toBe(true)
  expect(files.some((f) => f.name === '0500_d1_inquiry_intake.sql')).toBe(true)
  fx = await createTestDb({ files, cache: false })
  edge = createEntryDb(fx.appDriver, 'edge')
  adminEntryDb = createEntryDb(fx.appDriver, 'admin')

  await fx.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${TENANT_A}', 'd1-target-alpha', 'Synthetic Alpha Valve Co.', '合成甲阀门', 'VN', 'machinery', '1.0'),
      ('${TENANT_B}', 'd1-target-beta', 'Synthetic Beta Lighting Co.', '合成乙照明', 'MY', 'lighting', '1.0'),
      ('${TENANT_C}', 'd1-target-gamma', 'Synthetic Gamma Draft Co.', '合成丙草稿', 'VN', 'lighting', '1.0');

    INSERT INTO user_account (id, email, display_name) VALUES
      ('${USER_A}', 'owner.alpha@example.invalid', 'Alpha Owner'),
      ('${USER_B}', 'owner.beta@example.invalid', 'Beta Owner'),
      ('${USER_C}', 'owner.gamma@example.invalid', 'Gamma Owner');

    INSERT INTO membership (tenant_id, user_id, role) VALUES
      ('${TENANT_A}', '${USER_A}', 'OWNER'),
      ('${TENANT_B}', '${USER_B}', 'OWNER'),
      ('${TENANT_C}', '${USER_C}', 'OWNER');

    INSERT INTO site (id, tenant_id) VALUES
      ('${SITE_A}', '${TENANT_A}'),
      ('${SITE_B}', '${TENANT_B}'),
      ('${SITE_C}', '${TENANT_C}');

    INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by) VALUES
      ('${REL_A_SUPERSEDED}', '${TENANT_A}', '${SITE_A}', '{"schemaVersion":1}', '[]', '${USER_A}'),
      ('${REL_A_LIVE}', '${TENANT_A}', '${SITE_A}', '{"schemaVersion":1}', '[]', '${USER_A}'),
      ('${REL_A_READY}', '${TENANT_A}', '${SITE_A}', '{"schemaVersion":1}', '[]', '${USER_A}'),
      ('${REL_B_LIVE}', '${TENANT_B}', '${SITE_B}', '{"schemaVersion":1}', '[]', '${USER_B}');

    INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES
      ('${QA_A_1}', '${TENANT_A}', '${REL_A_SUPERSEDED}', 'qa@1'),
      ('${QA_A_2}', '${TENANT_A}', '${REL_A_LIVE}', 'qa@1'),
      ('${QA_A_3}', '${TENANT_A}', '${REL_A_READY}', 'qa@1'),
      ('${QA_B_1}', '${TENANT_B}', '${REL_B_LIVE}', 'qa@1');

    UPDATE qa_report SET status = 'PASSED', finished_at = now()
      WHERE id IN ('${QA_A_1}', '${QA_A_2}', '${QA_A_3}', '${QA_B_1}');

    UPDATE site_release
       SET qa_report_id = r.id,
           status = 'READY',
           storage_prefix = 'releases/' || site_release.tenant_id || '/' || site_release.id || '/',
           content_hash = repeat('a', 64)
      FROM qa_report r
     WHERE r.release_id = site_release.id;

    -- 先让 A 的 V1 上线再被 V2 替代，B 的 V1 直接上线；A 的 V3 停在 READY 候选态
    UPDATE site_release SET status = 'LIVE', published_at = now()
      WHERE id IN ('${REL_A_SUPERSEDED}', '${REL_B_LIVE}');
    UPDATE site_release SET status = 'SUPERSEDED'
      WHERE id = '${REL_A_SUPERSEDED}';
    UPDATE site_release SET status = 'LIVE', published_at = now()
      WHERE id = '${REL_A_LIVE}';

    UPDATE site SET current_release_id = '${REL_A_LIVE}' WHERE id = '${SITE_A}';
    UPDATE site SET current_release_id = '${REL_B_LIVE}' WHERE id = '${SITE_B}';
    RESET ROLE;

    -- 将租户 A 升为 T1 + NORMAL 以绑定自有主域与辅域；租户 B 保持 T0 + SUBDOMAIN_ONLY
    ALTER TABLE tenant DISABLE TRIGGER USER;
    SET ROLE app_platform;
    UPDATE tenant
       SET trust_level = 'T1',
           kyc_verified_at = now(),
           free_limit_custom_domains = 4,
           site_status = 'NORMAL'
     WHERE id = '${TENANT_A}';
    RESET ROLE;
    ALTER TABLE tenant ENABLE TRIGGER USER;

    SET ROLE app_platform;
    INSERT INTO site_domain (id, tenant_id, site_id, hostname, is_primary) VALUES
      ('${DOM_A_PRIMARY}', '${TENANT_A}', '${SITE_A}', '${HOST_A_PRIMARY}', true),
      ('${DOM_A_REDIRECT}', '${TENANT_A}', '${SITE_A}', '${HOST_A_REDIRECT}', false);
    UPDATE site_domain
       SET status = 'ACTIVE', ownership_verified_at = now()
     WHERE id IN ('${DOM_A_PRIMARY}', '${DOM_A_REDIRECT}');

    INSERT INTO edge_route (hostname, tenant_id, site_id, domain_id, release_id, site_status, canonical_hostname) VALUES
      ('${HOST_A_PRIMARY}', '${TENANT_A}', '${SITE_A}', '${DOM_A_PRIMARY}', '${REL_A_LIVE}', 'NORMAL', NULL),
      ('${HOST_A_REDIRECT}', '${TENANT_A}', '${SITE_A}', '${DOM_A_REDIRECT}', '${REL_A_LIVE}', 'NORMAL', '${HOST_A_PRIMARY}'),
      ('${HOST_A_SUBDOMAIN}', '${TENANT_A}', '${SITE_A}', NULL, '${REL_A_LIVE}', 'NORMAL', '${HOST_A_PRIMARY}'),
      ('${HOST_B_SUBDOMAIN}', '${TENANT_B}', '${SITE_B}', NULL, '${REL_B_LIVE}', 'SUBDOMAIN_ONLY', NULL),
      ('${HOST_C_UNPUBLISHED}', '${TENANT_C}', '${SITE_C}', NULL, NULL, 'SUBDOMAIN_ONLY', NULL);
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await fx?.close()
})

describe('D1-PUBLIC-INQUIRY-TARGET-READ-PG: 公开询盘请求的可信已发布站点只读归属校验', () => {
  it('1. 最小权限控制与入口边界：仅接受 app_public edge 入口，原有授权无 inquiry SELECT 且核实过程零写库', async () => {
    const privs = await edge.asPublic({ tenantId: TENANT_A }, (tx) =>
      tx.query(`
        SELECT current_user::text AS role,
               has_column_privilege(current_user, 'edge_route', 'site_id', 'SELECT') AS can_read_route,
               has_column_privilege(current_user, 'site_release', 'site_id', 'SELECT') AS can_read_release,
               has_table_privilege(current_user, 'inquiry', 'SELECT') AS can_read_inquiry,
               has_table_privilege(current_user, 'site', 'SELECT') AS can_read_site
      `),
    )
    expect(privs.rows).toStrictEqual([
      {
        role: 'app_public',
        can_read_route: true,
        can_read_release: true,
        can_read_inquiry: false,
        can_read_site: false,
      },
    ])

    const resolveTarget = loadResolveFn()
    await expectAppErrorCode(
      resolveTarget(adminEntryDb, {
        hostname: HOST_A_PRIMARY,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
      ['forbidden'],
    )
  })

  it('2. 双站有效路由隔离：NORMAL 首选自有主域与 T0 SUBDOMAIN_ONLY 平台子域各自精确返回最小 { tenantId, siteId } 归属', async () => {
    const resolveTarget = loadResolveFn()
    const spy = vi.spyOn(edge, 'asPublic')
    try {
      const targetA = await resolveTarget(edge, {
        hostname: HOST_A_PRIMARY,
        pointer: {
          hostname: HOST_A_PRIMARY,
          tenantId: TENANT_A,
          releaseId: REL_A_LIVE,
          storagePrefix: PREFIX_A_LIVE,
        },
      })
      expect(targetA).toStrictEqual({ tenantId: TENANT_A, siteId: SITE_A })
      expect(Object.keys(targetA).sort()).toStrictEqual(['siteId', 'tenantId'])

      const targetB = await resolveTarget(edge, {
        hostname: HOST_B_SUBDOMAIN,
        pointer: {
          hostname: HOST_B_SUBDOMAIN,
          tenantId: TENANT_B,
          releaseId: REL_B_LIVE,
          storagePrefix: PREFIX_B_LIVE.replace(/\/$/, ''),
        },
      })
      expect(targetB).toStrictEqual({ tenantId: TENANT_B, siteId: SITE_B })
      expect(Object.keys(targetB).sort()).toStrictEqual(['siteId', 'tenantId'])
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }

    // 确认只读过程未向 inquiry 写入任何记录
    const inquiryCount = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM inquiry')
      return res.rows[0]?.n ?? -1
    })
    expect(inquiryCount).toBe(0)
  })

  it('3. 失配与防猜测拒绝：未知路由、跨租户指针、已替代/未上线版本、前缀失配、301 辅域跳转路由、空版本路由及夹带正文字段均拒绝', async () => {
    const resolveTarget = loadResolveFn()

    // 缺失路由
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: 'missing-host.sites.test',
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
      ['not_found', 'forbidden'],
    )

    // 跨租户指针失配（主机名属 A，指针声明 B）
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_A_PRIMARY,
        pointer: { tenantId: TENANT_B, releaseId: REL_B_LIVE },
      }),
      ['forbidden', 'not_found'],
    )

    // 同租户但指向已 SUPERSEDED 旧版本
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_A_PRIMARY,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_SUPERSEDED },
      }),
      ['forbidden', 'conflict'],
    )

    // 同租户但指向尚未上线的 READY 候选版本
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_A_PRIMARY,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_READY },
      }),
      ['forbidden', 'conflict'],
    )

    // 存储前缀与数据库 LIVE 版本不一致
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_A_PRIMARY,
        pointer: {
          tenantId: TENANT_A,
          releaseId: REL_A_LIVE,
          storagePrefix: `releases/${TENANT_A}/${REL_A_SUPERSEDED}/`,
        },
      }),
      ['forbidden', 'conflict'],
    )

    // pointer.hostname 与传入规范化主机名不一致
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_A_PRIMARY,
        pointer: {
          hostname: HOST_B_SUBDOMAIN,
          tenantId: TENANT_A,
          releaseId: REL_A_LIVE,
        },
      }),
      ['forbidden', 'invalid_input'],
    )

    // NORMAL 态下设置了 canonical_hostname 的 301 重定向辅域 / 平台子域，不直接承载站点服务
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_A_REDIRECT,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
      ['forbidden'],
    )
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_A_SUBDOMAIN,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
      }),
      ['forbidden'],
    )

    // 尚未发布任何版本的空路由（release_id IS NULL）
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_C_UNPUBLISHED,
        pointer: { tenantId: TENANT_C, releaseId: REL_B_LIVE },
      }),
      ['forbidden', 'not_found'],
    )

    // 未规范化主机名（含大写、端口或 URL 协议）不猜测修正，直接拒绝
    for (const unnormalized of ['WWW.alpha-valve.example', 'www.alpha-valve.example:443', 'https://www.alpha-valve.example']) {
      await expectAppErrorCode(
        resolveTarget(edge, {
          hostname: unnormalized,
          pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
        }),
        ['invalid_input'],
      )
    }

    // 夹带请求正文或客户端自报 siteId 字段一律按 invalid_input 拒绝
    await expectAppErrorCode(
      resolveTarget(edge, {
        hostname: HOST_A_PRIMARY,
        pointer: { tenantId: TENANT_A, releaseId: REL_A_LIVE },
        siteId: SITE_B,
        buyerEmail: 'spoof@example.invalid',
      } as unknown as ResolveInput),
      ['invalid_input'],
    )
  })

  it('4. 冻结、下线与无法验证失败关闭：FROZEN 与 OFFLINE 立即拒绝，恢复后可重验通过；查询异常失败关闭', async () => {
    const resolveTarget = loadResolveFn()

    // 冻结租户 B（0965 触发器自动同步 edge_route.site_status = FROZEN）
    await fx.admin.exec(`
      SET ROLE app_platform;
      RESET app.staff_id;
      UPDATE tenant SET site_status = 'FROZEN' WHERE id = '${TENANT_B}';
      RESET ROLE;
    `)
    try {
      await expectAppErrorCode(
        resolveTarget(edge, {
          hostname: HOST_B_SUBDOMAIN,
          pointer: { tenantId: TENANT_B, releaseId: REL_B_LIVE },
        }),
        ['forbidden'],
      )

      // 切为 OFFLINE 同样拒绝
      await fx.admin.exec(`
        SET ROLE app_platform;
        RESET app.staff_id;
        UPDATE tenant SET site_status = 'OFFLINE' WHERE id = '${TENANT_B}';
        RESET ROLE;
      `)
      await expectAppErrorCode(
        resolveTarget(edge, {
          hostname: HOST_B_SUBDOMAIN,
          pointer: { tenantId: TENANT_B, releaseId: REL_B_LIVE },
        }),
        ['forbidden'],
      )
    } finally {
      await fx.admin.exec(`
        SET ROLE app_platform;
        RESET app.staff_id;
        UPDATE tenant SET site_status = 'SUBDOMAIN_ONLY' WHERE id = '${TENANT_B}';
        RESET ROLE;
      `)
    }

    // 恢复 SUBDOMAIN_ONLY 后重新核验通过
    const recovered = await resolveTarget(edge, {
      hostname: HOST_B_SUBDOMAIN,
      pointer: { tenantId: TENANT_B, releaseId: REL_B_LIVE },
    })
    expect(recovered).toStrictEqual({ tenantId: TENANT_B, siteId: SITE_B })

    // 数据库无法验证时失败关闭，绝不按指针回退猜测归属
    const brokenEdgeDb: Db = {
      ...edge,
      roles: ['app_public'],
      asPublic: async () => {
        throw new Error('synthetic driver connection failure')
      },
    }
    await expect(
      resolveTarget(brokenEdgeDb, {
        hostname: HOST_B_SUBDOMAIN,
        pointer: { tenantId: TENANT_B, releaseId: REL_B_LIVE },
      }),
    ).rejects.toBeInstanceOf(AppError)
  })
})
