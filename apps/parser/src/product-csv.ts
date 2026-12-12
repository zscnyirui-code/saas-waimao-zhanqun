import { AppError } from '@platform/core'
import { MAX_DOC_BYTES } from './types.ts'

interface CsvRecord {
  line: number
  cells: string[]
}

/** Keep physical lines for provenance, including newlines within quoted cells. */
function* records(text: string): Generator<CsvRecord> {
  let pos = text.startsWith('\uFEFF') ? 1 : 0
  let line = 1
  const newlineWidth = () => (text.startsWith('\r\n', pos) ? 2 : 1)
  const delimiter = /[",\r\n]/g
  while (pos < text.length) {
    const firstLine = line
    const recordStart = pos
    const cells: string[] = []
    for (;;) {
      let value: string
      if (text[pos] === '"') {
        const start = ++pos
        while (pos < text.length) {
          const char = text[pos]
          if (char === '"') {
            if (text[pos + 1] !== '"') break
            pos += 2
          } else if (char === '\r' || char === '\n') {
            pos += newlineWidth()
            line++
          } else {
            pos++
          }
        }
        if (pos === text.length) throw new AppError('invalid_input', `Unclosed CSV quote at row ${firstLine}`)
        value = text.slice(start, pos).replaceAll('""', '"')
        pos++
      } else {
        const start = pos
        delimiter.lastIndex = pos
        pos = delimiter.exec(text)?.index ?? text.length
        value = text.slice(start, pos)
      }
      cells.push(value)
      if (text[pos] === ',') {
        pos++
        continue
      }
      if (pos < text.length && text[pos] !== '\r' && text[pos] !== '\n') {
        throw new AppError('invalid_input', `Unexpected character in CSV at row ${line}`)
      }
      const blankLine = cells.length === 1 && text[recordStart] !== '"' && value.trim() === ''
      if (pos < text.length) {
        pos += newlineWidth()
        line++
      }
      if (!blankLine) yield { line: firstLine, cells }
      break
    }
  }
}

export function readProductCsv(text: string) {
  if (Buffer.byteLength(text, 'utf8') > MAX_DOC_BYTES) throw new AppError('invalid_input', 'Product CSV exceeds the document size limit')
  const source = records(text)
  const first = source.next()
  if (first.done) throw new AppError('invalid_input', 'Product CSV requires a header row')
  const headers = first.value.cells.map((cell) => cell.trim())
  if (headers.includes('') || new Set(headers).size !== headers.length) {
    throw new AppError('invalid_input', 'Product CSV column names must be nonempty and unique')
  }
  function* rows() {
    for (const { line, cells } of source) {
      if (cells.length !== headers.length) throw new AppError('invalid_input', `Wrong number of CSV columns at row ${line}`)
      const row: Record<string, string> = Object.create(null)
      for (const [index, header] of headers.entries()) row[header] = cells[index] ?? ''
      yield { line, row }
    }
  }
  return { headers, rows }
}
