import { describe, expect, it } from 'vitest'
import { fitScreenshot, nextScale, SCREENSHOT_MAX_BYTES } from './screenshot'

describe('fitScreenshot', () => {
  it('keeps a capture under the limit as PNG, untouched', async () => {
    const blob = new Blob([new Uint8Array(1024)], { type: 'image/png' })
    const file = await fitScreenshot(blob)
    expect(file.type).toBe('image/png')
    expect(file.size).toBe(1024)
  })
})

describe('nextScale', () => {
  it('shrinks enough for the pixel count to land under the limit', () => {
    const s = nextScale(1, 4 * SCREENSHOT_MAX_BYTES, SCREENSHOT_MAX_BYTES)
    // size ~ pixels ~ scale²: 4× too big → under half the side
    expect(s).toBeLessThan(0.5)
    expect(s * s * 4).toBeLessThan(1)
  })
})
