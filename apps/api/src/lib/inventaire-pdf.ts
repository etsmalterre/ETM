// Renders one document of the yearly inventory (lib/pdf/InventairePdf.tsx).
// Apart from the component so the routes and the dump script share one call.

import React from 'react'
import { renderToBuffer, type DocumentProps } from '@react-pdf/renderer'
import { InventairePdf, type InventairePdfData } from './pdf/InventairePdf.js'

export async function rendreInventairePdf(data: InventairePdfData): Promise<Buffer> {
  return renderToBuffer(
    React.createElement(InventairePdf, { data }) as unknown as React.ReactElement<DocumentProps>,
  )
}
