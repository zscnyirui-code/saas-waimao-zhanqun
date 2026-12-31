// Server-only disk reader for bundled CC0-1.0 B2B WebP starter photos in apps/admin/public/starter-media/cc0/.
// Keeps apps/renderer/src/starter-cc0-media.ts 100% browser-safe and free of inline base64 strings.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'
import { type StarterCc0MediaItem, starterCc0ById } from '@platform/renderer/example-content'

// Beside this file in the source tree, and under the folder the server runs in (the app's own, or the repository's):
// a bundled server build need not keep import.meta.url pointing at the source.
const folders = (): string[] => [
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/starter-media/cc0'),
  path.join(/* turbopackIgnore: true */ process.cwd(), 'public/starter-media/cc0'),
  path.join(/* turbopackIgnore: true */ process.cwd(), 'apps/admin/public/starter-media/cc0'),
]

/** null only for a picture that is not a starter photo. A listed file that cannot be read, or is empty, is an error. */
export async function readStarterCc0Bytes(assetId: string): Promise<{ readonly item: StarterCc0MediaItem; readonly bytes: Uint8Array } | null> {
  const item = starterCc0ById(assetId)
  if (!item) return null
  let missing: unknown
  for (const folder of folders()) {
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await readFile(path.join(folder, item.file)))
    } catch (error) {
      missing = error
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      break
    }
    if (bytes.byteLength > 0) return { item, bytes }
    missing = new Error('the file is empty')
    break
  }
  const failure = new AppError('internal', `starter photo file ${item.file} could not be read`)
  failure.cause = missing
  throw failure
}
