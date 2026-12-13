export type SeoTabKey = 'overview' | 'pages' | 'redirects' | 'health'

export function parseSeoTab(value?: string | string[]): SeoTabKey {
  const raw = Array.isArray(value) ? value[0] : value
  if (raw === 'pages' || raw === 'redirects' || raw === 'health') return raw
  return 'overview'
}
