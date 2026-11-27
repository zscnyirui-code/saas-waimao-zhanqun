// B1-06：进程内无网络版面解析器，将文本化文档按页拆分为章节标题、段落、表格与图片引用块。

import { AppError } from '@platform/core'
import type { ParsedBlock } from './types.ts'

const HEADING_RE = /^#{1,6}\s+(.+)$/
const IMAGE_RE = /^!\[[^\]]*\]\([^)]+\)$/
const TABLE_SEPARATOR_CELL_RE = /^:?-{2,}:?$/

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.startsWith('|') && trimmed.includes('|', 1)
}

function parseTableCells(line: string): string[] {
  const trimmed = line.trim()
  const inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
  const cleaned = inner.endsWith('|') ? inner.slice(0, -1) : inner
  return cleaned.split('|').map((cell) => cell.trim())
}

function isTableSeparatorRow(cells: readonly string[]): boolean {
  return cells.length > 0 && cells.every((cell) => TABLE_SEPARATOR_CELL_RE.test(cell))
}

/** B1-06 解析按换页符分隔的文档内容，输出带页码与所属章节标题的结构化块 */
export function parseInProcessDocumentBlocks(input: { tenantId: string; fileId: string; rawContent: string }): readonly ParsedBlock[] {
  if (!input.tenantId.trim() || !input.fileId.trim()) {
    throw new AppError('invalid_input', 'tenantId and fileId are required')
  }

  const pages = input.rawContent.split('\f')
  const blocks: ParsedBlock[] = []
  let blockSeq = 0
  let currentSectionTitle: string | undefined

  const nextBlockId = (): string => {
    blockSeq += 1
    return `${input.fileId}-blk-${blockSeq}`
  }

  for (let pageIdx = 0; pageIdx < pages.length; pageIdx += 1) {
    const pageNumber = pageIdx + 1
    const lines = (pages[pageIdx] ?? '').split(/\r?\n/)
    let paragraphBuffer: string[] = []

    const flushParagraph = (): void => {
      if (paragraphBuffer.length === 0) return
      const text = paragraphBuffer.join(' ').trim()
      paragraphBuffer = []
      if (!text) return
      blocks.push({
        blockId: nextBlockId(),
        fileId: input.fileId,
        kind: 'PARAGRAPH',
        pageNumber,
        ...(currentSectionTitle !== undefined ? { sectionTitle: currentSectionTitle } : {}),
        text,
      })
    }

    let lineIdx = 0
    while (lineIdx < lines.length) {
      const rawLine = lines[lineIdx] ?? ''
      const trimmed = rawLine.trim()

      if (!trimmed) {
        flushParagraph()
        lineIdx += 1
        continue
      }

      const headingMatch = HEADING_RE.exec(trimmed)
      if (headingMatch?.[1]) {
        flushParagraph()
        const headingText = headingMatch[1].trim()
        currentSectionTitle = headingText
        blocks.push({
          blockId: nextBlockId(),
          fileId: input.fileId,
          kind: 'HEADING',
          pageNumber,
          sectionTitle: currentSectionTitle,
          text: headingText,
        })
        lineIdx += 1
        continue
      }

      if (isTableRowLine(trimmed)) {
        flushParagraph()
        const tableLines: string[] = []
        const tableRows: string[][] = []
        while (lineIdx < lines.length) {
          const candidateLine = (lines[lineIdx] ?? '').trim()
          if (!isTableRowLine(candidateLine)) break
          tableLines.push(candidateLine)
          const cells = parseTableCells(candidateLine)
          if (!isTableSeparatorRow(cells)) {
            tableRows.push(cells)
          }
          lineIdx += 1
        }
        blocks.push({
          blockId: nextBlockId(),
          fileId: input.fileId,
          kind: 'TABLE',
          pageNumber,
          ...(currentSectionTitle !== undefined ? { sectionTitle: currentSectionTitle } : {}),
          text: tableLines.join('\n'),
          tableRows,
        })
        continue
      }

      if (IMAGE_RE.test(trimmed)) {
        flushParagraph()
        blocks.push({
          blockId: nextBlockId(),
          fileId: input.fileId,
          kind: 'IMAGE_REF',
          pageNumber,
          ...(currentSectionTitle !== undefined ? { sectionTitle: currentSectionTitle } : {}),
          text: trimmed,
        })
        lineIdx += 1
        continue
      }

      paragraphBuffer.push(trimmed)
      lineIdx += 1
    }

    flushParagraph()
  }

  return blocks
}
