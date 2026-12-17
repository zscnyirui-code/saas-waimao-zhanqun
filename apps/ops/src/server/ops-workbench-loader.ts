// 运营台服务端页面真库数据装配器：
// - 当未配置 DATABASE_URL（如纯静态离线单测或构建阶段）时，不读取 Cookie、不触发伪造数据，诚实返回 { connected: false }；
// - 当已配置 DATABASE_URL 且存在有效 UUID 平台员工会话时，经 DB_ENTRY=ops（app_platform / app_auth）读取真实租户、页脚举报、不可篡改审计与 O14 员工目录。

import type { OpsSectionSlug } from '@/components/ops-nav'
import type { OpsLiveSectionData, OpsLiveTenantDetailData } from '@/components/workbench/ops-live-client'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import {
  getOpsTenantDetailFromDb,
  isValidOpsUuid,
  listOpsAbuseReportsFromDb,
  listOpsAuditLogsFromDb,
  listOpsTenantsFromDb,
  verifyOpsPlatformStaffInDb,
} from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { listOpsStaffDirectoryInDb } from '../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

export async function loadOpsLiveSectionData(section: OpsSectionSlug): Promise<OpsLiveSectionData> {
  if (!hasConfiguredOpsDatabase()) {
    return { connected: false }
  }

  try {
    const cookieSession = await currentOpsCookieSession()
    if (!cookieSession || !isValidOpsUuid(cookieSession.staffId)) {
      return { connected: false }
    }

    const db = await getOpsDb()
    const staff = await verifyOpsPlatformStaffInDb(db, {
      staffId: cookieSession.staffId,
      email: cookieSession.email,
      reason: `运营台页面加载:${section}`,
    })

    if (section === 'overview') {
      const [tenants, reports] = await Promise.all([
        listOpsTenantsFromDb(db, { staffId: staff.staffId, limit: 50 }),
        listOpsAbuseReportsFromDb(db, { staffId: staff.staffId, limit: 25 }),
      ])
      return { connected: true, staff, tenants, reports }
    }

    if (section === 'tenants') {
      const tenants = await listOpsTenantsFromDb(db, { staffId: staff.staffId, limit: 100 })
      return { connected: true, staff, tenants }
    }

    if (section === 'trust-safety') {
      const reports = await listOpsAbuseReportsFromDb(db, { staffId: staff.staffId, limit: 100 })
      return { connected: true, staff, reports }
    }

    if (section === 'audit') {
      const auditLogs = await listOpsAuditLogsFromDb(db, { staffId: staff.staffId, limit: 100 })
      return { connected: true, staff, auditLogs }
    }

    if (section === 'staff') {
      const staffDirectory = await listOpsStaffDirectoryInDb(db, { staffId: staff.staffId, limit: 100 })
      return { connected: true, staff, staffDirectory }
    }

    return { connected: true, staff }
  } catch {
    return { connected: false }
  }
}

export async function loadOpsLiveTenantDetailData(tenantId: string): Promise<OpsLiveTenantDetailData> {
  if (!hasConfiguredOpsDatabase() || !isValidOpsUuid(tenantId)) {
    return { connected: false }
  }

  try {
    const cookieSession = await currentOpsCookieSession()
    if (!cookieSession || !isValidOpsUuid(cookieSession.staffId)) {
      return { connected: false }
    }

    const db = await getOpsDb()
    const staff = await verifyOpsPlatformStaffInDb(db, {
      staffId: cookieSession.staffId,
      email: cookieSession.email,
      reason: '运营台租户360详情服务端加载',
    })
    const detail = await getOpsTenantDetailFromDb(db, {
      staffId: staff.staffId,
      tenantId,
      reason: '运营台页面读取租户360脱敏概览',
    })

    return { connected: true, staff, detail }
  } catch {
    return { connected: false }
  }
}
