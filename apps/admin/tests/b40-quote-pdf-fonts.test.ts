// Batch 40: the PDF carries the letters it uses, so a reader without a Chinese font still shows them.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderTextPdf } from '@/server/quote-pdf'

const LINES = [
  { text: 'Seller: Northgate Lighting (北门(深圳)灯饰有限公司)', size: 14 },
  { text: '品名与规格：户外投光灯 100W，单价 USD 18.50（含税）' },
  { text: 'Buyer: Công ty Đèn Biển / ООО Свет, “CE” – 5 € …' },
  { text: 'Unknown: 🙂 ไทย' },
]

/** What the two embedded fonts and Helvetica draw, read back from the uncompressed page streams. */
function drawn(raw: string): string {
  let out = ''
  for (const part of raw.matchAll(/\(((?:\\.|[^\\)])*)\) Tj|<([0-9A-F]+)> Tj/g))
    out +=
      part[1] !== undefined
        ? part[1].replace(/\\(.)/g, '$1')
        : Buffer.from(part[2] ?? '', 'hex')
            .swap16()
            .toString('utf16le')
  return out
}

const hasPoppler = (() => {
  try {
    execFileSync('pdffonts', ['-v'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

describe('b40 PDF fonts', () => {
  const bytes = Buffer.from(renderTextPdf(LINES))
  const raw = bytes.toString('latin1')

  it('embeds only the characters used and names no font the reader must have', () => {
    expect(raw).not.toContain('STSong')
    expect(raw.match(/\/FontFile2 /g)).toHaveLength(2)
    expect(raw.match(/\/BaseFont \/[A-Z]{6}\+/g)?.length).toBeGreaterThanOrEqual(2)
    expect(raw).toContain('/ToUnicode')
    // the whole Chinese font is 4 MB
    expect(bytes.length).toBeLessThan(150_000)
  })

  it('shows a replacement for a character no font here has', () => {
    const text = drawn(raw)
    expect(text).toContain('北门(深圳)灯饰有限公司')
    expect(text).not.toContain('🙂')
    expect(text).toContain('Unknown: � ���')
  })

  it.runIf(hasPoppler)('poppler finds every font inside the file and reads the text back', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'b40-pdf-'))
    const file = path.join(dir, 'a.pdf')
    writeFileSync(file, bytes)
    const fonts = execFileSync('pdffonts', [file], { encoding: 'utf8' })
    const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' })
    rmSync(dir, { recursive: true })
    for (const row of fonts.split('\n').filter((l) => l.includes('TrueType'))) expect(row).toMatch(/Identity-H\s+yes yes yes/)
    for (const words of ['北门(深圳)灯饰有限公司', '户外投光灯', 'Công ty Đèn Biển', 'ООО Свет', '“CE” – 5 € …']) expect(text).toContain(words)
  })
})
