// A number with the unit "pcs" and nothing else: a merchant's own sentence is never reworded.
const PIECES = /^((?:[<>]=|≥|≤)?\s?[\d.,]+(?:–[\d.,]+)?) pcs$/

/** A fact value as a screen words it. For drawing only: what is read back, compared or saved stays as stored. */
export function shownFactValue(value: string, locale: string): string {
  return locale === 'zh-CN' ? value.replace(PIECES, '$1 件') : value
}
