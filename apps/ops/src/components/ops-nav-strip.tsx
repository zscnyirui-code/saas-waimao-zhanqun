'use client'

import { type ReactNode, useLayoutEffect, useRef } from 'react'

/** 只移动横栏，不用 scrollIntoView，以免同时滚动正文或外层容器。 */
export function OpsNavStrip({ current, locale, children }: { current: string; locale: string; children: ReactNode }) {
  const strip = useRef<HTMLUListElement>(null)
  const measured = useRef<{ current: string; locale: string; overflow: number } | null>(null)

  useLayoutEffect(() => {
    const list = strip.current
    const active = list?.querySelector('a[aria-current="page"]')
    if (!list || !active) return

    // 初次进入、路由或语言变化时重新测量；其后仅溢出增加时纠偏，允许用户自行浏览其他入口。
    const reveal = () => {
      const last = measured.current
      const overflow = list.scrollWidth - list.clientWidth
      measured.current = { current, locale, overflow }
      if (overflow <= 0 || (last?.current === current && last.locale === locale && overflow <= last.overflow)) return

      const bounds = list.getBoundingClientRect()
      const item = active.getBoundingClientRect()
      if (item.left < bounds.left) list.scrollLeft += Math.floor(item.left - bounds.left)
      else if (item.right > bounds.right) list.scrollLeft += Math.ceil(item.right - bounds.right)
    }

    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    return () => observer.disconnect()
  }, [current, locale])

  return (
    <ul ref={strip} className="flex items-center gap-1 overflow-x-auto md:block md:space-y-0.5 md:overflow-visible">
      {children}
    </ul>
  )
}
