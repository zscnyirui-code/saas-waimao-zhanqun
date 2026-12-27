// B1-03 content checks shared by the upload reader and the virus scan step.
// Relative and package imports only: the scan script runs under plain node.
import { UnreadableSource, zipNames } from './source-text.ts'

/** The first bytes (hex) each binary type must start with; anything else is text and must not contain a NUL. */
const FILE_HEADS: Readonly<Record<string, string>> = {
  pdf: '255044462d',
  xlsx: '504b0304',
  docx: '504b0304',
  zip: '504b0304',
  xls: 'd0cf11e0a1b11ae1',
  doc: 'd0cf11e0a1b11ae1',
  jpg: 'ffd8ff',
  jpeg: 'ffd8ff',
  png: '89504e470d0a1a0a',
  webp: '52494646',
}

const signatureOk = (bytes: Buffer, fileName: string) => {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  const head = FILE_HEADS[ext]
  if (!head) return !bytes.includes(0)
  return bytes.toString('hex', 0, head.length / 2) === head && (ext !== 'webp' || bytes.toString('latin1', 8, 12) === 'WEBP')
}

/** Why a file is refused before it is read, or null. */
export function contentRefusal(bytes: Buffer, fileName: string): UnreadableSource | null {
  const wrong = new UnreadableSource('WRONG_FORMAT', 'the content does not match the file extension')
  if (!signatureOk(bytes, fileName)) return wrong
  if (!/\.docx$/i.test(fileName)) return null
  try {
    const names = zipNames(bytes)
    if (names.some((name) => name.toLowerCase().endsWith('vbaproject.bin'))) return new UnreadableSource('MACRO', 'the file contains macros')
    // an Excel package has [Content_Types].xml too; only a Word one has word/ parts
    return names.includes('[Content_Types].xml') && names.some((name) => name.startsWith('word/')) ? null : wrong
  } catch (error) {
    if (error instanceof UnreadableSource) return error
    throw error
  }
}
