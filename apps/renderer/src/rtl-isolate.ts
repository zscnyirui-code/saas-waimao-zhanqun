// On a right-to-left page, text that was not translated (product names and descriptions, company names, contact details,
// measures) is isolated with <bdi>, so its full stop, "+" or brackets stay where they were written. <bdi> takes its
// direction from its own text and is inline, so alignment does not change. Left-to-right pages are returned untouched.
// Not `unicode-bidi: plaintext` on blocks: an Arabic sentence that starts with "CE" would turn left-to-right.

const RTL_PAGE = /<html\b[^>]*\sdir="rtl"/
const PARTS = /<!--[\s\S]*?-->|<(script|style|title|textarea|option|select|svg|bdi)\b[^>]*>[\s\S]*?<\/\1>|<[^>]*>|[^<]+/gi
const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/
const ENTITY = /&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi
// a run of Latin letters and digits with what belongs between them; a closing full stop stays with an abbreviation only
const LTR_RUN = /[+($€£¥]?[A-Za-z0-9](?:[A-Za-z0-9\uE000-\uF8FF@._+\-×÷*/:#%()&,' \u00a0°=$€£¥–]*[A-Za-z0-9)%°])?(?:(?<=\b(?:Ltd|Co|Inc|Corp|Bhd|Pte|Pvt))\.)?/g

const count = (text: string, mark: string) => text.split(mark).length - 1

// one unbroken word ("EN", "LP-600/40W", an e-mail address) already reads in order on its own; separated digits
// with no Latin letter before them (a date) do not
const readsInOrder = (core: string) => /^[A-Za-z0-9]+(?:[-._/@][A-Za-z0-9]+)*$/.test(core) && !/^[^A-Za-z]*\d[-/]\d/.test(core)

/** A run in an Arabic sentence; a bracket that belongs to the sentence around it stays outside. */
function isolateRun(run: string): string {
  let start = 0
  let end = run.length
  while (run[start] === '(' && count(run.slice(start, end), '(') > count(run.slice(start, end), ')')) start++
  while (run[end - 1] === ')' && count(run.slice(start, end), ')') > count(run.slice(start, end), '(')) end--
  const core = run.slice(start, end)
  if (readsInOrder(core)) return run
  return `${run.slice(0, start)}<bdi>${core}</bdi>${run.slice(end)}`
}

function isolateText(text: string): string {
  if (!/[A-Za-z0-9]/.test(text.replace(ENTITY, ''))) return text
  if (!RTL_LETTER.test(text)) {
    const core = text.trim()
    if (readsInOrder(core)) return text
    return text.replace(core, () => `<bdi>${core}</bdi>`)
  }
  // entities are one character each while the runs are found, so "&amp;" is not read as the word "amp"
  const entities: string[] = []
  const masked = text.replace(ENTITY, (entity) => String.fromCharCode(0xe000 + entities.push(entity) - 1))
  return masked.replace(LTR_RUN, isolateRun).replace(/[\uE000-\uF8FF]/g, (mark) => entities[mark.charCodeAt(0) - 0xe000] ?? mark)
}

export function isolateLtrText(html: string): string {
  if (!RTL_PAGE.test(html)) return html
  const body = html.indexOf('<body')
  if (body < 0) return html
  return html.slice(0, body) + html.slice(body).replace(PARTS, (part) => (part.startsWith('<') ? part : isolateText(part)))
}
