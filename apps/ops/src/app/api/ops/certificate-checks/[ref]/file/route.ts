// GET /api/ops/certificate-checks/:ref/file?which=certificate|authorization[&view=1]: the merchant's file, audited.
// Downloaded, or with view=1 shown in the browser when it is a PDF or a photo.
import { mapOpsRouteError, opsJsonFailure, requireOpsApiStaff } from '@/server/ops-api-http'
import { openCertificateFileInDb } from '@/server/ops-certificate-checks'
import { OPS_WRITER_ROLES } from '@/server/ops-write'

export const dynamic = 'force-dynamic'

/** What a browser may show in place; anything else is only ever downloaded. */
const SHOWN_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

export async function GET(request: Request, context: { readonly params: Promise<{ readonly ref: string }> }): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台打开商户的证书文件')
    if (auth instanceof Response) return auth
    if (auth.qaTenantIds || !OPS_WRITER_ROLES.has(auth.staff.staffRole)) return opsJsonFailure('forbidden')
    const { ref } = await context.params
    const query = new URL(request.url).searchParams
    const which = query.get('which') === 'authorization' ? 'authorization' : 'certificate'
    const file = await openCertificateFileInDb(auth.db, { staffId: auth.staff.staffId, ref, which })
    const shown = query.get('view') === '1' ? SHOWN_TYPES[file.fileName.slice(file.fileName.lastIndexOf('.') + 1).toLowerCase()] : undefined
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        'Content-Type': shown ?? 'application/octet-stream',
        'Content-Disposition': `${shown ? 'inline' : 'attachment'}; filename="${file.fileName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        // Chrome opens no PDF in a sandboxed document, so only photos get it
        ...(shown && shown !== 'application/pdf' ? { 'Content-Security-Policy': 'sandbox' } : {}),
      },
    })
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
