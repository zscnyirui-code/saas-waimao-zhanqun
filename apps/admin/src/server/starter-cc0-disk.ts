// Server-only disk reader for bundled CC0-1.0 B2B WebP starter photos in apps/admin/public/starter-media/cc0/.
// Keeps apps/renderer/src/starter-cc0-media.ts 100% browser-safe and free of inline base64 strings.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type StarterCc0MediaItem, starterCc0ById } from '@platform/renderer/example-content'

const STARTER_CC0_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/starter-media/cc0')

export async function readStarterCc0Bytes(assetId: string): Promise<{ readonly item: StarterCc0MediaItem; readonly bytes: Uint8Array } | null> {
  const item = starterCc0ById(assetId)
  if (!item) return null
  const target = path.resolve(STARTER_CC0_DIR, item.file)
  if (path.dirname(target) !== STARTER_CC0_DIR) return null
  try {
    const buf = await readFile(target)
    return buf.byteLength > 0 ? { item, bytes: new Uint8Array(buf) } : null
  } catch {
    return null
  }
}
