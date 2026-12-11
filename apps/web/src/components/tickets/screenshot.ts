// Fit the ticket screenshot under the tracker's per-file limit.
//
// A full-page PNG of a busy screen on a high-DPI monitor easily passes 5 MB;
// the modal then refused it and the ticket went out without its capture (#1460).
// Re-encode as JPEG, then scale down until it fits.

export const SCREENSHOT_MAX_BYTES = 4.5 * 1024 * 1024 // margin under the tracker's 5 MB

const JPEG_QUALITY = 0.85
const MAX_ATTEMPTS = 4

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

/** Scale factor to try next, from how far the last attempt overshot (sizes ~ pixel count). */
export function nextScale(scale: number, size: number, max: number): number {
  return scale * Math.sqrt(max / size) * 0.9
}

export async function fitScreenshot(blob: Blob, max = SCREENSHOT_MAX_BYTES): Promise<File> {
  const stamp = Date.now()
  if (blob.size <= max) return new File([blob], `capture_${stamp}.png`, { type: 'image/png' })

  const bitmap = await createImageBitmap(blob)
  try {
    let scale = 1
    let best: Blob | null = null
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) break
      // JPEG has no alpha: paint white under transparent areas.
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const jpeg = await canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY)
      if (!jpeg) break
      best = jpeg
      if (jpeg.size <= max) break
      scale = nextScale(scale, jpeg.size, max)
    }
    if (best) return new File([best], `capture_${stamp}.jpg`, { type: 'image/jpeg' })
  } finally {
    bitmap.close()
  }
  // Could not re-encode: hand back the original; the modal will say it is too big.
  return new File([blob], `capture_${stamp}.png`, { type: 'image/png' })
}
