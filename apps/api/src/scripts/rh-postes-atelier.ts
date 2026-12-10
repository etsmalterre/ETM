/**
 * Give the Tricotage Malterre fiches already linked to a bonnetier the poste
 * of their level (2026-12-10, lib/rh-atelier.ts): Bonnetier novice, Bonnetier
 * or Régleur, read from the bonnetier (`regleur`, `idrole_employe`).
 *
 * From then on the Poste drives the workshop: a fiche whose poste is empty
 * moves nothing, so the fiches made before the rule need theirs once.
 * Only the RH poste is written, never the workshop (the level read IS the
 * workshop's).
 *
 *   node --env-file=.env.development --import tsx src/scripts/rh-postes-atelier.ts          # dry run
 *   … --write
 *
 * Targets = RH_PG_URL (the fiches) and PG_CONNECTION_STRING (the bonnetiers).
 * For production, set both in the shell before the command: `--env-file`
 * never overrides a variable already set.
 *
 * Writes a fiche whose poste is empty, or already one of the three written
 * another way (« regleur » → « Régleur »). A fiche whose poste is another text
 * (« Chef d'atelier ») is printed and left alone: picking its poste is a
 * person's call, on the fiche. Safe to run again.
 */
import { closeMpsPg, mpsPg } from '../lib/mps-pg.js'
import { POSTES_ATELIER, posteAtelier, posteDuBonnetier } from '../lib/rh-atelier.js'
import { ecrirePoste, fermerRh, journaliser, listerEmployes } from '../lib/rh-store.js'

const WRITE = process.argv.includes('--write')
const PAR = 'script-rh-postes-atelier'

async function main(): Promise<void> {
  const fiches = (await listerEmployes()).filter((e) => e.societe === 'trm' && e.idbonnetier)
  const ids = fiches.map((f) => f.idbonnetier!)
  const niveaux = new Map(
    (await mpsPg()<{ id: number; regleur: number; role: number }[]>`
      SELECT idbonnetier AS id, regleur, idrole_employe AS role FROM bonnetier WHERE idbonnetier = ANY(${ids}::bigint[])`)
      .map((b) => [b.id, b]),
  )
  let ecrits = 0
  for (const f of fiches) {
    const nom = [f.prenom, f.nom].filter(Boolean).join(' ')
    const b = niveaux.get(f.idbonnetier!)
    if (!b) {
      console.log(`  ? fiche ${f.id} (${nom}) : bonnetier ${f.idbonnetier} introuvable, laissée`)
      continue
    }
    const voulu = POSTES_ATELIER[posteDuBonnetier(b)].libelle
    const lu = posteAtelier(f.poste)
    if (f.poste === voulu) {
      console.log(`  = fiche ${f.id} (${nom}) : ${voulu}`)
      continue
    }
    if (f.poste.trim() !== '' && !lu) {
      console.log(`  ! fiche ${f.id} (${nom}) : poste « ${f.poste} » laissé (le bonnetier dit ${voulu}), à choisir sur la fiche`)
      continue
    }
    if (lu && POSTES_ATELIER[lu].libelle !== voulu) {
      console.log(`  ! fiche ${f.id} (${nom}) : poste « ${f.poste} », le bonnetier dit ${voulu} : laissé, la fiche décide à son prochain enregistrement`)
      continue
    }
    console.log(`  ${WRITE ? '+' : '~'} fiche ${f.id} (${nom}) : « ${f.poste} » → ${voulu}`)
    if (WRITE) {
      await ecrirePoste(f.id, voulu, PAR)
      await journaliser(PAR, 'poste_atelier', `${f.id}:${voulu}`)
      ecrits++
    }
  }
  console.log(WRITE ? `${ecrits} fiche(s) écrite(s).` : 'Essai : rien n’est écrit (--write pour écrire).')
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(async () => {
    await fermerRh()
    await closeMpsPg()
  })
