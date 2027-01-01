// The search of the section library: by the name on a card, and by the everyday words people have for a section.
// Both languages are searched whatever the editor speaks: people type the word they know.
import { defaultFilter } from 'cmdk'
import { sectionName } from './section-catalog.ts'

const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  Grid: ['grid', 'bento', 'tiles', 'mosaic', 'photo wall', '网格', '九宫格', '宫格', '拼图', '照片墙'],
  Columns: ['two columns', 'side by side', '分栏', '两栏'],
  Hero: ['banner', 'slider', 'slideshow', '横幅', '首图'],
  Image: ['photo', '照片', '相片'],
  FactoryGallery: ['photo wall', 'photos', '照片墙'],
  Faq: ['faq', 'q&a', '问答'],
  InquiryForm: ['quote', 'message', '留言', '询价'],
  OverlayPanel: ['popup', 'modal', '弹窗'],
  Testimonials: ['reviews', '评价'],
}

/** What a merchant typed, ready to be compared; empty when there is nothing to search for */
export const searchWords = (typed: string): string => typed.trim().toLowerCase()

/** cmdk's own score finds word beginnings; a part from the middle of a word, as Chinese is typed, is looked for as it is */
export const matches = (words: string, ...names: readonly string[]): boolean =>
  names.some((name) => name.toLowerCase().includes(words) || defaultFilter(name, words) > 0.5)

export const sectionMatches = (type: string, words: string): boolean =>
  matches(words, sectionName(type, 'en'), sectionName(type, 'zh-CN'), ...(SYNONYMS[type] ?? []))
