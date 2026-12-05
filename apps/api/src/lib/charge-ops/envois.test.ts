import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

function fichiers(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return fichiers(p)
    return /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : []
  })
}

describe('who sent a mail (charge opérationnelle)', () => {
  // A route sends what a person composed in the send dialog. Code outside the
  // routes sends with nobody in front of it: unmarked, its mails would count as
  // a person's work on the console's « Envoyés » curves.
  it('every send outside the routes says who sends', () => {
    const oublis: string[] = []
    for (const f of fichiers(SRC)) {
      const rel = relative(SRC, f).replaceAll('\\', '/')
      if (rel.startsWith('routes/') || rel === 'lib/gmail.ts') continue
      const texte = readFileSync(f, 'utf8')
      const envois = texte.match(/\bsendMail(?:DansFil)?\(\{/g)?.length ?? 0
      const marques = texte.match(/\bexpediteur: '(?:application|tricobot)'/g)?.length ?? 0
      if (envois > marques) oublis.push(`${rel}: ${envois} send(s), ${marques} marked`)
    }
    expect(oublis).toEqual([])
  })
})
