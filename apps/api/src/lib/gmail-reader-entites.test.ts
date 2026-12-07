import { describe, expect, it } from 'vitest'
import { decoderEntites, htmlVersTexte } from './gmail-reader.js'

// Body of the prod mail « Fwd: WG: shipping documents » (Orange webmail forward, 2026-12-07).
const FRANCITEX =
  'Isabelle&#160;\nEnvoy&#233; : 30 novembre 2026 &#224; 13:16\nWeber &#38; Heusser &#34;AG&#34;\n' +
  'De : &#60;cm@x.com&#62;\nLauterbachstra&#223;e 12'

describe('decoderEntites', () => {
  it('decodes the references of the francitex mail', () => {
    expect(decoderEntites(FRANCITEX)).toBe(
      'Isabelle \nEnvoyé : 30 novembre 2026 à 13:16\nWeber & Heusser "AG"\n' +
        'De : <cm@x.com>\nLauterbachstraße 12',
    )
  })

  it('reads hex and named references', () => {
    expect(decoderEntites('caf&#xE9; &eacute;t&eacute; &laquo;ok&raquo; &quot;a&apos;')).toBe('café été «ok» "a\'')
  })

  it('decodes once: &amp;#160; stays a reference', () => {
    expect(decoderEntites('&amp;#160; &amp;amp;')).toBe('&#160; &amp;')
  })

  it('keeps an unknown or invalid reference as typed', () => {
    expect(decoderEntites('R&D &foo; &#0; &#xD800; &#99999999;')).toBe('R&D &foo; &#0; &#xD800; &#99999999;')
  })
})

describe('htmlVersTexte', () => {
  it('decodes after stripping tags, so a decoded &lt; never becomes a tag', () => {
    expect(htmlVersTexte('<p>a &lt;b&gt;gras&lt;/b&gt; &#233;t&#233; x&nbsp;y</p>')).toBe('a <b>gras</b> été x y')
  })
})
