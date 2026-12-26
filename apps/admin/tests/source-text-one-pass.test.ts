// B1-06, B1-09: an uploaded workbook is read in one pass, with a time limit.
import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readXlsx, UnreadableSource, withinTime } from '@/server/source-text'

/** A zip with the given parts; the reader does not look at checksums. */
function zip(parts: Readonly<Record<string, string>>): Buffer {
  const files: Buffer[] = []
  const index: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(parts)) {
    const body = deflateRawSync(Buffer.from(text))
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(body.length, 20)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    files.push(local, Buffer.from(name), body)
    index.push(entry, Buffer.from(name))
    offset += 30 + name.length + body.length
  }
  const directory = Buffer.concat(index)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(parts).length, 10)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...files, directory, end])
}

const workbook = (sheet: string, shared = '') =>
  zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="A &amp; B" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': shared,
    'xl/worksheets/sheet1.xml': sheet,
  })

describe('reading an uploaded workbook', () => {
  it('reads shared, inline and numeric cells, skips pronunciation and empty cells', () => {
    const shared = [
      '<sst><si><t>Model</t></si><si><t xml:space="preserve">Power </t></si><si><r><t>AC-</t></r><r><t>100</t></r></si>',
      '<si><t>灯</t><rPh sb="0" eb="1"><t>deng</t></rPh><phoneticPr fontId="1"/></si><si/></sst>',
    ].join('')
    const sheet = [
      '<worksheet><cols><col min="1"/></cols><sheetData>',
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>3</v></c></row><row r="2"/>',
      '<row r="3" spans="1:3"><c r="A3" t="s"><v>2</v></c><c r="B3" s="4"/><c r="C3"><f>1+1</f><v>2</v></c></row>',
      '<row r="4"><c r="A4" t="inlineStr"><is><t>X&lt;1</t></is></c><c r="B4"><v>0.30000000000000004</v></c><c r="C4" t="s"><v>4</v></c></row>',
      '</sheetData></worksheet>',
    ].join('')
    expect(readXlsx(workbook(sheet, shared))).toEqual([
      {
        sheet: 'A & B',
        headers: ['Model', 'Power', '灯'],
        rows: [
          { line: 3, row: { Model: 'AC-100', Power: '', 灯: '2' } },
          { line: 4, row: { Model: 'X<1', Power: '0.3', 灯: '' } },
        ],
      },
    ])
  })

  it('keeps the time limit, and hands on results and other errors unchanged', () => {
    const slow = () => {
      for (const start = performance.now(); performance.now() - start < 10_000; );
    }
    const start = performance.now()
    let error: unknown
    try {
      withinTime(200, slow)
    } catch (e) {
      error = e
    }
    expect(performance.now() - start).toBeLessThan(2_000)
    expect(error).toBeInstanceOf(UnreadableSource)
    expect(error).toMatchObject({ readCode: 'UNREADABLE' })
    expect(withinTime(1_000, () => ['x'])).toEqual(['x'])
    expect(() => withinTime(1_000, () => readXlsx(Buffer.from('no zip at all, only text')))).toThrow(UnreadableSource)
  })
})
