// Batch 43: uploads remove the camera's GPS location (server/strip-location.ts), and every page that takes photos says so.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { stripLocation } from '@/server/strip-location'

const PAGES = [
  'app/assets/assets-live-model.ts',
  'app/assets/upload/messages.en.json',
  'app/assets/upload/messages.zh-CN.json',
  'app/assets/direct-upload/messages.en.json',
  'app/assets/direct-upload/messages.zh-CN.json',
]

describe('b43: what the asset pages say about location data', () => {
  it('does not ask the merchant to remove it or claim that it stays', () => {
    expect(stripLocation).toBeTypeOf('function')
    for (const page of PAGES) {
      const text = readFileSync(new URL(`../src/${page}`, import.meta.url), 'utf8')
      expect(text, page).not.toMatch(/including camera location|remove (photo|camera) location|含相机位置|不会清除照片定位|拍摄位置等元数据请在上传前/)
      expect(text, page).toMatch(/GPS/)
    }
  })
})
