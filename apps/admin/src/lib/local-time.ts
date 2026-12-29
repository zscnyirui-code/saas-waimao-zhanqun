/** `2026-12-30 13:06 GMT+8`: a moment in `timeZone` (the reader's own when absent), with the zone named. */
export function localTime(iso: string, timeZone?: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).formatToParts(at)
  const of = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ''
  return `${of('year')}-${of('month')}-${of('day')} ${of('hour')}:${of('minute')} ${of('timeZoneName')}`
}

const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/
// the two ways this app writes a UTC moment: 2026-12-30 05:06 UTC, and Intl's 2026/12/30 05:06 UTC
const UTC_TEXT = /\d{4}[-/]\d{2}[-/]\d{2} \d{2}:\d{2}(:\d{2})? UTC/g

/** An ISO moment, or text holding UTC moments, as the reader in `timeZone` sees it. Calendar dates have no time and are left alone. */
export function readerTime(value: string, timeZone: string): string {
  if (MOMENT.test(value)) return localTime(value, timeZone)
  if (timeZone === 'UTC') return value
  return value.replace(UTC_TEXT, (utc) => localTime(`${utc.slice(0, -4).replaceAll('/', '-').replace(' ', 'T')}Z`, timeZone))
}
