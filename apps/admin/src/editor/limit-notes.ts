// The count and the word about a cut, beside a text that is typed over on the page. Plain elements in the canvas: the words
// themselves are outside React while they are typed.
import { countNote, cutNote, fullNote } from './text-limit.ts'

const BOX = 'position:absolute;z-index:2147483647;max-width:18rem;pointer-events:none;font:500 12px/18px system-ui,sans-serif'
const CHIP = 'display:block;width:max-content;max-width:100%;margin-top:2px;padding:1px 6px;border-radius:6px;background:#fff'

export function limitNotes(doc: Document, host: HTMLElement, limit: number, locale: 'zh-CN' | 'en') {
  const box = doc.createElement('div')
  box.style.cssText = BOX
  const count = doc.createElement('span')
  count.id = 'ec-text-count'
  const live = doc.createElement('div')
  live.setAttribute('aria-live', 'polite')
  box.append(count, live)
  doc.body.append(box)
  host.setAttribute('aria-describedby', count.id)
  /** the word about a change that was not taken as it was, and the text it was said for */
  let noted: { word: 'cut' | 'full'; text: string } | null = null
  return {
    show(text: string, word?: 'cut' | 'full'): void {
      if (word) noted = { word, text }
      else if (text !== noted?.text) noted = null
      const words = countNote(text.length, limit, locale)
      count.textContent = words
      count.toggleAttribute('data-text-count', words !== '')
      // secondary text color, or the danger color beyond the limit; both read on white
      count.style.cssText = words ? `${CHIP};color:${text.length > limit ? '#b91c1c' : '#52525b'}` : ''
      const said = noted === null ? '' : noted.word === 'cut' ? cutNote(limit, locale) : fullNote(locale)
      if (live.textContent !== said) {
        live.textContent = ''
        if (said) {
          const line = doc.createElement('p')
          line.setAttribute('role', 'status')
          line.style.cssText = `${CHIP};color:#18181b`
          line.textContent = said
          live.append(line)
        }
      }
      // under the words, at their end side
      const at = host.getBoundingClientRect()
      const view = doc.defaultView
      const rtl = view?.getComputedStyle(host).direction === 'rtl'
      box.style.top = `${at.bottom + (view?.scrollY ?? 0)}px`
      box.style.left = `${(rtl ? at.left : at.right) + (view?.scrollX ?? 0)}px`
      box.style.transform = rtl ? '' : 'translateX(-100%)'
    },
    remove(): void {
      box.remove()
      host.removeAttribute('aria-describedby')
    },
  }
}
