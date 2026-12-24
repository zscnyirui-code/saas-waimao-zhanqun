import { z } from 'zod'
import { phoneCellToE164, toCountryCode } from '@/lib/contact-values'

const emailAddress = z.email().max(320)
const maxRows = 100
const columns = ['email', 'name', 'company', 'country', 'phone']
const safeText = (s: string) => !/[\p{Cc}\uD800-\uDFFF\u202a-\u202e\u2066-\u2069]/u.test(s)
const input = z.strictObject({ csv: z.string(), dataSource: z.string() })

/** Read at most one header plus 100 records. Quotes may double or delimit a field, never appear mid-field. */
function records(content: string): string[][] | null {
  const csv = content.startsWith('\uFEFF') ? content.slice(1) : content
  const rows: string[][] = []
  let pos = 0
  while (pos < csv.length) {
    if (rows.length >= maxRows + 1) return null
    const fields: string[] = []
    for (;;) {
      if (fields.length === columns.length) return null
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

function readImport(value: unknown) {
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
  if (emailCol < 0 || (header.length > 1 && nameCol < 0)) return null
  if (new Set(header).size !== header.length || header.some((column) => !columns.includes(column))) return null
  return { dataSource, header, rows, emailCol, nameCol }
}

type ImportFile = NonNullable<ReturnType<typeof readImport>>

interface Buyer {
  email: string
  name: string | null
  company: string | null
  country: string | null
  phone: string | null
}

/** One data row, either usable or refused with a field and a reason code. Never returns the refused cell. */
function readRow({ header, emailCol, nameCol }: ImportFile, row: string[]): { field: string; reason: string } | Buyer {
  if (row.length !== header.length) return { field: 'row', reason: 'column_count' }
  const unsafe = row.findIndex((cell) => !safeText(cell))
  if (unsafe >= 0) return { field: header[unsafe] ?? 'row', reason: 'unsupported_characters' }
  const cell = (column: string) => row[header.indexOf(column)]?.trim() || null
  const email = (row[emailCol] ?? '').trim().toLowerCase()
  const name = row[nameCol]?.trim() || null
  if (!emailAddress.safeParse(email).success) return { field: 'email', reason: 'invalid_email' }
  if (name !== null && Array.from(name).length > 200) return { field: 'name', reason: 'name_too_long' }
  const company = cell('company')
  if (company !== null && Array.from(company).length > 200) return { field: 'company', reason: 'company_too_long' }
  const countryCell = cell('country')
  const country = countryCell && toCountryCode(countryCell)
  if (countryCell && !country) return { field: 'country', reason: 'invalid_country' }
  const phoneCell = cell('phone')
  const phone = phoneCell && phoneCellToE164(phoneCell)
  if (phoneCell && !phone) return { field: 'phone', reason: 'invalid_phone' }
  return { email, name, company, country, phone }
}

export function parseBuyerContactImport(value: unknown) {
  const file = readImport(value)
  if (!file) return null
  const contacts = new Map<string, Buyer>()
  const rowEmails: string[] = []
  for (const row of file.rows) {
    const read = readRow(file, row)
    if ('reason' in read) return null
    rowEmails.push(read.email)
    if (!contacts.has(read.email)) contacts.set(read.email, read)
  }
  return { dataSource: file.dataSource, contacts: Array.from(contacts.values()), rowEmails, total: file.rows.length }
}

/** Failed rows of a file whose structure is readable; row numbers count data rows from 1. */
export function buyerContactRowFailures(value: unknown) {
  const file = readImport(value)
  if (!file) return []
  return file.rows.flatMap((row, i) => {
    const read = readRow(file, row)
    return 'reason' in read ? [{ rowNumber: i + 1, ...read }] : []
  })
}
