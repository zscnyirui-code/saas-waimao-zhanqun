// @vitest-environment happy-dom
/// <reference lib="dom" />
// F12-MOTION-OPS-KEYBOARD 独立验收测试（Figma 12 · Renderer 轮播/跑马灯显式播放/暂停控制）：
// 1. 为自动滚动的 carousel（[data-carousel]）与 marquee（[data-motion-preset="marquee"] / .showcase-logo-marquee）
//    提供显式「暂停/播放」切换按钮，具备 aria-pressed、三语可访问标签（en / zh-CN / zh-TW）与 aria-live="polite" 状态播报；
// 2. 兼容 prefers-reduced-motion: reduce 默认静止（aria-pressed="true"、不自动轮播）并支持用户点击显式恢复播放；
// 3. 延迟动效层保持自托管、零第三方 URL 且严格低于 C7-08 120 KB gzip 上限。

import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_DEFERRED_MOTION_BYTES } from '../src/index.ts'
import { buildDeferredMotionJs, MOTION_NO_PREF_CSS, MOTION_STATIC_CSS } from '../src/motion-layer.ts'

function stubReducedMotion(reduced: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce') ? reduced : !reduced,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

function runDeferredMotionScript(): void {
  const js = buildDeferredMotionJs()
  // Execute the self-hosted IIFE in the happy-dom window/document context.
  const fn = new Function(js)
  fn()
}

describe('F12 Renderer 轮播与跑马灯显式暂停/播放控制（en / zh-CN / zh-TW + prefers-reduced-motion）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.documentElement.lang = 'en'
    document.body.innerHTML = ''
    stubReducedMotion(false)
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it.each([
    { locale: 'en', pauseText: 'Pause', playText: 'Play' },
    { locale: 'zh-CN', pauseText: '暂停', playText: '播放' },
    { locale: 'zh-TW', pauseText: '暫停', playText: '播放' },
  ])('自动轮播 [data-carousel] 在 $locale 下注入显式暂停/播放按钮、aria-pressed、可访问标签与 aria-live 播报', ({ locale, pauseText, playText }) => {
    document.documentElement.lang = locale
    document.body.innerHTML = `
      <div class="hero-media hero-carousel" data-carousel="true">
        <div class="carousel-track">
          <div class="carousel-slide is-active">Slide 1</div>
          <div class="carousel-slide">Slide 2</div>
        </div>
        <div class="carousel-controls">
          <button type="button" class="carousel-prev" aria-label="Previous slide">&lsaquo;</button>
          <button type="button" class="carousel-next" aria-label="Next slide">&rsaquo;</button>
        </div>
      </div>
    `
    let nextClicks = 0
    const nextBtn = document.querySelector<HTMLButtonElement>('.carousel-next')
    nextBtn?.addEventListener('click', () => {
      nextClicks += 1
    })

    runDeferredMotionScript()

    const root = document.querySelector<HTMLElement>('[data-carousel]')
    const toggle = document.querySelector<HTMLButtonElement>('[data-carousel-toggle="true"]')
    const liveStatus = root?.querySelector<HTMLElement>('[aria-live="polite"]')

    expect(toggle, '缺少显式轮播暂停/播放按钮').not.toBeNull()
    expect(toggle?.type).toBe('button')
    expect(toggle?.getAttribute('aria-pressed')).toBe('false')
    expect(toggle?.textContent?.trim()).toBe(pauseText)
    expect(toggle?.getAttribute('aria-label')?.trim().length).toBeGreaterThan(0)
    expect(liveStatus, '缺少 aria-live="polite" 状态播报节点').not.toBeNull()

    // 播放中：3 秒后自动触发下一张
    vi.advanceTimersByTime(3000)
    expect(nextClicks).toBe(1)

    // 点击暂停：aria-pressed="true"，文案切为 Play/播放，不再自动轮播
    toggle?.click()
    expect(toggle?.getAttribute('aria-pressed')).toBe('true')
    expect(toggle?.textContent?.trim()).toBe(playText)
    expect(root?.getAttribute('data-carousel-paused')).toBe('true')
    expect(liveStatus?.textContent?.trim().length).toBeGreaterThan(0)

    vi.advanceTimersByTime(6000)
    expect(nextClicks).toBe(1)

    // 再次点击恢复播放：aria-pressed="false"，恢复自动轮播
    toggle?.click()
    expect(toggle?.getAttribute('aria-pressed')).toBe('false')
    expect(toggle?.textContent?.trim()).toBe(pauseText)
    expect(root?.getAttribute('data-carousel-paused')).toBe('false')

    vi.advanceTimersByTime(3000)
    expect(nextClicks).toBe(2)
  })

  it.each([
    { locale: 'en', pauseText: 'Pause', playText: 'Play' },
    { locale: 'zh-CN', pauseText: '暂停', playText: '播放' },
    { locale: 'zh-TW', pauseText: '暫停', playText: '播放' },
  ])('自动滚动 marquee 在 $locale 下支持显式暂停/播放、aria-pressed、三语标签与 aria-live 播报', ({ locale, pauseText, playText }) => {
    document.documentElement.lang = locale
    document.body.innerHTML = `
      <section class="block showcase-logo-marquee motion-preset-marquee" data-motion-preset="marquee">
        <div class="marquee-viewport" data-marquee-root="true">
          <ul class="marquee-track">
            <li class="marquee-item"><span>Partner A</span></li>
            <li class="marquee-item"><span>Partner B</span></li>
          </ul>
        </div>
        <div class="marquee-controls">
          <button type="button" class="btn btn-secondary marquee-toggle" data-marquee-toggle="true">Pause</button>
        </div>
      </section>
    `

    runDeferredMotionScript()

    const sec = document.querySelector<HTMLElement>('[data-motion-preset="marquee"]')
    const vp = sec?.querySelector<HTMLElement>('[data-marquee-root]')
    const toggle = sec?.querySelector<HTMLButtonElement>('[data-marquee-toggle="true"]')
    const liveStatus = sec?.querySelector<HTMLElement>('[aria-live="polite"]')

    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-pressed')).toBe('false')
    expect(toggle?.textContent?.trim()).toBe(pauseText)
    expect(toggle?.getAttribute('aria-label')?.trim().length).toBeGreaterThan(0)
    expect(liveStatus).not.toBeNull()

    // 暂停
    toggle?.click()
    expect(vp?.getAttribute('data-marquee-paused')).toBe('true')
    expect(toggle?.getAttribute('aria-pressed')).toBe('true')
    expect(toggle?.textContent?.trim()).toBe(playText)
    expect(liveStatus?.textContent?.trim().length).toBeGreaterThan(0)

    // 恢复播放
    toggle?.click()
    expect(vp?.getAttribute('data-marquee-paused')).toBe('false')
    expect(toggle?.getAttribute('aria-pressed')).toBe('false')
    expect(toggle?.textContent?.trim()).toBe(pauseText)
  })

  it('prefers-reduced-motion: reduce 时轮播与跑马灯默认静止，且用户点击播放按钮可显式手动恢复', () => {
    document.documentElement.lang = 'zh-CN'
    stubReducedMotion(true)
    document.body.innerHTML = `
      <div class="hero-media hero-carousel" data-carousel="true">
        <div class="carousel-track">
          <div class="carousel-slide is-active">1</div>
          <div class="carousel-slide">2</div>
        </div>
        <div class="carousel-controls">
          <button type="button" class="carousel-prev" aria-label="上一张">&lsaquo;</button>
          <button type="button" class="carousel-next" aria-label="下一张">&rsaquo;</button>
        </div>
      </div>
      <section class="motion-preset-marquee" data-motion-preset="marquee">
        <div class="marquee-viewport" data-marquee-root="true">
          <ul class="marquee-track"><li>Brand 1</li><li>Brand 2</li></ul>
        </div>
      </section>
    `
    let nextClicks = 0
    document.querySelector('.carousel-next')?.addEventListener('click', () => {
      nextClicks += 1
    })

    runDeferredMotionScript()

    const carouselRoot = document.querySelector<HTMLElement>('[data-carousel]')
    const carouselToggle = document.querySelector<HTMLButtonElement>('[data-carousel-toggle="true"]')
    const marqueeRoot = document.querySelector<HTMLElement>('[data-marquee-root]')
    const marqueeToggle = document.querySelector<HTMLButtonElement>('[data-marquee-toggle="true"]')

    // 默认静止
    expect(carouselToggle?.getAttribute('aria-pressed')).toBe('true')
    expect(carouselToggle?.textContent?.trim()).toBe('播放')
    expect(carouselRoot?.getAttribute('data-carousel-paused')).toBe('true')
    expect(marqueeToggle?.getAttribute('aria-pressed')).toBe('true')
    expect(marqueeToggle?.textContent?.trim()).toBe('播放')
    expect(marqueeRoot?.getAttribute('data-marquee-paused')).toBe('true')

    vi.advanceTimersByTime(9000)
    expect(nextClicks).toBe(0)

    // 用户点击播放手动恢复
    carouselToggle?.click()
    expect(carouselToggle?.getAttribute('aria-pressed')).toBe('false')
    expect(carouselToggle?.textContent?.trim()).toBe('暂停')
    expect(carouselRoot?.getAttribute('data-carousel-paused')).toBe('false')
    expect(carouselRoot?.getAttribute('data-motion-user-play')).toBe('true')

    vi.advanceTimersByTime(3000)
    expect(nextClicks).toBe(1)

    marqueeToggle?.click()
    expect(marqueeToggle?.getAttribute('aria-pressed')).toBe('false')
    expect(marqueeToggle?.textContent?.trim()).toBe('暂停')
    expect(marqueeRoot?.getAttribute('data-marquee-paused')).toBe('false')
    expect(marqueeRoot?.getAttribute('data-motion-user-play')).toBe('true')

    // 静态/动效 CSS 支持手动恢复规则与 aria-live sr-only 语义
    const allCss = [...MOTION_STATIC_CSS, ...MOTION_NO_PREF_CSS].join('\n')
    expect(allCss).toContain('data-motion-user-play="true"')
  })

  it('延迟动效脚本保持自托管零外链、保留 prefers-reduced-motion 检测且 gzip 体积 <= 120 KB', () => {
    const js = buildDeferredMotionJs()
    expect(js).not.toMatch(/https?:\/\//i)
    expect(js).toContain('prefers-reduced-motion: reduce')
    const gzBytes = gzipSync(Buffer.from(js, 'utf8')).byteLength
    expect(gzBytes).toBeGreaterThan(0)
    expect(gzBytes).toBeLessThanOrEqual(MAX_DEFERRED_MOTION_BYTES)
  })
})
