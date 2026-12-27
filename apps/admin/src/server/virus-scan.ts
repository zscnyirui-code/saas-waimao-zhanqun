// Uploaded bytes go past the virus scanner before they are stored. A file is marked CLEAN only when the scanner
// said so and the content checks below pass; without a scanner it stays PENDING ("not virus-scanned").
import { scanForViruses } from '@platform/adapters/clamav-scan'

/** The scanner found malware: the upload is refused and nothing is stored. */
export class InfectedUpload extends Error {
  readonly code = 'virus_found'
  readonly signature: string
  constructor(signature: string) {
    super('virus_found')
    this.signature = signature
  }
}

/** How the rescan job words a finding. Other refusals (wrong name, macros) carry their own reason. */
export const VIRUS_REASON = 'virus found: '
export const refusedByScan = (file: { scan_status: string | null; scan_reason: string | null }): boolean =>
  file.scan_status === 'REJECTED' && file.scan_reason?.startsWith(VIRUS_REASON) === true

/** Taken by everything that adds or removes a file by its content, so an upload, a logo and a deletion never overlap. */
export const CONTENT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended(app_tenant_id()::text || $1, 0))`

// Macros cannot be seen in the legacy binary Office formats, so those are never marked CLEAN.
const LEGACY_OFFICE = /\.(doc|xls|ppt)$/i
const CONTENT_START: Readonly<Record<string, string>> = {
  pdf: '25504446',
  png: '89504e47',
  jpg: 'ffd8ff',
  jpeg: 'ffd8ff',
  webp: '52494646',
  zip: '504b',
  docx: '504b0304',
  xlsx: '504b0304',
}

/** The other B1-03 refusals that can be checked from the bytes: disguised extension and Office macros. */
function contentIsAsNamed(bytes: Buffer, fileName: string): boolean {
  if (LEGACY_OFFICE.test(fileName)) return false
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  const start = CONTENT_START[ext]
  if (start) {
    // member names are stored uncompressed in a zip, so a macro project is visible without unpacking
    return (
      bytes.subarray(0, start.length / 2).toString('hex') === start &&
      !(/^(docx|xlsx)$/.test(ext) && bytes.toString('latin1').toLowerCase().includes('vbaproject.bin'))
    )
  }
  return !bytes.includes(0)
}

/** Throws InfectedUpload; otherwise the scan_status the new source file may carry. */
export async function screenUpload(bytes: Uint8Array, fileName: string): Promise<'CLEAN' | 'PENDING'> {
  const result = await scanForViruses(bytes)
  if (result.status === 'infected') throw new InfectedUpload(result.signature)
  return result.status === 'clean' && contentIsAsNamed(Buffer.from(bytes), fileName) ? 'CLEAN' : 'PENDING'
}
