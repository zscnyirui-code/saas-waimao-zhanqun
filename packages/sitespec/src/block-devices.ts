// What a block does differently on one kind of device: any block can carry `_devices`, and what it leaves out is the same
// on every device.

import { z } from 'zod'

/** By the width of the window, in rem of 16 pixels: phones up to 767 px, tablets up to 1023 px, desktops from there */
export const DEVICES = ['phone', 'tablet', 'desktop'] as const
export type Device = (typeof DEVICES)[number]

/** The furthest a block can be moved among the blocks beside it */
export const MAX_DEVICE_MOVE = 20

const onDevice = z.strictObject({
  hide: z.boolean().optional(),
  /** Places among the blocks beside it: -1 is one place earlier than on the page, 1 is one place later */
  move: z.number().int().min(-MAX_DEVICE_MOVE).max(MAX_DEVICE_MOVE).optional(),
})
export const blockDevicesSchema = z.strictObject({ phone: onDevice.optional(), tablet: onDevice.optional(), desktop: onDevice.optional() })
export type BlockDevices = z.infer<typeof blockDevicesSchema>
