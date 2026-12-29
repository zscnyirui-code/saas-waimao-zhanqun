// Removes the stored bytes of deleted records, leaving every object another record still names.
import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { Db } from '@platform/db'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { CONTENT_LOCK_SQL } from '@/server/virus-scan'

export async function removeUnnamedObjects(db: Db, session: AdminSession, digests: readonly string[], keys: ReadonlySet<string>): Promise<void> {
  const root = getDefaultStorefrontPublishBundle()?.staticRootDir
  if (!root || keys.size === 0) return
  const objects = path.resolve(root, 'objects')
  await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    // an upload of the same bytes writes under this lock too, so it cannot lose its file here
    for (const digest of [...digests].sort()) await tx.query(CONTENT_LOCK_SQL, [digest])
    const named = await tx.query<{ storage_key: string }>(
      `SELECT storage_key FROM source_file WHERE tenant_id = app_tenant_id() AND storage_key = ANY($1::text[])
       UNION SELECT storage_key FROM asset WHERE tenant_id = app_tenant_id() AND storage_key = ANY($1::text[])
       UNION SELECT storage_key FROM asset_rendition WHERE tenant_id = app_tenant_id() AND storage_key = ANY($1::text[])`,
      [[...keys]],
    )
    const kept = new Set(named.rows.map((r) => r.storage_key))
    for (const key of keys) {
      const file = path.resolve(objects, ...key.split('/').filter(Boolean))
      if (kept.has(key) || !file.startsWith(objects + path.sep)) continue
      await Promise.all([rm(file, { force: true }), rm(`${file}.__meta__.json`, { force: true })])
    }
  })
}
