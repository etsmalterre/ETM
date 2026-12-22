import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TexteTricobot } from './TexteTricobot'

afterEach(cleanup)
const rendu = (texte: string) => render(<TexteTricobot texte={texte} />).container

describe('TexteTricobot', () => {
  it('sets out Markdown instead of showing its signs', () => {
    const c = rendu('# Titre\n\nUn **mot** et *un autre*\n\n- a\n  - b\n\n1. un\n\n| Réf | Kg |\n|---|---:|\n| C2TEC | 12 |')
    expect(c.querySelector('strong')?.textContent).toBe('mot')
    expect(c.querySelectorAll('ul li')).toHaveLength(2)
    expect(c.querySelectorAll('ol li')).toHaveLength(1)
    expect(c.querySelector('td')?.textContent).toBe('C2TEC')
    expect(c.textContent).not.toMatch(/[#*|]/)
  })

  it('keeps the line breaks of a plain answer', () => {
    expect(rendu('Ligne une\nLigne deux').querySelectorAll('br')).toHaveLength(1)
  })

  it('reads a single tilde as « about »', () => {
    const c = rendu('Il reste ~500 kg et ~300 kg')
    expect(c.querySelector('del')).toBeNull()
    expect(c.textContent).toContain('~500 kg et ~300 kg')
  })

  it('loads no image, runs no HTML and refuses a script link', () => {
    const c = rendu('![logo](https://exemple.fr/x.png?d=1)\n\n<img src="https://exemple.fr/y.png">\n\n[clic](javascript:alert(1))')
    expect(c.querySelector('img')).toBeNull()
    expect(c.innerHTML).not.toContain('javascript:')
  })

  it('opens a link in a new tab and shows its address', () => {
    const a = rendu('[le site](https://www.etsmalterre.com)').querySelector('a')
    expect(a?.getAttribute('target')).toBe('_blank')
    expect(a?.getAttribute('title')).toBe('https://www.etsmalterre.com')
  })
})
