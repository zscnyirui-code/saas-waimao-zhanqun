// B2-09: said before publishing. A certificate on the live site whose check is waiting again (the merchant changed it)
// keeps showing there, but the next release is compiled without it.

import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Db } from '@platform/db'
import { certificateName } from '@/lib/fact-attributes'
import type { AdminSession } from './session'
import { storefrontStaticRoot } from './static-root'

export async function waitingCertificateNotices(db: Db, session: AdminSession, ui: 'en' | 'zh-CN'): Promise<{ text: string; href: string }[]> {
  const rows = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string; scheme_code: string; release_id: string }>(
      `SELECT c.id::text AS id, c.scheme_code, r.id::text AS release_id
         FROM certificate c
         JOIN site s ON s.tenant_id = c.tenant_id
         JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
        WHERE c.tenant_id = app_tenant_id() AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)
          AND EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.check_status = 'PENDING')
          AND NOT EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.check_status = 'PASSED')
          -- the rule of 1437: after a refusal it is hidden until the next pass, however often it is edited
          AND coalesce((SELECT a.metadata ->> 'status' FROM audit_log a
                         WHERE a.tenant_id = c.tenant_id AND a.target_id = c.id AND a.action = 'certificate.check'
                         ORDER BY a.created_at DESC LIMIT 1), '') <> 'FAILED'`,
    )
    return res.rows
  })
  const releaseId = rows[0]?.release_id
  if (!releaseId) return []
  const folder = path.join(storefrontStaticRoot(), 'objects', 'releases', session.tenantId, releaseId)
  const files = (await readdir(folder, { recursive: true }).catch(() => [])).filter((name) => name.endsWith('.html'))
  let marks = ''
  for (const file of files) marks += [...(await readFile(path.join(folder, file), 'utf8')).matchAll(/data-cert="([^"]*)"/g)].map((m) => m[1]).join(' ')
  return rows
    .filter((row) => marks.includes(`${row.id}:`))
    .map((row) => {
      const name = certificateName(`cert_${row.scheme_code.toLowerCase()}`) ?? row.scheme_code
      return {
        text:
          ui === 'en'
            ? `The certificate ${name} is on your live site and its check is waiting. If you publish now, it leaves the site until it is checked and you publish again.`
            : `证书 ${name} 正在线上网站展示，但还在等待核对。现在发布的话，它会从网站上撤下，核对通过后再次发布才会回来。`,
        href: '/facts',
      }
    })
}
