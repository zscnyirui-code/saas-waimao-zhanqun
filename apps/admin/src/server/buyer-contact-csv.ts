import { z } from 'zod'

const emailAddress = z.email().max(320)
const maxRows = 100
const safeText = (s: string) => !/[\p{Cc}\uD800-\uDFFF\u202a-\u202e\u2066-\u2069]/u.test(s)
const input = z.strictObject({ csv: z.string(), dataSource: z.string() })

const optionalColumns = ['name', 'company', 'country', 'phone']

// Unions, pseudo-locales and "unknown region" have names but are not countries
const notCountries = ['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']
const currentCode = (code: string) => new Intl.Locale(`und-${code}`).region ?? code
let countryNames: Map<string, string | null> | undefined

/** English and Chinese names of every region the runtime knows; a name shared by two codes maps to null. */
function codesByName() {
  const names = new Map<string, string | null>()
  const lists = ['en', 'zh-CN'].flatMap((locale) =>
    (['long', 'short'] as const).map((style) => new Intl.DisplayNames(locale, { type: 'region', style, fallback: 'none' })),
  )
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  for (const first of letters) {
    for (const second of letters) {
      const code = first + second
      // Retired codes (DD for Germany) would make their successor's name look ambiguous
      if (notCountries.includes(code) || currentCode(code) !== code) continue
      for (const list of lists) {
        const name = list.of(code)?.toLowerCase()
        if (name) names.set(name, names.has(name) && names.get(name) !== code ? null : code)
      }
    }
  }
  return names
}

/** The two-letter code to save for a code or an English or Chinese country name, or null when the text is unknown or ambiguous. */
export function storableCountry(value: string) {
  const text = value.trim()
  if (/^[A-Za-z]{2}$/.test(text)) return currentCode(text.toUpperCase())
  countryNames ??= codesByName()
  return countryNames.get(text.toLowerCase()) ?? null
}

/** A phone number in the stored +digits form, or null when the text has no country code or cannot be stored. */
export function storablePhone(value: string) {
  const compact = value.replace(/[ ()-]/g, '')
  return /^\+[0-9]{6,15}$/.test(compact) ? compact : null
}

/** Read at most one header plus 100 records no wider than the header (or two columns). Quotes may double or delimit a field, never appear mid-field. */
function records(content: string): string[][] | null {
  const csv = content.startsWith('\uFEFF') ? content.slice(1) : content
  const rows: string[][] = []
  let pos = 0
  while (pos < csv.length) {
    if (rows.length >= maxRows + 1) return null
    const fields: string[] = []
    for (;;) {
      if (fields.length === Math.max(2, Math.min(rows[0]?.length ?? 5, 5))) return null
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
  // Besides email: name, then company, country and phone only alongside a name
  const others = header.filter((_, i) => i !== emailCol)
  if (emailCol < 0 || (others.length > 0 && nameCol < 0)) return null
  if (new Set(others).size !== others.length || others.some((column) => !optionalColumns.includes(column))) return null
  return { dataSource, header, rows, emailCol, nameCol }
}

type ImportFile = NonNullable<ReturnType<typeof readImport>>
type Contact = { email: string; name: string | null; company: string | null; country: string | null; phone: string | null }

/** One data row, either usable or refused with a field and a reason code. Never returns the refused cell. */
function readRow({ header, emailCol, nameCol }: ImportFile, row: string[]): { field: string; reason: string } | Contact {
  if (row.length !== header.length) return { field: 'row', reason: 'column_count' }
  const unsafe = row.findIndex((cell) => !safeText(cell))
  if (unsafe >= 0) return { field: header[unsafe] ?? 'row', reason: 'unsupported_characters' }
  const email = (row[emailCol] ?? '').trim().toLowerCase()
  const name = row[nameCol]?.trim() || null
  if (!emailAddress.safeParse(email).success) return { field: 'email', reason: 'invalid_email' }
  if (name !== null && Array.from(name).length > 200) return { field: 'name', reason: 'name_too_long' }
  const cell = (column: string) => row[header.indexOf(column)]?.trim() ?? ''
  const company = cell('company') || null
  if (company !== null && Array.from(company).length > 200) return { field: 'company', reason: 'company_too_long' }
  const country = storableCountry(cell('country'))
  if (cell('country') && !country) return { field: 'country', reason: 'invalid_country' }
  const phone = storablePhone(cell('phone'))
  if (cell('phone') && !phone) return { field: 'phone', reason: 'invalid_phone' }
  return { email, name, company, country, phone }
}

export function parseBuyerContactImport(value: unknown) {
  const file = readImport(value)
  if (!file) return null
  const contacts = new Map<string, Contact>()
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
