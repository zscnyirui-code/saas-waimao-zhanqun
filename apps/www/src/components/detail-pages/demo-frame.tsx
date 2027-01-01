'use client'
// The real compiled demo in a frame, at the width of a computer or of a phone, scaled to fit the page.
import { useEffect, useRef, useState } from 'react'

const WINDOWS = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 740 } } as const
type Device = keyof typeof WINDOWS

export function DemoFrame({ src, title, deviceLabel, labels }: { src: string; title: string; deviceLabel: string; labels: Readonly<Record<Device, string>> }) {
  const [device, setDevice] = useState<Device>('desktop')
  const [room, setRoom] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const { width, height } = WINDOWS[device]

  useEffect(() => {
    // a phone shows the phone's page to start with
    if (window.matchMedia?.('(max-width: 640px)').matches) setDevice('phone')
    const node = box.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const sizes = new ResizeObserver(() => setRoom(node.clientWidth))
    sizes.observe(node)
    return () => sizes.disconnect()
  }, [])

  const scale = room > 0 ? Math.min(1, room / width) : 1
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="sr-only">{deviceLabel}</legend>
        <div className="flex justify-center gap-2">
          {(Object.keys(WINDOWS) as Device[]).map((name) => (
            <button
              key={name}
              type="button"
              data-demo-device={name}
              aria-pressed={device === name}
              onClick={() => setDevice(name)}
              className="ui-interactive inline-flex min-h-11 min-w-28 items-center justify-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand aria-pressed:text-on-brand"
            >
              {labels[name]}
            </button>
          ))}
        </div>
      </fieldset>
      {/* until the room is measured the box scrolls, so the page itself never does */}
      <div ref={box} className="w-full overflow-auto">
        <div className="mx-auto overflow-hidden" style={{ width: width * scale, height: height * scale }}>
          <iframe
            data-demo-frame=""
            title={title}
            src={src}
            width={width}
            height={height}
            className="max-w-none origin-top-left rounded-[var(--radius-card)] border border-line bg-surface"
            style={{ transform: `scale(${scale})` }}
          />
        </div>
      </div>
    </div>
  )
}
