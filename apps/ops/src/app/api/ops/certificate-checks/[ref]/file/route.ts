// GET /api/ops/certificate-checks/:ref/file?which=certificate|authorization: the merchant's file, audited.
import { mapOpsRouteError, opsJsonFailure, requireOpsApiStaff } from '@/server/ops-api-http'
import { openCertificateFileInDb } from '@/server/ops-certificate-checks'
import { OPS_WRITER_ROLES } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { readonly params: Promise<{ readonly ref: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台打开商户的证书文件')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds || !OPS_WRITER_ROLES.has(auth.staff.staffRole)) return opsJsonFailure('forbidden')
    const { ref } = await context.params
    const which = new URL(request.url).searchParams.get('which') === 'authorization' ? 'authorization' : 'certificate'
    const file = await openCertificateFileInDb(auth.db, { staffId: auth.staff.staffId, ref, which })
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${file.fileName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
