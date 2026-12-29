// On a right-to-left page, text that was not translated (product names and descriptions, company names, contact details,
// measures) is isolated with <bdi>, so its full stop, "+" or brackets stay where they were written. <bdi> takes its
// direction from its own text and is inline, so alignment does not change. Left-to-right pages are returned untouched.
// Not `unicode-bidi: plaintext` on blocks: an Arabic sentence that starts with "CE" would turn left-to-right.
// A text that is split this way is kept inside one <span data-bidi>: links and buttons are flex boxes, which would
// otherwise make each part an item of its own and drop the spaces between them.

const RTL_PAGE = /<html\b[^>]*\sdir="rtl"/
const PARTS = /<!--[\s\S]*?-->|<span data-bidi="">[\s\S]*?<\/span>|<(script|style|title|textarea|option|select|svg|bdi)\b[^>]*>[\s\S]*?<\/\1>|<[^>]*>|[^<]+/gi
const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/
const ENTITY = /&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi
// entities are masked by one and the same placeholder and put back in order; the placeholder itself is masked too
const MASKED = /&(?:#\d+|#x[0-9a-f]+|[a-z]+);|\uE000/gi
// a run of Latin letters and digits with what belongs between them; a closing full stop stays with an abbreviation only
const LTR_RUN = /[+($€£¥]?[A-Za-z0-9](?:[A-Za-z0-9\uE000@._+\-×÷*/:#%()&,' \u00a0°=$€£¥–]*[A-Za-z0-9)%°])?(?:(?<=\b(?:Ltd|Co|Inc|Corp|Bhd|Pte|Pvt))\.)?/g

// one unbroken word ("EN", "LP-600/40W", an e-mail address) already reads in order on its own; separated digits
// with no Latin letter before them (a date) do not
const readsInOrder = (core: string) => /^[A-Za-z0-9]+(?:[-._/@][A-Za-z0-9]+)*$/.test(core) && !/^[^A-Za-z]*\d[-/]\d/.test(core)

/** A run in an Arabic sentence; a bracket that belongs to the sentence around it stays outside. */
function isolateRun(run: string): string {
  // the brackets are counted once and the counts kept up while trimming: a text may hold thousands of them
  let open = 0
  let close = 0
  for (const mark of run) {
    if (mark === '(') open++
    else if (mark === ')') close++
  }
  let start = 0
  let end = run.length
  for (; run[start] === '(' && open > close; start++) open--
  for (; run[end - 1] === ')' && close > open; end--) close--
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
  // an entity is one character while the runs are found, so "&amp;" is not read as the word "amp"
  const kept: string[] = []
  const masked = text.replace(MASKED, (found) => {
    kept.push(found)
    return '\uE000'
  })
  const isolated = masked.replace(LTR_RUN, isolateRun)
  if (isolated === masked) return text
  let next = 0
  const restored = isolated.replace(/\uE000/g, () => kept[next++] ?? '')
  const core = restored.trim()
  return restored.replace(core, () => `<span data-bidi="">${core}</span>`)
}

export function isolateLtrText(html: string): string {
  if (!RTL_PAGE.test(html)) return html
  const body = html.indexOf('<body')
  if (body < 0) return html
  return html.slice(0, body) + html.slice(body).replace(PARTS, (part) => (part.startsWith('<') ? part : isolateText(part)))
}
