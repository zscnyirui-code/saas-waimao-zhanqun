import { isAppError } from '@platform/core'
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { resolveOpsTenantIdentifierInDb } from '@/server/ops-tenant-short-ref'
import { loadOpsTenantWallets } from '@/server/ops-tenant-wallets'
import { listOpsTenantsFromDb } from '../../../../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台接口读取租户列表')
    if (auth instanceof Response) return auth

    const url = new URL(request.url)
    const limitParam = url.searchParams.get('limit')
    const limit = limitParam ? Number(limitParam) : undefined

    const rawSearch = (url.searchParams.get('search') ?? url.searchParams.get('q') ?? '').trim()
    let scopedTenantIds = auth.qaTenantIds
    let effectiveSearch: string | undefined = rawSearch || undefined

    if (/^TNT-[A-Z0-9-]{4,20}$/i.test(rawSearch)) {
      try {
        const resolvedUuid = await resolveOpsTenantIdentifierInDb(auth.db, {
          staffId: auth.staff.staffId,
          rawIdentifier: rawSearch,
          reason: '运营台租户目录按脱敏短码检索',
          qaTenantIds: auth.qaTenantIds,
        })
        scopedTenantIds = [resolvedUuid]
        effectiveSearch = undefined
      } catch (err) {
        if (isAppError(err) && err.code === 'not_found') {
          return opsJsonOk({ tenants: [] })
        }
        throw err
      }
    }

    // The directory's "Site frozen" choice is a site state, not an account state
    const status = url.searchParams.get('status') ?? undefined
    const frozen = status === 'FROZEN'
    const tenants = await listOpsTenantsFromDb(auth.db, {
      staffId: auth.staff.staffId,
      tenantIds: scopedTenantIds,
      search: effectiveSearch,
      status: frozen ? undefined : status,
      siteStatus: frozen ? status : (url.searchParams.get('siteStatus') ?? undefined),
      trustLevel: url.searchParams.get('trustLevel') ?? url.searchParams.get('tier') ?? undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    })

    const wallets = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台租户目录读取钱包余额' }, (tx) =>
      loadOpsTenantWallets(
        tx,
        tenants.map((t) => t.tenantId),
      ),
    )

    return opsJsonOk({ tenants: tenants.map((t) => ({ ...t, wallets: wallets.has(t.tenantId) ? [wallets.get(t.tenantId)] : [] })) })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
