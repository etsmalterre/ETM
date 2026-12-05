/**
 * Link the RH fiches of Tricotage Malterre to their bonnetier, by name:
 * `rh.employe.idbonnetier` (lib/rh-bonnetier.ts).
 *
 * Once linked, the fiche's photo is the bonnetier's photo everywhere in the
 * workshop (atelier phones, pointeuse, TRS, Prime, Visitage), and a fiche
 * without a photo adopts the one `mps.bonnetier.photo` holds: that is how the
 * existing photos enter RH. Same path as the fiche's « Bonnetier » field
 * (lib/rh-bonnetier-lien.ts `lierBonnetier`).
 *
 *   node --env-file=.env.development --import tsx src/scripts/rh-lier-bonnetiers.ts          # dry run
 *   … --write
 *
 * Targets = RH_PG_URL (the fiches) and the API's own database (the
 * bonnetiers). For production, set both in the shell before the command:
 * `--env-file` never overrides a variable already set.
 *
 * Links a TRM fiche that has no link when exactly ONE bonnetier who is not
 * archived bears its first name (and its surname when both have one) and no
 * fiche holds him. Everything else is printed and left to a person: the
 * fiche's « Bonnetier » field in the console. Safe to run again: a linked
 * fiche is skipped. Undo = clear the field on the fiche (an adopted photo
 * stays on the fiche; remove it there if it is not wanted).
 */
import { closeConnection } from '../lib/hfsql-auto.js'
import { selectBonnetiers } from '../lib/production-trm.js'
import { fermerRh, journaliser, listerEmployes } from '../lib/rh-store.js'
import { lierBonnetier } from '../lib/rh-bonnetier-lien.js'
import { messageRefusLien, proposerLiens, type BonnetierALier, type SansLien } from '../lib/rh-bonnetier.js'

const WRITE = process.argv.includes('--write')
const PAR = 'script-rh-lier-bonnetiers'

const nomDe = (x: { prenom: string; nom: string }) => [x.prenom, x.nom].filter(Boolean).join(' ').trim()
const bonnetierDe = (b: BonnetierALier) => `bonnetier ${b.id} (${nomDe(b)})`

function pourquoi(s: SansLien): string {
  switch (s.raison) {
    case 'aucun': return 'aucun bonnetier en activité de ce nom'
    case 'plusieurs': return `plusieurs bonnetiers de ce nom : ${s.candidats.map(bonnetierDe).join(', ')}`
    case 'deja_lie': return `${bonnetierDe(s.bonnetier)} est déjà lié à la fiche ${s.idFiche}`
    case 'dispute': return `plusieurs fiches sans lien correspondent à ${bonnetierDe(s.bonnetier)}`
  }
}

async function main(): Promise<void> {
  const cible = (process.env.RH_PG_URL ?? '').replace(/:\/\/([^:@/]+)(:[^@]*)?@/, '://$1@')
  console.log(`${WRITE ? '── ÉCRITURE' : '── DRY RUN (--write pour écrire)'} : ${cible || 'RH_PG_URL absent'}`)

  const [fiches, bonnetiers] = await Promise.all([listerEmployes(), selectBonnetiers()])
  const trm = fiches.filter((f) => f.societe === 'trm')
  const dejaLiees = trm.filter((f) => f.idbonnetier)
  console.log(`${trm.length} fiches Tricotage Malterre, dont ${dejaLiees.length} déjà liées ; ${bonnetiers.filter((b) => !b.archive).length} bonnetiers en activité sur ${bonnetiers.length}.`)

  const { liens, sansLien } = proposerLiens(fiches, bonnetiers)

  console.log(`\nÀ lier (${liens.length}) :`)
  let ecrits = 0
  let adoptees = 0
  for (const { fiche, bonnetier } of liens) {
    const ligne = `  fiche ${fiche.id} (${nomDe(fiche)}) → ${bonnetierDe(bonnetier)}`
    if (!WRITE) {
      console.log(`${ligne}${fiche.photoMaj ? ' · garde sa photo RH' : ' · adopterait sa photo, s’il en a une'}`)
      continue
    }
    const r = await lierBonnetier(fiche.id, bonnetier.id, PAR)
    if (!r.ok) {
      console.log(`${ligne} · REFUSÉ : ${messageRefusLien(r.refus)}`)
      continue
    }
    await journaliser(PAR, 'lien_bonnetier', `${fiche.id}:${bonnetier.id}${r.photoAdoptee ? ':photo_adoptee' : ''}`)
    ecrits++
    if (r.photoAdoptee) adoptees++
    console.log(`${ligne} · lié${r.photoAdoptee ? ', photo adoptée' : fiche.photoMaj ? ', garde sa photo RH' : ', sans photo'}`)
  }

  console.log(`\nSans correspondance (${sansLien.length}), à lier à la main sur la fiche :`)
  for (const s of sansLien) console.log(`  fiche ${s.fiche.id} (${nomDe(s.fiche)}) : ${pourquoi(s)}`)

  console.log(WRITE
    ? `\nÉcrit : ${ecrits} lien${ecrits > 1 ? 's' : ''}, ${adoptees} photo${adoptees > 1 ? 's' : ''} adoptée${adoptees > 1 ? 's' : ''}.`
    : `\nRien n’a été écrit. ${liens.length} lien${liens.length > 1 ? 's' : ''} possible${liens.length > 1 ? 's' : ''}.`)
}

main()
  .then(() => 0, (err) => {
    console.error(`ÉCHEC : ${err instanceof Error ? err.message : String(err)}`)
    return 1
  })
  .then(async (code) => {
    await fermerRh()
    await closeConnection()
    process.exit(code)
  })
