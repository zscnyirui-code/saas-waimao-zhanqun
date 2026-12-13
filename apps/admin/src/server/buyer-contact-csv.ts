import { z } from 'zod'

const emailAddress = z.email().max(320)
const maxRows = 100
const safeText = (s: string) => !/[\p{Cc}\uD800-\uDFFF\u202a-\u202e\u2066-\u2069]/u.test(s)
const input = z.strictObject({ csv: z.string(), dataSource: z.string() })

/** Read at most one header plus 100 two-column records. Quotes may double or delimit a field, never appear mid-field. */
function records(content: string): string[][] | null {
  const csv = content.startsWith('\uFEFF') ? content.slice(1) : content
  const rows: string[][] = []
  let pos = 0
  while (pos < csv.length) {
    if (rows.length >= maxRows + 1) return null
    const fields: string[] = []
    for (;;) {
      if (fields.length === 2) return null
      let field = ''
      if (csv[pos] === '"') {
        pos++
        for (;;) {
          if (pos >= csv.length) return null
          const c = csv[pos++]
          if (c !== '"') field += c
          else if (csv[pos] === '"') {
            pos++
            field += '"'
          } else break
        }
      } else {
        const start = pos
        while (pos < csv.length && csv[pos] !== ',' && csv[pos] !== '\r' && csv[pos] !== '\n') {
          if (csv[pos] === '"') return null
          pos++
        }
        field = csv.slice(start, pos)
      }
      fields.push(field)
      if (csv[pos] !== ',') break
      pos++
    }
    if (csv[pos] === '\r' && csv[++pos] !== '\n') return null
    if (csv[pos] === '\n') pos++
    else if (pos !== csv.length) return null
    rows.push(fields)
  }
  return rows
}

export function parseBuyerContactImport(value: unknown) {
  const result = input.safeParse(value)
  if (!result.success) return null
  const dataSource = result.data.dataSource.trim()
  if (!safeText(result.data.dataSource) || !dataSource || Array.from(dataSource).length > 300) return null
  const rows = records(result.data.csv)
  if (!rows || rows.length < 2) return null
  const header = rows.shift()
  if (!header) return null
  const emailCol = header.indexOf('email')
  const nameCol = header.indexOf('name')
  if (emailCol < 0 || (header.length === 2 && nameCol < 0)) return null
  const contacts = new Map<string, { email: string; name: string | null }>()
  for (const row of rows) {
    if (row.length !== header.length || !row.every(safeText)) return null
    const email = (row[emailCol] ?? '').trim().toLowerCase()
    const name = row[nameCol]?.trim() || null
    if (!emailAddress.safeParse(email).success || (name !== null && Array.from(name).length > 200)) return null
    if (!contacts.has(email)) contacts.set(email, { email, name })
  }
  return { dataSource, contacts: Array.from(contacts.values()), total: rows.length }
}
