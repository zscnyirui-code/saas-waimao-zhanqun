// 在商户的浏览器里做网站尺寸：按焦点裁切、缩到几个宽度、重新编码（重新编码后不带 EXIF 定位信息）。
const WIDTHS = [480, 960, 1600]
export const CROPS = { original: null, '4:3': 4 / 3, '1:1': 1 } as const
export type Crop = keyof typeof CROPS

export function cropBox(width: number, height: number, ratio: number | null, focalX: number, focalY: number) {
  const w = ratio && width / height > ratio ? Math.round(height * ratio) : width
  const h = ratio && width / height < ratio ? Math.round(width / ratio) : height
  const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max)
  return { x: clamp(Math.round(focalX * width - w / 2), width - w), y: clamp(Math.round(focalY * height - h / 2), height - h), w, h }
}

export const renditionWidths = (width: number) => [...new Set([...WIDTHS.filter((w) => w < width), Math.min(width, 1600)])].slice(-3)

const encode = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), type, 0.82))

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

export async function makeRenditions(url: string, crop: Crop, focalX: number, focalY: number): Promise<string[]> {
  const response = await fetch(url, { mode: 'same-origin' })
  if (!response.ok) throw new Error('read')
  const bitmap = await createImageBitmap(await response.blob(), { imageOrientation: 'from-image' })
  const box = cropBox(bitmap.width, bitmap.height, CROPS[crop], focalX, focalY)
  const out: string[] = []
  for (const width of renditionWidths(box.w)) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = Math.max(1, Math.round((box.h * width) / box.w))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('canvas')
    context.imageSmoothingQuality = 'high'
    const draw = () => context.drawImage(bitmap, box.x, box.y, box.w, box.h, 0, 0, canvas.width, canvas.height)
    draw()
    let blob = await encode(canvas, 'image/webp')
    // 不会导出 WebP 的浏览器给回的是 PNG：改用 JPEG，透明处铺白
    if (blob.type !== 'image/webp') {
      context.fillStyle = 'white'
      context.fillRect(0, 0, canvas.width, canvas.height)
      draw()
      blob = await encode(canvas, 'image/jpeg')
    }
    out.push(await base64(blob))
  }
  bitmap.close()
  return out
}
