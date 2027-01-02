// The search of the section library: by the name on a card, and by the everyday words people have for a section.
// Both languages are searched whatever the editor speaks: people type the word they know.
import { defaultFilter } from 'cmdk'
import { sectionName } from './section-catalog.ts'

const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  Grid: [
    'grid',
    'bento',
    'tiles',
    'mosaic',
    'collage',
    'gallery',
    'photo wall',
    'several in a row',
    '网格',
    '格子',
    '九宫格',
    '宫格',
    '拼图',
    '多个并排',
    '照片墙',
    '画廊',
  ],
  Columns: ['two columns', 'side by side', '分栏', '两栏'],
  Hero: ['banner', 'slider', 'slideshow', '横幅', '首图'],
  Image: ['image', 'photo', 'photos', '照片', '相片'],
  ProductGallery: ['gallery', '画廊'],
  FactoryGallery: ['gallery', 'photo wall', 'photos', '画廊', '照片墙'],
  StaticMap: ['map', '地图'],
  Pricing: ['price', '价格'],
  Faq: ['faq', 'q&a', '问答'],
  InquiryForm: ['quote', 'message', '留言', '询价'],
  OverlayPanel: ['popup', 'modal', '弹窗'],
  Testimonials: ['testimonials', 'reviews', '评价'],
}

/**
 * What a merchant typed, ready to be compared; empty when there is nothing to search for. A Chinese keyboard may give
 * full-width letters, and accents that the names do not have are dropped.
 */
export const searchWords = (typed: string): string => typed.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase()

/** cmdk scores one letter missing, added or swapped above this, but only word by word does that say anything */
const slip = (words: string, name: string): boolean =>
  /^[a-z]{4,}$/.test(words) &&
  name
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((word) => Math.abs(word.length - words.length) <= 1 && defaultFilter(word, words) >= 0.09)

/** cmdk's own score finds word beginnings; a part from the middle of a word, as Chinese is typed, is looked for as it is */
export const matches = (words: string, ...names: readonly string[]): boolean =>
  names.some((name) => name.toLowerCase().includes(words) || defaultFilter(name, words) > 0.5 || slip(words, name))

export const sectionMatches = (type: string, words: string): boolean =>
  matches(words, sectionName(type, 'en'), sectionName(type, 'zh-CN'), ...(SYNONYMS[type] ?? []))
