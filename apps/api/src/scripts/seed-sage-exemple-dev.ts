// Seed the dev copy (mps_dev) with FICTITIOUS accounting entries, so Rapports ›
// Finance can show the entries of a compte before the real Sage folders of
// ETS Malterre and TRM may be read (forbidden for now, Vincent 2026-12-24).
//
// Everything it writes is marked as an example: the Sage folder is named
// « EXEMPLE - écritures fictives » (the screen prints that name as its source)
// and every supplier is « Fournisseur exemple N ». Nothing here comes from the
// real books except the list of comptes and their balance of the year, which
// the entries are made to add up to — so the screen's comparison with the
// balance has something true to say:
//   - most comptes: entries = balance, to the centime;
//   - one compte in 5: one more entry in « Brouillard » dated after the arrêté
//     (the gap the screen must explain);
//   - one compte in 9: no entry at all (the empty state).
//
// `sage_dossier.societe` is UNIQUE: while the example holds a société, a real
// reading of that société's folder is refused by the database. Remove the
// example first: `--retirer`.
//
// Deterministic (seeded by the compte), re-runnable: each run replaces the
// example's entries. Refuses any database but mps_dev.
// Usage: tsx --env-file=.env.development src/scripts/seed-sage-exemple-dev.ts [--societe 1|2] [--annee YYYY] [--retirer]
import type { Sql } from 'postgres'
import { mpsPg, closeMpsPg } from '../lib/mps-pg.js'
import { nomBase } from '../lib/dev-login.js'

const DOSSIER = 'EXEMPLE - écritures fictives'

interface Ligne {
  iddossier: number
  num_unic: number
  num_mouvement: number
  num_ligne: number
  date_ecriture: string
  journal: string
  compte: string
  libelle: string
  piece: string
  debit: number
  credit: number
  echeance: string | null
  lettrage: string
  date_lettrage: string | null
  analytique: string
  statut: string
}

function arg(nom: string): string | undefined {
  const i = process.argv.indexOf(nom)
  return i >= 0 ? process.argv[i + 1] : undefined
}

/** Small seeded generator (mulberry32): the same compte gets the same entries on every run. */
function aleatoire(graine: number): () => number {
  let a = graine >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const plusJours = (d: Date, j: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + j)
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']

/** Splits `total` centimes into `n` positive parts of uneven size that add up exactly. */
function repartir(total: number, n: number, rnd: () => number): number[] {
  const poids = Array.from({ length: n }, () => 0.4 + rnd())
  const somme = poids.reduce((s, p) => s + p, 0)
  const parts = poids.map((p) => Math.floor((total * p) / somme))
  parts[n - 1] += total - parts.reduce((s, p) => s + p, 0)
  return parts
}

async function main() {
  const base = nomBase(process.env.PG_CONNECTION_STRING)
  if (base !== 'mps_dev') throw new Error(`refusé : base « ${base} », seulement mps_dev`)
  const societe = Number(arg('--societe') ?? 1)
  if (societe !== 1 && societe !== 2) throw new Error('--societe 1 (ETM) ou 2 (TRM)')
  const annee = Number(arg('--annee') ?? new Date().getFullYear())
  const sql = mpsPg()

  if (process.argv.includes('--retirer')) {
    await sql.begin(async (t) => {
      const tx = t as unknown as Sql
      const [d] = await tx<{ id: number }[]>`SELECT id FROM sage_dossier WHERE nom = ${DOSSIER}`
      if (!d) return
      await tx`DELETE FROM sage_ecriture WHERE iddossier = ${d.id}`
      await tx`DELETE FROM sage_dossier WHERE id = ${d.id}`
    })
    console.log(`Exemple retiré (« ${DOSSIER} »).`)
    return
  }

  const [autre] = await sql<{ nom: string }[]>`SELECT nom FROM sage_dossier WHERE societe = ${societe} AND nom <> ${DOSSIER}`
  if (autre) throw new Error(`refusé : la société ${societe} a déjà le dossier « ${autre.nom} » ; pas d'exemple par-dessus une vraie lecture`)

  // The balance the entries must add up to: last upload of the year, class 60 to 64.
  const [arrete] = await sql<{ d: string | null }[]>`
    SELECT to_char(max(date), 'YYYY-MM-DD') AS d FROM upload_compta
    WHERE id_societe = ${societe} AND date >= ${`${annee}-01-01`} AND date < ${`${annee + 1}-01-01`}`
  if (!arrete?.d) throw new Error(`aucune balance ${annee} pour la société ${societe}`)
  const comptes = await sql<{ numero: number; libelle: string | null; montant: number }[]>`
    SELECT c.numero, c.libelle::text AS libelle, (r.debit - r.credit)::float8 AS montant
    FROM releve_compta r JOIN compte_compta c ON c.idcompte_compta = r.idcompte_compta
    WHERE r.date = ${arrete.d} AND c.id_societe = ${societe} AND c.numero >= 600000 AND c.numero < 650000
    ORDER BY c.numero`

  const [y, m, j] = arrete.d.split('-').map(Number)
  const dateArrete = new Date(y, m - 1, j)
  const debut = new Date(annee, 0, 2)
  const joursAnnee = Math.max(1, Math.round((dateArrete.getTime() - debut.getTime()) / 86_400_000))
  const aujourdhui = new Date()
  const limiteBrouillard = plusJours(dateArrete, -12)

  const lignes: Omit<Ligne, 'iddossier'>[] = []
  let unic = 0
  let mouvement = 0
  let sansEcriture = 0
  let avecEcart = 0

  /** One balanced mouvement: the charge, its TVA when there is one, and the other side. */
  const ecrire = (p: {
    date: Date
    journal: string
    compte: string
    libelle: string
    piece: string
    cents: number // > 0 = a charge (debit), < 0 = an avoir (credit)
    tva: boolean
    contre: string
    statut: string
    lettre: boolean
  }) => {
    mouvement += 1
    const ht = Math.abs(p.cents)
    const tva = p.tva ? Math.round(ht * 0.2) : 0
    const sens = p.cents >= 0
    const date = iso(p.date)
    const tiers = p.contre.startsWith('40')
    const commun = { num_mouvement: mouvement, date_ecriture: date, journal: p.journal, libelle: p.libelle, piece: p.piece, analytique: '', statut: p.statut }
    const montant = (c: number, debit: boolean) => ({ debit: debit ? c / 100 : 0, credit: debit ? 0 : c / 100 })
    let n = 0
    const pousser = (compte: string, c: number, debit: boolean, tiersLigne = false) => {
      unic += 1
      n += 1
      lignes.push({
        ...commun,
        num_unic: unic,
        num_ligne: n,
        compte,
        ...montant(c, debit),
        echeance: tiersLigne ? iso(plusJours(p.date, 30)) : null,
        lettrage: tiersLigne && p.lettre ? 'A' : '',
        date_lettrage: tiersLigne && p.lettre ? iso(plusJours(p.date, 32)) : null,
      })
    }
    pousser(p.compte, ht, sens)
    if (tva > 0) pousser('445660', tva, sens)
    pousser(p.contre, ht + tva, !sens, tiers)
  }

  comptes.forEach((c, rang) => {
    const total = Math.round(c.montant * 100)
    if (total === 0) return
    if (rang % 9 === 4) { sansEcriture += 1; return }
    const rnd = aleatoire(c.numero)
    const compte = String(c.numero)
    const nom = (c.libelle ?? '').trim() || compte
    const classe = compte.slice(0, 2)
    const statutDe = (d: Date) => (d > limiteBrouillard ? 'Brouillard' : 'Validée')

    if (classe === '64' || classe === '63') {
      // Pay and taxes on pay: one « opération diverse » a month.
      const mois = dateArrete.getMonth() + (dateArrete.getDate() >= 25 ? 1 : 0)
      const parts = repartir(Math.abs(total), Math.max(1, mois), rnd)
      parts.forEach((part, i) => {
        const date = new Date(annee, i + 1, 0)
        ecrire({
          date, journal: 'OD', compte, libelle: `Exemple - paie ${MOIS[i]} ${annee}`, piece: `OD${String(i + 1).padStart(2, '0')}`,
          cents: Math.sign(total) * part, tva: false, contre: compte.startsWith('641') ? '421000' : '431000', statut: statutDe(date), lettre: false,
        })
      })
    } else if (compte.startsWith('627')) {
      // Bank charges: straight from the bank journal, no TVA.
      const n = Math.max(1, Math.min(dateArrete.getMonth() + 1, 12))
      repartir(Math.abs(total), n, rnd).forEach((part, i) => {
        const date = new Date(annee, i, 5 + Math.floor(rnd() * 20))
        ecrire({
          date: date > dateArrete ? dateArrete : date, journal: 'BQ', compte, libelle: `Exemple - frais bancaires ${MOIS[i]}`, piece: '',
          cents: Math.sign(total) * part, tva: false, contre: '512000', statut: statutDe(date), lettre: false,
        })
      })
    } else {
      // Purchases: supplier invoices, more of them on a heavier compte, one avoir now and then.
      const euros = Math.abs(total) / 100
      const n = Math.max(1, Math.min(60, Math.round(2 + Math.sqrt(euros) / 4 + rnd() * 4)))
      const avoir = n >= 4 && rnd() < 0.35 ? Math.round(Math.abs(total) * (0.02 + rnd() * 0.05)) : 0
      const parts = repartir(Math.abs(total) + avoir, n, rnd)
      const dates = parts.map(() => plusJours(debut, Math.floor(rnd() * joursAnnee))).sort((a, b) => a.getTime() - b.getTime())
      parts.forEach((part, i) => {
        const frs = 1 + Math.floor(rnd() * 8)
        const numero = `FA${String(annee).slice(2)}${String(1000 + Math.floor(rnd() * 9000))}`
        ecrire({
          date: dates[i], journal: 'AC', compte, libelle: `Fournisseur exemple ${frs} - ${nom.toLowerCase()}`, piece: numero,
          cents: Math.sign(total) * part, tva: true, contre: `40EXE0${frs}`, statut: statutDe(dates[i]), lettre: plusJours(dates[i], 32) < aujourdhui,
        })
      })
      if (avoir > 0) {
        const date = plusJours(debut, Math.floor(rnd() * joursAnnee))
        ecrire({
          date, journal: 'AC', compte, libelle: 'Fournisseur exemple 2 - avoir sur facture', piece: `AV${String(annee).slice(2)}${String(100 + Math.floor(rnd() * 900))}`,
          cents: -Math.sign(total) * avoir, tva: true, contre: '40EXE02', statut: statutDe(date), lettre: true,
        })
      }
    }

    // The gap the screen has to explain: an entry keyed after the balance was exported.
    if (rang % 5 === 2 && plusJours(dateArrete, 3) <= aujourdhui) {
      avecEcart += 1
      ecrire({
        date: plusJours(dateArrete, 3), journal: 'AC', compte, libelle: `Fournisseur exemple 5 - ${nom.toLowerCase()} (après l'arrêté)`,
        piece: `FA${String(annee).slice(2)}9999`, cents: Math.max(1500, Math.round(Math.abs(total) * 0.04)), tva: true, contre: '40EXE05',
        statut: 'Brouillard', lettre: false,
      })
    }
  })

  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [d] = await tx<{ id: number }[]>`
      INSERT INTO sage_dossier (nom, societe) VALUES (${DOSSIER}, ${societe})
      ON CONFLICT (nom) DO UPDATE SET societe = EXCLUDED.societe RETURNING id`
    await tx`DELETE FROM sage_ecriture WHERE iddossier = ${d.id}`
    const rows: Ligne[] = lignes.map((l) => ({ ...l, iddossier: Number(d.id) }))
    for (let i = 0; i < rows.length; i += 1000) {
      await tx`INSERT INTO sage_ecriture ${tx(rows.slice(i, i + 1000))}`
    }
    await tx`UPDATE sage_dossier SET lu_le = now() WHERE id = ${d.id}`
  })

  console.log(`« ${DOSSIER} » : société ${societe}, ${annee}, balance du ${arrete.d}.`)
  console.log(`${comptes.length} comptes de charges, ${mouvement} mouvements, ${lignes.length} lignes.`)
  console.log(`${sansEcriture} comptes laissés sans écriture, ${avecEcart} avec une écriture après l'arrêté.`)
  console.log('Retirer : --retirer')
}

main()
  .catch((err) => {
    console.error((err as Error).message)
    process.exitCode = 1
  })
  .finally(() => closeMpsPg())
