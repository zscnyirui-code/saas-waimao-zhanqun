// Blocks that are hidden or in another place on one kind of device (`_devices`). No Node imports: the editor uses this too.
import { type BlockDevices, blockDevicesSchema, DEVICES, type Device } from '@platform/sitespec'

export const DEVICE_MEDIA: Record<Device, string> = {
  phone: '(max-width: 47.99rem)',
  tablet: '(min-width: 48rem) and (max-width: 63.99rem)',
  desktop: '(min-width: 64rem)',
}

export function blockDevices(raw: unknown): BlockDevices {
  const parsed = blockDevicesSchema.safeParse(raw)
  return parsed.success ? parsed.data : {}
}

/**
 * The places of blocks that sit side by side, on one device: `places[i]` is where block i goes, counted from 1. Null
 * when no block moves. Moves are taken in page order, and one that would leave the list stops at its end.
 */
export function placesOn(device: Device, devices: readonly BlockDevices[]): number[] | null {
  if (!devices.some((d) => d[device]?.move)) return null
  const order = devices.map((_, i) => i)
  devices.forEach((d, i) => {
    const move = d[device]?.move
    if (!move) return
    const from = order.indexOf(i)
    order.splice(from, 1)
    order.splice(Math.max(0, Math.min(order.length, from + move)), 0, i)
  })
  return devices.map((_, i) => order.indexOf(i) + 1)
}

/** Marks the root tags of blocks that sit side by side; DEVICE_CSS does the rest. */
export function applyBlockDevices(blocks: readonly { readonly html: string; readonly devices: unknown }[]): string[] {
  const devices = blocks.map((block) => blockDevices(block.devices))
  const places = DEVICES.map((device) => [device, placesOn(device, devices)] as const)
  return blocks.map(({ html }, i) => {
    const hidden = DEVICES.filter((device) => devices[i]?.[device]?.hide)
    const moved = places.flatMap(([device, at]) => (at ? [`${device}:${at[i]}`] : []))
    const end = html.indexOf('>')
    if ((hidden.length === 0 && moved.length === 0) || !html.startsWith('<') || end < 0) return html
    const vars = moved.map((m) => `--place-${m}`).join(';')
    let tag = html.slice(0, end)
    if (hidden.length > 0) tag += ` data-hide-on="${hidden.join(' ')}"`
    if (moved.length > 0) {
      tag += ` data-place-on="${moved.map((m) => m.split(':')[0]).join(' ')}"`
      const own = / style="([^"]*)"/.exec(tag)
      tag = own ? tag.replace(own[0], () => ` style="${own[1]};${vars}"`) : `${tag} style="${vars}"`
    }
    return tag + html.slice(end)
  })
}

/** No room at the end of the page on a device where no floating chat card is shown (values: the footer's own padding). */
function noChatRoom(device: Device): string {
  if (device === 'phone') return '' // no card floats on a phone
  const none = `:has(.chat-launcher-floating):not(:has(.chat-launcher-floating:not([data-hide-on~="${device}"], [data-hide-on~="${device}"] *)))`
  return ` body${none} .site-footer { padding-block-end: 2.5rem; } body${none} .site-footer[data-layout="compact"] { padding-block-end: 1.25rem; } html${none} { scroll-padding-block-end: auto; }`
}

/** Blocks stack in a page, a section and a column; there a moved block needs a grid of one column for its place to count. */
export const DEVICE_CSS: string = DEVICES.map(
  (device) =>
    `@media ${DEVICE_MEDIA[device]} { [data-hide-on~="${device}"] { display: none !important; } :is(.site-main, .block-section > .container, .block-columns > .col):has(> [data-place-on~="${device}"]) { display: grid; grid-template-columns: minmax(0, 1fr); } [data-place-on~="${device}"] { order: var(--place-${device}); }${noChatRoom(device)} }`,
).join('\n')
