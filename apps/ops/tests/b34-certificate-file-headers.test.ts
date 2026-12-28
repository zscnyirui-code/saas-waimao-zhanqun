// The merchant's file shown in the browser (view=1) runs nothing: a photo is sandboxed. A PDF is not, because Chrome
// does not open one in a sandboxed document.
import { describe, expect, it, vi } from 'vitest'

const file = vi.hoisted(() => ({ name: 'certificate.png' }))
vi.mock('@/server/ops-api-http', () => ({
  requireOpsApiStaff: async () => ({ db: null, staff: { staffId: 'staff', staffRole: 'ADMIN' } }),
  opsJsonFailure: () => new Response(null, { status: 403 }),
  mapOpsRouteError: (error: unknown) => {
    throw error
  },
}))
vi.mock('@/server/ops-write', () => ({ OPS_WRITER_ROLES: new Set(['ADMIN']) }))
vi.mock('@/server/ops-certificate-checks', () => ({ openCertificateFileInDb: async () => ({ bytes: Buffer.from('x'), fileName: file.name }) }))

import { GET } from '@/app/api/ops/certificate-checks/[ref]/file/route'

const open = (query: string) => GET(new Request(`https://ops.test/x?${query}`), { params: Promise.resolve({ ref: 'a' }) })

describe('headers of a certificate file', () => {
  it('sandboxes a photo shown in place and leaves a PDF and a download as they are', async () => {
    expect((await open('view=1')).headers.get('content-security-policy')).toBe('sandbox')
    expect((await open('')).headers.get('content-security-policy')).toBeNull()
    file.name = 'certificate.pdf'
    expect((await open('view=1')).headers.get('content-security-policy')).toBeNull()
  })
})
