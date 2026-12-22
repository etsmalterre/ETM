/**
 * Guard of the yearly inventory (Console Administration › Inventaire:
 * lib/inventaire.ts, lib/inventaire-arrete.ts, lib/pdf/InventairePdf.tsx).
 *
 *   npx tsx src/scripts/check-inventaire.ts            read-only
 *   npx tsx src/scripts/check-inventaire.ts --essai    + a trial arrêté dated
 *       today, checked then deleted (refused in production: it would write
 *       `inventaire_compta` and the GED, even for a minute)
 *
 * WHAT IS CHECKED
 *
 *  1. The line detail is the valuation: `valoriserStockDetail` and
 *     `valoriserStock` give the same totals to the bit (variation-stock.ts and
 *     the finance screens read the second), and each état is the sum of its
 *     lines.
 *  2. Every line can be printed: a magasin, a reference, a lot or piece number.
 *     The escrime (MFProd's API, which must answer) is one more état.
 *  3. The four WinDev closings are there with their four archived PDFs, and
 *     serve THREE documents: the two tombé de métier prints come as one PDF,
 *     whose sheets are the sum of both.
 *  4. Every console arrêté holds together: its frozen lines add up to its
 *     four états, its `inventaire_compta` rows carry the same figures in kg
 *     (`unite = 1`), its documents are in the GED under their names and
 *     types (fil 9, tm 34, fini 12, escrime 35), one PDF each.
 *  5. The documents print on the sheets planned (inventaire-pages.ts): the
 *     four are rendered from the stock as it is, nothing is stored.
 *  6. One inventory per year; a WinDev closing or a past year is locked and
 *     lists no problem; an open one lists its problems (cost incomplete,
 *     weight at 0, no date, coloris unknown), each with its sentence and its
 *     link, and `aVerifier` counts those not verified.
 *  7. --essai (dev): the year's open inventory is REGENERATED under its own
 *     author (same date, same id; no document, compta row nor verification
 *     more or less), a second inventory in the year is refused, « vérifié »
 *     goes and comes back. Without an inventory this year: arrêter, the same
 *     checks, supprimer, and the database is back as it was.
 */
import '../load-env.js'
import { PDFDocument } from 'pdf-lib'
import { closeConnection } from '../lib/hfsql-auto.js'
import { closeMpsPg, mpsPg } from '../lib/mps-pg.js'
import { valoriserStock, valoriserStockDetail } from '../lib/valorisation-stock.js'
import {
  ARCHIVES_WINDEV, DOCS_INVENTAIRE, DOCUMENTS, NATURES_PROBLEME, TYPES_ERP, TYPES_INVENTAIRE, TYPE_STOCK, anneeDe,
  lignesDuDocument, nomArchiveWindev, nomDocument, resteAVerifier, sommer, versLigneInventaire, type TypeInventaire,
  type TypeStock,
} from '../lib/inventaire.js'
import {
  ArreteExistant, arreter, documentInventaire, lignesDuDocumentGelees, lignesInventaire, listerInventaires,
  marquerVerifie, problemesInventaire, regenerer, supprimerInventaire, valoriser,
} from '../lib/inventaire-arrete.js'
import { rendreInventairePdf } from '../lib/inventaire-pdf.js'
import { paginer } from '../lib/pdf/inventaire-pages.js'
import { aujourdhuiParis } from '../lib/rh-depart.js'

const ESSAI = process.argv.includes('--essai')
const eur = (v: number) => Math.round(v).toLocaleString('fr-FR')
/** Rounding tolerance: amounts are doubles summed in different orders. */
const EPS = 0.01

let failures = 0
function check(ok: boolean, label: string, detail = '') {
  if (ok) { console.log(`  ✓ ${label}`); return }
  console.log(`  ✗ ${label}${detail ? ` : ${detail}` : ''}`)
  failures++
}
/** Parsed, never grepped: a PDF put together by pdf-lib keeps its page objects
 *  in compressed streams. */
const pages = async (pdf: Buffer) => (await PDFDocument.load(pdf)).getPageCount()
const estPdf = (b: Buffer | undefined) => !!b && b.subarray(0, 4).toString('latin1') === '%PDF'
const SUJETS: Record<TypeInventaire, string> = {
  fil: 'Stock de fil', tm_dispo: 'Tombé de métier disponible', tm_en_cours: 'Tombé de métier en ennoblissement', fini: 'Stock fini',
  escrime: 'Stock escrime (MFProd)',
}

async function main() {
  const db = mpsPg()
  const date = aujourdhuiParis()
  const asOf = date.replace(/-/g, '')

  // 1. Detail = valuation
  console.log(`Stock valorisé au ${date}`)
  const [simple, detail] = [await valoriserStock(asOf), await valoriserStockDetail(asOf)]
  check(JSON.stringify(simple) === JSON.stringify(detail.valorisation),
    'le détail et valoriserStock() donnent les mêmes totaux, au bit près')
  const { inventaire, lignes } = await valoriser(date)
  for (const etat of inventaire.etats) {
    // The escrime is MFProd's: its lines are the only source there is here.
    const t = etat.type === 'escrime'
      ? { ...sommer(lignes.escrime.map(versLigneInventaire)), incompletes: lignes.escrime.filter((l) => l.incomplete).length }
      : simple.types.find((x) => x.type === etat.type)!
    console.log(`  ${SUJETS[etat.type].padEnd(34)} ${String(etat.lignes).padStart(5)} lignes ${eur(etat.poids).padStart(7)} ${etat.type === 'escrime' ? 'u.' : 'kg'}` +
      `  achat ${eur(etat.brut).padStart(8)} €  actuelle ${eur(etat.net).padStart(8)} €  ${etat.magasins.length} magasin(s), ${etat.incompletes} coût(s) incomplet(s)`)
    check(etat.lignes === t.lignes && etat.incompletes === t.incompletes &&
      Math.abs(etat.poids - t.poids) < EPS && Math.abs(etat.brut - t.brut) < EPS && Math.abs(etat.net - t.net) < EPS,
      `${etat.type} : l'état est la somme de ses lignes`)
    const m = etat.magasins.reduce((s, x) => ({ l: s.l + x.lignes, b: s.b + x.brut, n: s.n + x.net }), { l: 0, b: 0, n: 0 })
    check(m.l === etat.lignes && Math.abs(m.b - etat.brut) < EPS && Math.abs(m.n - etat.net) < EPS,
      `${etat.type} : les sous-totaux par magasin font le total`)
  }
  console.log(`  TOTAL ${eur(inventaire.total.poids)} kg  achat ${eur(inventaire.total.brut)} €  actuelle ${eur(inventaire.total.net)} €`)

  // 2. Every line can be printed
  const toutes = TYPES_INVENTAIRE.flatMap((t) => lignes[t])
  check(toutes.every((l) => l.magasin !== ''), 'chaque ligne a un magasin')
  // An accessory without a purchase order has no number.
  const sansNumero = toutes.filter((l) => l.numero === '' && l.unite !== 'pièce').length
  check(sansNumero === 0, 'chaque ligne a un numéro de lot ou de pièce', `${sansNumero} sans`)
  check(toutes.every((l) => l.reference !== ''), 'chaque ligne a une référence',
    `${toutes.filter((l) => l.reference === '').length} sans`)
  const sansColoris = toutes.filter((l) => !l.reference.includes(' - ')).length
  if (sansColoris > 0) console.log(`  · ${sansColoris} ligne(s) sans coloris connu (référence seule)`)
  const inconnus = toutes.filter((l) => /^Magasin n° /.test(l.magasin)).length
  check(inconnus === 0, 'chaque magasin a un nom', `${inconnus} ligne(s) sur un magasin sans fiche`)

  // 3 & 4. The stored arrêtés
  const arretes = await listerInventaires()
  console.log(`\n${arretes.length} arrêté(s) enregistré(s)`)
  for (const d of ['2022-12-23', '2023-12-22', '2024-12-27', '2025-12-31']) {
    const a = arretes.find((x) => x.date === d)
    check(!!a && a.source === 'windev' && !a.aDesLignes, `clôture WinDev du ${d} présente`)
    check(!!a && a.verrouille && a.aVerifier === 0 && ((await problemesInventaire(a?.id ?? 0)) ?? [0]).length === 0,
      `  ${d} : verrouillée, aucune ligne à vérifier`)
    if (!a) continue
    check(a.total.brut > 0 && a.total.net > 0, `  ${d} : total ${eur(a.total.brut)} € / ${eur(a.total.net)} €`)
    // What WinDev filed: one PDF per état, found by name.
    const archives = await db<{ type: TypeStock; pages: Buffer | null }[]>`
      SELECT x.type, g.fichier AS pages
      FROM (VALUES ${db(TYPES_ERP.map((t) => [t, ARCHIVES_WINDEV[t].typeDoc, nomArchiveWindev(t, d)] as const))}) AS x (type, idtype_doc, nom)
      LEFT JOIN ged g ON g.idtype_doc = x.idtype_doc::int AND g.nom = x.nom`
    const feuilles = {} as Record<TypeStock, number>
    for (const t of TYPES_ERP) {
      const f = archives.find((x) => x.type === t)?.pages
      feuilles[t] = f && estPdf(Buffer.from(f)) ? await pages(Buffer.from(f)) : 0
    }
    check(!a.documents.escrime, `  ${d} : pas de document escrime (WinDev n'en faisait pas)`)
    for (const doc of DOCS_INVENTAIRE) {
      if (doc === 'escrime') continue
      const typesWindev = DOCUMENTS[doc].types.filter((t): t is TypeStock => t !== 'escrime')
      const t0 = Date.now()
      const servi = await documentInventaire(a.id!, doc)
      const ms = Date.now() - t0
      const attendues = typesWindev.reduce((n, t) => n + feuilles[t], 0)
      const servies = estPdf(servi?.fichier) ? await pages(servi!.fichier) : 0
      check(a.documents[doc] && attendues > 0 && servies === attendues && servi?.nom === nomDocument(doc, d),
        `  ${d} ${doc} : un PDF de ${attendues} feuille(s) (${typesWindev.map((t) => `${nomArchiveWindev(t, d)} ${feuilles[t]}`).join(' + ')}, ${ms} ms)`,
        servi ? `${servies} feuille(s) servie(s) sous ${servi.nom}` : 'absent')
    }
  }
  const annees = arretes.map((a) => anneeDe(a.date))
  check(new Set(annees).size === annees.length, 'un seul inventaire par année', annees.join(', '))
  for (const a of arretes.filter((x) => x.source === 'console')) {
    console.log(`  arrêté console du ${a.date} (n° ${a.id}, ${a.arretePar?.nom ?? '?'}${a.verrouille ? ', verrouillé' : ''})`)
    await verifierArrete(a.id!, a.date)
  }

  // 5. Sheets printed = sheets planned
  console.log('\nDocuments (rendus depuis le stock du jour, rien n’est enregistré)')
  for (const doc of DOCS_INVENTAIRE) {
    const ls = lignesDuDocument(doc, toutes).map(versLigneInventaire)
    const t0 = Date.now()
    const pdf = await rendreInventairePdf({ doc, date, lignes: ls })
    const prevues = paginer(doc, ls).length
    const ms = Date.now() - t0
    const imprimees = await pages(pdf)
    check(imprimees === prevues, `${doc} : ${ls.length} lignes, ${prevues} feuille(s) prévue(s), ${imprimees} imprimée(s) (${ms} ms)`)
  }

  // 6. A trial on dev: the year's inventory regenerated, or one made and removed
  if (ESSAI) {
    const compter = async () => JSON.stringify((await db`
      SELECT (SELECT count(*)::int FROM ged) AS ged,
             (SELECT count(*)::int FROM inventaire_compta) AS compta,
             (SELECT count(*)::int FROM inventaire_arrete) AS arretes,
             (SELECT count(*)::int FROM inventaire_arrete_etat) AS etats,
             (SELECT count(*)::int FROM inventaire_arrete_document) AS documents,
             (SELECT count(*)::int FROM inventaire_verification) AS verifications`)[0])
    const refuseUnSecond = async () => {
      let message = ''
      try { await arreter(date, { id: 0, nom: 'check-inventaire' }) } catch (e) { message = e instanceof ArreteExistant ? e.message : '' }
      check(message === `Un inventaire existe déjà pour ${anneeDe(date)}.`, 'un second inventaire dans l’année est refusé', message)
    }
    /** « Vérifié » then taken back on the first problem still to check. */
    const allerRetour = async (id: number, par: { id: number; nom: string }) => {
      const avant = (await problemesInventaire(id)) ?? []
      const cible = avant.find((p) => !p.verifie)
      if (!cible) { console.log('  · aucune ligne à vérifier : aller-retour « vérifié » sauté'); return }
      const marque = await marquerVerifie(id, cible.cle, par)
      const apresMarque = (await listerInventaires()).find((x) => x.id === id)?.aVerifier
      const repris = await marquerVerifie(id, cible.cle, null)
      const apres = (await listerInventaires()).find((x) => x.id === id)?.aVerifier
      check(typeof marque === 'object' && marque.verifie?.par.nom === par.nom && apresMarque === resteAVerifier(avant) - 1 &&
        typeof repris === 'object' && repris.verifie === null && apres === resteAVerifier(avant),
        `« vérifié » puis repris sur ${cible.cle} : ${resteAVerifier(avant)} → ${apresMarque} → ${apres} à vérifier`)
    }
    const ouvert = arretes.find((a) => a.source === 'console' && !a.verrouille)
    if (process.env.NODE_ENV === 'production') {
      check(false, 'essai refusé en production')
    } else if (ouvert) {
      // One inventory per year: the trial is the REGENERATION of the year's own
      // (same date, same id, same author), never a second one beside it.
      console.log(`\nEssai : régénérer l’inventaire du ${ouvert.date} (n° ${ouvert.id})`)
      const par = ouvert.arretePar ?? { id: 0, nom: 'check-inventaire' }
      const avant = await compter()
      const aVerifierAvant = ouvert.aVerifier
      const t0 = Date.now()
      const r = await regenerer(ouvert.id!, par)
      console.log(`  régénéré en ${Date.now() - t0} ms`)
      check(typeof r === 'object' && r.id === ouvert.id && r.date === ouvert.date && r.arretePar?.nom === par.nom,
        'même date, même numéro, même auteur')
      await verifierArrete(ouvert.id!, ouvert.date)
      check((await compter()) === avant, 'ni document, ni ligne comptable, ni vérification en plus ou en moins', `${avant} → ${await compter()}`)
      check(typeof r === 'object' && r.aVerifier === aVerifierAvant, `toujours ${aVerifierAvant} ligne(s) à vérifier (le stock n’a pas bougé)`,
        typeof r === 'object' ? `${r.aVerifier}` : String(r))
      await refuseUnSecond()
      await allerRetour(ouvert.id!, par)
    } else if (arretes.some((a) => anneeDe(a.date) === anneeDe(date))) {
      console.log(`\nEssai : l’inventaire de ${anneeDe(date)} est verrouillé, rien à essayer`)
    } else {
      console.log('\nEssai : arrêter puis supprimer')
      const avant = await compter()
      const t0 = Date.now()
      const a = await arreter(date, { id: 0, nom: 'check-inventaire' })
      console.log(`  arrêté n° ${a.id} en ${Date.now() - t0} ms`)
      try {
        await verifierArrete(a.id!, date)
        await refuseUnSecond()
        await allerRetour(a.id!, { id: 0, nom: 'check-inventaire' })
      } finally {
        check((await supprimerInventaire(a.id!)) === 'ok', 'arrêté d’essai supprimé')
      }
      check((await compter()) === avant, 'la base est revenue à son état initial', `${avant} → ${await compter()}`)
    }
  }

  console.log(failures === 0 ? '\n✓ OK' : `\n✗ ${failures} échec(s)`)
  if (failures) process.exitCode = 1
}

/** A console arrêté holds together: lines, états, compta rows, documents. */
async function verifierArrete(id: number, date: string) {
  const db = mpsPg()
  const a = (await listerInventaires()).find((x) => x.id === id)
  if (!a) { check(false, `arrêté ${id} relu`); return }
  const compta = await db<{ t: number; brut: number; net: number; kg: number; unite: number }[]>`
    SELECT idtype_stock AS t, prix_achat AS brut, valeur_deprecie AS net, quantite AS kg, unite
    FROM inventaire_compta WHERE date = ${date}`
  check(compta.length === 4, `  ${date} : 4 lignes dans inventaire_compta`, `${compta.length}`)
  for (const e of a.etats) {
    const ls = (await lignesInventaire(id, e.type)) ?? []
    const s = ls.reduce((t, l) => ({ kg: t.kg + l.poids, b: t.b + l.brut, n: t.n + l.net }), { kg: 0, b: 0, n: 0 })
    check(ls.length === e.lignes && Math.abs(s.kg - e.poids) < EPS && Math.abs(s.b - e.brut) < EPS && Math.abs(s.n - e.net) < EPS,
      `  ${date} ${e.type} : ${ls.length} lignes figées font l'état (${eur(e.brut)} € / ${eur(e.net)} €)`)
    if (e.type === 'escrime') continue // never in inventaire_compta
    const c = compta.find((x) => x.t === TYPE_STOCK[e.type as TypeStock])
    check(!!c && c.unite === 1 && Math.abs(c.brut - e.brut) < EPS && Math.abs(c.net - e.net) < EPS && Math.abs(c.kg - e.poids) < EPS,
      `  ${date} ${e.type} : inventaire_compta porte les mêmes chiffres, en kg`)
  }
  const ged = await db<{ doc: string; idtype_doc: number; nom: string }[]>`
    SELECT d.doc, g.idtype_doc, g.nom::text AS nom
    FROM inventaire_arrete_document d JOIN ged g ON g.idged = d.idged WHERE d.idarrete = ${id}`
  // Made before 2026-12-22: no escrime until it is regenerated.
  const docs = DOCS_INVENTAIRE.filter((doc) => doc !== 'escrime' || a.documents.escrime)
  if (docs.length < 4) console.log(`  · ${date} : sans escrime, à régénérer pour l'ajouter`)
  check(ged.length === docs.length, `  ${date} : ${docs.length} documents dans la GED`, `${ged.length}`)
  for (const doc of docs) {
    const g = ged.filter((x) => x.doc === doc)
    const servi = await documentInventaire(id, doc)
    const ls = (await lignesDuDocumentGelees(id, doc)) ?? []
    const attendues = DOCUMENTS[doc].types.reduce((n, t) => n + (a.etats.find((e) => e.type === t)?.lignes ?? 0), 0)
    check(a.documents[doc] && g.length === 1 && g[0].idtype_doc === DOCUMENTS[doc].typeDoc && g[0].nom === nomDocument(doc, date),
      `  ${date} ${doc} : ${nomDocument(doc, date)} sous le type ${DOCUMENTS[doc].typeDoc}`, g.map((x) => `${x.nom} (${x.idtype_doc})`).join(', '))
    const servies = estPdf(servi?.fichier) ? await pages(servi!.fichier) : 0
    check(ls.length === attendues && servies === paginer(doc, ls).length,
      `  ${date} ${doc} : ${ls.length} lignes sur ${servies} feuille(s), comme prévu`)
  }
  // Its problems, read on its frozen lines.
  const problemes = (await problemesInventaire(id)) ?? []
  if (a.verrouille) {
    check(problemes.length === 0 && a.aVerifier === 0, `  ${date} : verrouillé, aucune ligne à vérifier`)
    return
  }
  const n = (nature: string) => problemes.filter((p) => p.nature === nature).length
  console.log(`  ${date} : ${problemes.length} problème(s), ${NATURES_PROBLEME.map((x) => `${x} ${n(x)}`).join(', ')} ; ` +
    `${problemes.filter((p) => p.verifie).length} vérifié(s), ${problemes.filter((p) => p.corrigeable).length} corrigeable(s) à l'écran`)
  check(n('cout_incomplet') === a.etats.reduce((t, e) => t + e.incompletes, 0),
    `  ${date} : autant de coûts incomplets que les états en comptent`)
  check(new Set(problemes.map((p) => p.cle)).size === problemes.length, `  ${date} : une clé par problème`)
  check(problemes.every((p) => p.detail !== '' && (p.type === 'escrime' ? p.lienErp === null : !!p.lienErp && /^\/(fils|finis|tombe-metier)\//.test(p.lienErp))),
    `  ${date} : chaque problème dit ce qui manque et ouvre sa fiche dans ETM`)
  check(a.aVerifier === resteAVerifier(problemes), `  ${date} : ${a.aVerifier} ligne(s) à vérifier`)
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(async () => { await closeConnection(); await closeMpsPg() })
