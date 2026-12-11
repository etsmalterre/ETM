// One-off (2026-12-11, Vincent): the BL Ennoblisseur v6 prompts' defects consigne corrected IN PLACE,
// no new version (v6 is young). A version's prompts are stored in the version (`promptsProfils`,
// store.ts), so the code's consigne (bl-extraction.ts consigneDefauts, bl-profils.ts) does not reach
// v6 by itself. This script puts it there, for MATEL (`prompt`) and every dyer of `promptsProfils`:
//   - « cassures*4 » = 4 (the count after the word);
//   - a count before a length is one zone: « 2 aig sur 1m50 » = { nombre: 2, longueur_m: 1.5, zone: true };
//   - « 2 TB de 4m », « 3*2m » are distinct pieces; « 5 TB dont 2/2m »; a lone « * » is no defect.
// Only the part after SEPARATEUR_DEFAUTS changes; the BL's reading must be the code's, word for word,
// or nothing is written.
//
// ⚠️ data/agents/ is written by the API: run it with mps-api STOPPED (at the deploy, before the restart).
//
//   node --import tsx src/scripts/bl-v6-defauts-en-place.ts            # says what would change
//   node --import tsx src/scripts/bl-v6-defauts-en-place.ts --write    # writes (a .bak copy first)
//
// Idempotent: a second run finds nothing to change.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { AGENTS_DIR } from '../lib/agents/store.js'
import { BL_PROMPT_V6, partiesDuPrompt, SEPARATEUR_DEFAUTS } from '../lib/agents/bl-extraction.js'
import { PROMPTS_PROFILS_V6 } from '../lib/agents/bl-profils.js'

const write = process.argv.includes('--write')
const fichier = process.argv.find((a) => a.startsWith('--state='))?.slice(8) ?? path.join(AGENTS_DIR, 'state.json')
console.log(`${write ? 'MODE ÉCRITURE' : 'Simulation (ajouter --write pour appliquer)'} : ${fichier}`)

const state = JSON.parse(fs.readFileSync(fichier, 'utf8')) as Record<string, { versions: Array<{ version: number; prompt: string; promptsProfils?: Record<string, string> }> }>
const v6 = state['bl-ennoblisseur']?.versions.find((v) => v.version === 6)
if (!v6) { console.error('Pas de version 6 du BL Ennoblisseur.'); process.exit(1) }

/** The code's v6 prompt for a key: '' = MATEL (`prompt`). */
const duCode = (cle: string) => (cle === '' ? BL_PROMPT_V6 : PROMPTS_PROFILS_V6[cle])

let changes = 0
const corrige = (cle: string, stocke: string): string => {
  const nom = cle || 'matel'
  const code = duCode(cle)
  if (!code) throw new Error(`${nom} : pas de prompt v6 dans le code`)
  const s = partiesDuPrompt(stocke), c = partiesDuPrompt(code)
  if (s.defauts == null || c.defauts == null) throw new Error(`${nom} : pas de partie défauts`)
  if (s.lecture !== c.lecture) throw new Error(`${nom} : la lecture du BL stockée n'est pas celle du code, rien n'est écrit`)
  if (s.defauts === c.defauts) { console.log(`  ${nom} : déjà à jour`); return stocke }
  changes++
  console.log(`  ${nom} : consigne des défauts remplacée (${s.defauts.length} → ${c.defauts.length} caractères)`)
  return `${s.lecture}${SEPARATEUR_DEFAUTS}${c.defauts}`
}

const prompt = corrige('', v6.prompt)
const promptsProfils = Object.fromEntries(Object.entries(v6.promptsProfils ?? {}).map(([k, p]) => [k, corrige(k, p)]))
for (const k of Object.keys(PROMPTS_PROFILS_V6)) if (!(k in promptsProfils)) throw new Error(`${k} : absent de la v6 stockée`)

if (!changes) console.log('Rien à changer.')
else if (write) {
  fs.copyFileSync(fichier, `${fichier}.bak-${new Date().toISOString().slice(0, 10)}-bl-v6-defauts`)
  v6.prompt = prompt
  v6.promptsProfils = promptsProfils
  const tmp = `${fichier}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1))
  fs.renameSync(tmp, fichier)
  console.log(`${changes} prompt(s) écrit(s).`)
}
