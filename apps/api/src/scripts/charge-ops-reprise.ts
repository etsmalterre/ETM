// Console › « Charge opérationnelle »: the one-off reprise of the history
// (lib/charge-ops/). Mail headers since 2025-01-01 for the four followed
// mailboxes, month by month, and the journal's writes since 2026-10-06.
// Idempotent (upsert, day-by-day rebuild): a run cut short is run again.
//
//   npx tsx src/scripts/charge-ops-reprise.ts                 # dry run: counts the mails per month, writes nothing
//   npx tsx src/scripts/charge-ops-reprise.ts --write         # mails + journal
//   npx tsx src/scripts/charge-ops-reprise.ts --write --mails --boite contact@etsmalterre.com --depuis 2026-11-01
//   npx tsx src/scripts/charge-ops-reprise.ts --write --journal
//   npx tsx src/scripts/charge-ops-reprise.ts --rapport       # the raw tables, from the database only
//
//   --tout-relire   read again the mails already stored (a rule of regles.ts changed)
//
// ⚠️ READ-ONLY on Gmail (the Superviseur's gmail.readonly client), headers
// only. It prints counts, never a subject nor an address: these are people's
// mailboxes. Needs GOOGLE_SERVICE_ACCOUNT_KEY_FILE; on a dev machine pass it on
// the command line, never in .env.development (the same variable would let a
// dev API send real mail).
//
// What the reprise cannot give: when a mail was archived (Gmail only knows the
// present state). An archived mail it reads has `archive_le` NULL.
import '../load-env.js'
import { agregerActivite } from '../lib/charge-ops/activite.js'
import { BOITES_CHARGE, REPRISE_JOURNAL_DEPUIS, REPRISE_MAILS_DEPUIS } from '../lib/charge-ops/boites.js'
import { boiteErreur, releverBoite } from '../lib/charge-ops/mails.js'
import { fenetresMois } from '../lib/charge-ops/regles.js'
import { closeMpsPg, mpsPg } from '../lib/mps-pg.js'

const args = process.argv.slice(2)
const drapeau = (n: string) => args.includes(n)
const valeur = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined)

const write = drapeau('--write')
const seulMails = drapeau('--mails')
const seulJournal = drapeau('--journal')
const faireMails = !drapeau('--rapport') && (seulMails || !seulJournal)
const faireJournal = !drapeau('--rapport') && (seulJournal || !seulMails)
const boites = valeur('--boite') ? [valeur('--boite')!.toLowerCase()] : [...BOITES_CHARGE]
const depuis = valeur('--depuis')

const url = process.env.PG_CONNECTION_STRING
if (!url) {
  console.error('PG_CONNECTION_STRING is not set.')
  process.exit(1)
}
const u = new URL(url)
console.log(`Database: ${u.pathname.replace(/^\//, '')} on ${u.host}${write ? '' : ' (dry run: nothing is written)'}`)

const mois = (ms: number) => new Date(ms).toISOString().slice(0, 7)
let echecs = 0

async function reprendreMails(): Promise<void> {
  const debut = Date.parse(`${depuis ?? REPRISE_MAILS_DEPUIS}T00:00:00Z`)
  const fenetres = fenetresMois(debut, Date.now())
  for (const boite of boites) {
    if (!BOITES_CHARGE.includes(boite)) {
      console.error(`${boite} is not a followed mailbox (lib/charge-ops/boites.ts).`)
      echecs++
      continue
    }
    console.log(`\n${boite}`)
    let total = 0
    for (const f of fenetres) {
      try {
        // vuLe null: the reprise never dates an archive.
        const r = await releverBoite(boite, f.debut, f.fin, { vuLe: null, toutRelire: drapeau('--tout-relire'), ecrire: write })
        total += r.listes
        console.log(`  ${mois(f.debut)}  ${String(r.listes).padStart(6)} listed  ${String(r.ecrits).padStart(6)} ${write ? 'written' : 'to read'}`)
      } catch (err) {
        echecs++
        console.error(`  ${mois(f.debut)}  KO  ${boiteErreur(boite, err)}`)
        // An unreadable mailbox fails every month the same way.
        if (/refusée|introuvable|GOOGLE_SERVICE_ACCOUNT_KEY_FILE/.test(boiteErreur(boite, err))) break
      }
    }
    console.log(`  total ${total}`)
  }
}

async function reprendreJournal(): Promise<void> {
  const a = await agregerActivite({ depuis: depuis ?? REPRISE_JOURNAL_DEPUIS, ecrire: write })
  console.log(
    a.debut
      ? `\nJournal: ${a.debut} to ${a.fin}, ${a.lignes} row(s) of activite_jour, ${a.ecritures} write(s), ${a.propositions} Tricobot proposal(s)${write ? '' : ' (not written)'}`
      : '\nJournal: no whole day to aggregate.',
  )
}

function table(titre: string, rows: Record<string, unknown>[]): void {
  console.log(`\n## ${titre}`)
  if (!rows.length) return console.log('(none)')
  const cols = Object.keys(rows[0])
  const txt = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v))
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => txt(r[c]).length)))
  const ligne = (xs: string[]) => xs.map((x, i) => (i === 0 ? x.padEnd(w[i]) : x.padStart(w[i]))).join('  ')
  console.log(ligne(cols))
  for (const r of rows) console.log(ligne(cols.map((c) => txt(r[c]))))
}

/** The raw tables Vincent reviews before any screen is drawn. Counts only. */
async function rapport(): Promise<void> {
  const sql = mpsPg()
  table('Mails per mailbox and month', await sql`
    SELECT boite, to_char(le AT TIME ZONE 'Europe/Paris', 'YYYY-MM') AS mois,
      count(*) FILTER (WHERE sens = 'recu') AS recus,
      count(*) FILTER (WHERE sens = 'recu' AND automatique) AS recus_auto,
      count(*) FILTER (WHERE sens = 'recu' AND interne AND NOT automatique) AS recus_internes,
      count(*) FILTER (WHERE sens = 'recu' AND NOT interne AND NOT automatique) AS recus_externes,
      count(*) FILTER (WHERE sens = 'envoye') AS envoyes,
      count(*) FILTER (WHERE sens = 'envoye' AND interne) AS envoyes_internes,
      count(*) FILTER (WHERE sens = 'recu' AND NOT archive) AS en_boite,
      count(*) FILTER (WHERE prepare_par_tricobot) AS prepares_tricobot
    FROM mail_flux GROUP BY 1, 2 ORDER BY 1, 2`)
  table('Mails per mailbox, working day average per year', await sql`
    SELECT boite, to_char(le AT TIME ZONE 'Europe/Paris', 'YYYY') AS annee,
      count(DISTINCT (le AT TIME ZONE 'Europe/Paris')::date) FILTER (WHERE extract(isodow FROM le AT TIME ZONE 'Europe/Paris') < 6) AS jours_ouvres,
      round(count(*) FILTER (WHERE sens = 'recu' AND NOT automatique AND extract(isodow FROM le AT TIME ZONE 'Europe/Paris') < 6)::numeric
        / NULLIF(count(DISTINCT (le AT TIME ZONE 'Europe/Paris')::date) FILTER (WHERE extract(isodow FROM le AT TIME ZONE 'Europe/Paris') < 6), 0), 1) AS recus_hors_auto_par_jour,
      round(count(*) FILTER (WHERE sens = 'envoye' AND extract(isodow FROM le AT TIME ZONE 'Europe/Paris') < 6)::numeric
        / NULLIF(count(DISTINCT (le AT TIME ZONE 'Europe/Paris')::date) FILTER (WHERE extract(isodow FROM le AT TIME ZONE 'Europe/Paris') < 6), 0), 1) AS envoyes_par_jour
    FROM mail_flux GROUP BY 1, 2 ORDER BY 1, 2`)
  table('Writes per account and month', await sql`
    SELECT CASE WHEN a.idutilisateur = 0 THEN 'Tricobot' ELSE COALESCE(NULLIF(trim(concat(u.prenom, ' ', u.nom)), ''), u.identifiant::text, a.idutilisateur::text) END AS compte,
      COALESCE(u.type_compte, CASE WHEN a.idutilisateur = 0 THEN 'agent' END) AS type, a.app, to_char(a.jour, 'YYYY-MM') AS mois,
      count(DISTINCT a.jour) AS jours, sum(a.ecritures) AS ecritures, sum(a.gestes) AS gestes, sum(a.refus) AS refus, sum(a.propositions) AS propositions
    FROM activite_jour a LEFT JOIN utilisateur u ON u.idutilisateur = a.idutilisateur
    GROUP BY 1, 2, 3, 4 ORDER BY 1, 3, 4`)
  table('Writes per account and screen (whole period)', await sql`
    SELECT CASE WHEN a.idutilisateur = 0 THEN 'Tricobot' ELSE COALESCE(NULLIF(trim(concat(u.prenom, ' ', u.nom)), ''), u.identifiant::text, a.idutilisateur::text) END AS compte,
      a.app, a.ecran, count(DISTINCT a.jour) AS jours, sum(a.ecritures) AS ecritures, sum(a.gestes) AS gestes, sum(a.refus) AS refus, sum(a.propositions) AS propositions
    FROM activite_jour a LEFT JOIN utilisateur u ON u.idutilisateur = a.idutilisateur
    GROUP BY 1, 2, 3 ORDER BY 1, 5 DESC, 3`)
}

try {
  if (faireMails) await reprendreMails()
  if (faireJournal) await reprendreJournal()
  if (drapeau('--rapport')) await rapport()
} catch (err) {
  console.error('Reprise failed:', err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await closeMpsPg()
}
if (echecs) process.exitCode = 1
