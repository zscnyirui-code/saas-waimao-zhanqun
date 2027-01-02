/**
 * The canvas is shown smaller than it is; a control drawn in it is scaled back, so that a finger gets its 44 px. `zoom`
 * is for what may take more room in the canvas, `scale` for what must not move anything. Returns the cleanup.
 */
export function keepFingerSize(control: HTMLElement, by: 'scale' | 'zoom' = 'scale'): () => void {
  const view = control.ownerDocument.defaultView
  const frame = view?.frameElement
  if (!view || !frame) return () => {}
  const refit = (): void => {
    const zoom = frame.getBoundingClientRect().width / view.innerWidth
    control.style[by] = zoom > 0 && zoom < 1 ? String(1 / zoom) : ''
  }
  refit()
  view.addEventListener('resize', refit)
  // the canvas is scaled again when a panel beside it opens or closes: its frame's parent carries the scale
  const watch = new MutationObserver(() => view.requestAnimationFrame(refit))
  if (frame.parentElement) watch.observe(frame.parentElement, { attributes: true, attributeFilter: ['style'] })
  return () => {
    view.removeEventListener('resize', refit)
    watch.disconnect()
  }
}
