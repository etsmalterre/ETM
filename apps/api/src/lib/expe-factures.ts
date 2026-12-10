// Expe › Transporteurs › Factures (repo expe; Vincent 2026-12-08): a
// carrier's invoices, checked line by line. Migration 0108.
//
// Laetitia receives Mazet's invoice every month and checked each line by hand:
// find the shipment, check the weight, recompute the price with the grid.
//   - The invoice is added by DROPPING ITS PDF. Tricobot reads it at once: the
//     Expe agent « Factures transport » (lib/agents/factures-transport/, Vincent
//     2026-12-10: OCR + model, any carrier; it replaced the Mazet reader of
//     2026-12-08). A reading that fails, or the agent off: Tricobot says so,
//     the lines are typed. Its journal says who read; its remarks are stored
//     on the invoice; « Vérifiée » scores the reading (what was corrected).
//   - Each line is matched to a transport (Expe `envoi`): the one a person
//     chose, else the one whose `recepisse` is the line's (computed). A line
//     may stay without transport, with a reason (« avant Expe », a parcel…).
//     Choosing a transport writes the récépissé on it when it had none.
//   - The checks are computed, never stored: the price the grid of the
//     line's day gives (lib/expe-grilles.ts), the price at the weight WE
//     weighed (envoi.poids_pese, else the estimate), then the foot: the sum of
//     the lines, the gasoil (its rate x the transport), the totals.
//   - « Vérifiée » is the one fact a person writes on it (verifiee_le).
//
// Colours (Malterre rule, a proposal of 2026-12-08 to confirm with Vincent):
// an invoice to check is Malterre's to do. Amber « Vérifier la facture N° »
// while its due date (30 days from its date) is more than 7 days away, red
// from 7 days before it. Checked: neutral.

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import type { Auteur } from './expe-envoi.js'
import { calculerPrix, grilleDuJour, nomCommune, zoneDe, type Grille, type Localite, type Zone } from './expe-grilles.js'
import { lireFactureTransport, noterVerification, rattacherFacture } from './agents/factures-transport/agent.js'
import { aujourdHuiParis, lireTransportsDe, listerTransports, modifierTransport, type ActionTransport, type Transport } from './expe-transport.js'

// ── Types ───────────────────────────────────────────────

/** A transport as an invoice line shows it. */
export interface TransportFacture {
  idenvoi: number
  destinataire: string
  destination: Transport['destination']
  lieu: Transport['lieu']
  transporteur: string
  /** 'YYYY-MM-DD': its departure declared, else its pickup planned, else its making. */
  depart: string
  poids_pese: number | null
  /** The estimate (goods + racks) while nothing is weighed. */
  poids_brut: number | null
  recepisse: string
  documents: Transport['documents']
}

export interface ControleLigne {
  transport: 'choisi' | 'recepisse' | 'sans_transport' | 'a_rapprocher'
  /** The zone the price was computed in. */
  zone: Zone
  /** The grid of the line's day, null when none. */
  grille: { id: number; libelle: string; periode: string } | null
  /** € HT the grid gives at the billed weight; null with `message`. */
  prix_attendu: number | null
  /** Billed minus expected, € (0 when right). */
  ecart_prix: number | null
  /** Our weight (weighed, else estimated) and the price the grid gives at it. */
  notre_poids: number | null
  poids_estime: boolean
  prix_au_notre_poids: number | null
  message: string | null
  etat: 'ok' | 'ecart' | 'a_rapprocher'
}

export interface LigneFacture {
  id: number
  ordre: number
  recepisse: string
  jour: string | null
  destinataire: string
  departement: string
  localite: string
  poids_reel: number | null
  poids_taxe: number | null
  montant_ht: number | null
  /** The transport a person chose, null when none. */
  idenvoi: number | null
  sans_transport: string
  transport: TransportFacture | null
  controle: ControleLigne
}

export interface ControlePied { libelle: string; lu: number | null; attendu: number | null; ok: boolean }

export interface EntreeJournalFacture { quand: string; par: string; titre: string; details: string[] }

export interface ResumeFacture {
  id: number
  idtransporteur: number
  numero: string
  date_facture: string | null
  echeance: string | null
  total_ht: number | null
  total_ttc: number | null
  lecteur: string
  nb_lignes: number
  nb_ecarts: number
  nb_a_rapprocher: number
  statut: 'a_verifier' | 'verifiee'
  verifiee_le: string | null
  verifiee_par: string
  action: ActionTransport | null
}

export interface Facture extends ResumeFacture {
  total_transport: number | null
  gasoil_libelle: string
  gasoil_taux: number | null
  gasoil_base: number | null
  gasoil_montant: number | null
  contributions: { libelle: string; montant: number }[]
  tva: number | null
  fichier_nom: string
  a_fichier: boolean
  /** What Tricobot noticed while reading, one sentence each. */
  remarques: string[]
  cree_le: string
  cree_par: string
  lignes: LigneFacture[]
  pied: ControlePied[]
  journal: EntreeJournalFacture[]
}

// ── Rules (pure) ────────────────────────────────────────

const arrondi2 = (n: number) => Math.round(n * 100) / 100
const egal = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) < 0.005
const jj = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

/** The day an invoice is due: as printed, else 30 days from its date. */
export function echeanceDe(f: { echeance: string | null; date_facture: string | null }): string | null {
  if (f.echeance) return f.echeance
  if (!f.date_facture) return null
  const d = new Date(`${f.date_facture}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 30)
  return d.toISOString().slice(0, 10)
}

const JOURS_ROUGE = 7

/** What Malterre has to do about an invoice: check it, red from 7 days
 *  before its due date. Pure. */
export function actionFacture(
  f: { numero: string; verifiee_le: string | null; echeance: string | null; date_facture: string | null }, aujourdhui: string,
): ActionTransport | null {
  if (f.verifiee_le) return null
  const due = echeanceDe(f)
  const geste = `Vérifier la facture ${f.numero || 'sans numéro'}`
  if (!due) return { couleur: 'ambre', geste }
  const reste = Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${aujourdhui}T12:00:00Z`)) / 86_400_000)
  return reste <= JOURS_ROUGE ? { couleur: 'rouge', geste: `${geste} (échéance ${reste < 0 ? 'passée' : 'le'} ${jj(due)})` } : { couleur: 'ambre', geste }
}

/** The zone of a line's delivery: its transport's address when known, else
 *  the (truncated) locality the invoice prints. Pure. */
export function zoneLigne(
  localites: readonly Localite[], l: { departement: string; localite: string }, t: TransportFacture | null,
): Zone {
  if (t?.destination?.cp) return zoneDe(localites, t.destination.cp, t.destination.ville)
  const nom = nomCommune(l.localite)
  if (nom.length < 3) return 'normale'
  return localites.find((c) => c.departement === l.departement && nomCommune(c.libelle).startsWith(nom))?.zone ?? 'normale'
}

/** One line against its transport and the grid of its day. Pure. */
export function controlerLigne(
  l: Pick<LigneFacture, 'departement' | 'localite' | 'poids_reel' | 'montant_ht' | 'idenvoi' | 'sans_transport'>,
  t: TransportFacture | null, grille: Grille | null, localites: readonly Localite[],
): ControleLigne {
  const transport: ControleLigne['transport'] = t ? (l.idenvoi ? 'choisi' : 'recepisse') : l.sans_transport ? 'sans_transport' : 'a_rapprocher'
  const zone = zoneLigne(localites, l, t)
  const notre = t ? (t.poids_pese ?? t.poids_brut) : null
  const base: ControleLigne = {
    transport, zone, grille: grille ? { id: grille.id, libelle: grille.libelle, periode: grille.valable_au ? `${jj(grille.valable_du)} au ${jj(grille.valable_au)}` : `depuis le ${jj(grille.valable_du)}` } : null,
    prix_attendu: null, ecart_prix: null, notre_poids: notre, poids_estime: !!t && t.poids_pese === null && t.poids_brut !== null,
    prix_au_notre_poids: null, message: null, etat: 'ok',
  }
  if (!grille) base.message = 'Aucune grille ne couvre ce jour.'
  else if (l.poids_reel === null || !/^\d{2}$/.test(l.departement)) base.message = 'Poids ou département non lu.'
  else {
    const c = calculerPrix(grille.lignes, l.departement, zone, l.poids_reel)
    if ('refus' in c) base.message = c.message
    else {
      base.prix_attendu = c.montant
      base.ecart_prix = l.montant_ht === null ? null : arrondi2(l.montant_ht - c.montant)
    }
    if (notre !== null && notre > 0) {
      const n = calculerPrix(grille.lignes, l.departement, zone, notre)
      if (!('refus' in n)) base.prix_au_notre_poids = n.montant
    }
  }
  const prixFaux = base.prix_attendu === null || base.ecart_prix === null || Math.abs(base.ecart_prix) >= 0.005
  const tropLourd = base.prix_au_notre_poids !== null && l.montant_ht !== null && l.montant_ht - base.prix_au_notre_poids >= 0.005
  base.etat = transport === 'a_rapprocher' ? 'a_rapprocher' : prixFaux || tropLourd ? 'ecart' : 'ok'
  return base
}

/** The foot of an invoice recomputed from what it says. Pure. */
export function controlerPied(f: {
  lignes: readonly { montant_ht: number | null }[]
  total_transport: number | null; gasoil_taux: number | null; gasoil_base: number | null; gasoil_montant: number | null
  contributions: readonly { montant: number }[]; total_ht: number | null; tva: number | null; total_ttc: number | null
}): ControlePied[] {
  const somme = arrondi2(f.lignes.reduce((n, l) => n + (l.montant_ht ?? 0), 0))
  const out: ControlePied[] = [{ libelle: 'Total du transport (somme des lignes)', lu: f.total_transport, attendu: somme, ok: egal(f.total_transport, somme) }]
  if (f.gasoil_montant !== null || f.gasoil_taux !== null) {
    const base = f.total_transport
    const attendu = f.gasoil_taux !== null && base !== null ? arrondi2((f.gasoil_taux / 100) * base) : null
    out.push({
      libelle: `Gasoil${f.gasoil_taux !== null ? ` ${String(f.gasoil_taux).replace('.', ',')} %` : ''} du transport`,
      lu: f.gasoil_montant, attendu, ok: egal(f.gasoil_montant, attendu) && (f.gasoil_base === null || egal(f.gasoil_base, base)),
    })
  }
  const ht = f.total_transport === null ? null
    : arrondi2(f.total_transport + (f.gasoil_montant ?? 0) + f.contributions.reduce((n, c) => n + c.montant, 0))
  out.push({ libelle: 'Total HT (transport, gasoil, contributions)', lu: f.total_ht, attendu: ht, ok: egal(f.total_ht, ht) })
  const ttc = f.total_ht !== null && f.tva !== null ? arrondi2(f.total_ht + f.tva) : null
  out.push({ libelle: 'Total TTC', lu: f.total_ttc, attendu: ttc, ok: egal(f.total_ttc, ttc) })
  return out
}

const departDe = (t: Transport): string =>
  [...t.faits].filter((f) => f.type === 'parti').map((f) => f.date).sort().at(-1) ?? t.enlevement_prevu ?? t.date

export function transportFacture(t: Transport): TransportFacture {
  return {
    idenvoi: t.idenvoi, destinataire: t.destinataire, destination: t.destination, lieu: t.lieu, transporteur: t.transporteur,
    depart: departDe(t), poids_pese: t.poids_pese, poids_brut: t.poids_brut, recepisse: t.recepisse, documents: t.documents,
  }
}

// ── Reading ─────────────────────────────────────────────

interface FactureBrute {
  id: number; idtransporteur: number; numero: string; date_facture: string | null; echeance: string | null
  total_transport: string | null; gasoil_libelle: string; gasoil_taux: string | null; gasoil_base: string | null; gasoil_montant: string | null
  contributions: { libelle: string; montant: number }[]; total_ht: string | null; tva: string | null; total_ttc: string | null
  lecteur: string; fichier_nom: string; a_fichier: boolean; verifiee_le: string | null; verifiee_par: string | null
  cree_le: string; cree_par: string | null; remarques: string[] | null; agent_run: string
}

const COLONNES = (sql: Sql) => sql`
  id, idtransporteur, numero, date_facture::text AS date_facture, echeance::text AS echeance,
  total_transport::text, gasoil_libelle, gasoil_taux::text, gasoil_base::text, gasoil_montant::text, contributions,
  total_ht::text, tva::text, total_ttc::text, lecteur, fichier_nom, fichier IS NOT NULL AS a_fichier, remarques, agent_run,
  to_char(verifiee_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS verifiee_le, verifiee_par,
  to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS cree_le, cree_par`

const num = (v: string | number | null | undefined): number | null => (v == null || v === '' ? null : Number(v))

interface LigneBrute {
  id: number; idfacture: number; ordre: number; recepisse: string; jour: string | null; destinataire: string; departement: string
  localite: string; poids_reel: string | null; poids_taxe: string | null; montant_ht: string | null; idenvoi: number | null; sans_transport: string
}

async function lignesDe(sql: Sql, ids: readonly number[]): Promise<LigneBrute[]> {
  if (ids.length === 0) return []
  return sql<LigneBrute[]>`
    SELECT id, idfacture, ordre, recepisse, jour::text AS jour, destinataire, departement, localite, poids_reel::text, poids_taxe::text,
           montant_ht::text, idenvoi, sans_transport
      FROM transporteur_facture_ligne WHERE idfacture IN ${sql(ids as number[])} ORDER BY ordre, id`
}

/** The transports of these lines: the one chosen, else by récépissé. */
async function transportsDesLignes(sql: Sql, lignes: readonly LigneBrute[]): Promise<Map<number, TransportFacture>> {
  const recepisses = [...new Set(lignes.filter((l) => !l.idenvoi && l.recepisse).map((l) => l.recepisse))]
  const parRecepisse = recepisses.length
    ? await sql<{ id: number; recepisse: string }[]>`SELECT id, recepisse FROM envoi WHERE recepisse IN ${sql(recepisses)}`
    : []
  const idDe = new Map(parRecepisse.map((r) => [r.recepisse, Number(r.id)]))
  const ids = lignes.map((l) => (l.idenvoi ? Number(l.idenvoi) : idDe.get(l.recepisse))).filter((x): x is number => !!x)
  const transports = await lireTransportsDe(ids, sql)
  const parId = new Map(transports.map((t) => [t.idenvoi, transportFacture(t)]))
  const out = new Map<number, TransportFacture>()
  for (const l of lignes) {
    const id = l.idenvoi ? Number(l.idenvoi) : idDe.get(l.recepisse)
    const t = id ? parId.get(id) : undefined
    if (t) out.set(Number(l.id), t)
  }
  return out
}

/** Grids and communes, one read per day and département needed. */
async function controles(sql: Sql, idtransporteur: number, lignes: readonly LigneBrute[], transports: Map<number, TransportFacture>) {
  const grilles = new Map<string, Grille | null>()
  for (const jour of new Set(lignes.map((l) => l.jour).filter((j): j is string => !!j))) grilles.set(jour, await grilleDuJour(idtransporteur, jour, sql))
  const idsGrille = [...new Set([...grilles.values()].filter((g): g is Grille => !!g).map((g) => g.id))]
  const deps = [...new Set(lignes.map((l) => l.departement).concat([...transports.values()].map((t) => (t.destination?.cp ?? '').slice(0, 2))).filter(Boolean))]
  const localites = idsGrille.length && deps.length
    ? await sql<(Localite & { idgrille: number })[]>`
        SELECT idgrille, departement, code_postal, code_insee, libelle, zone FROM transporteur_localite
         WHERE idgrille IN ${sql(idsGrille)} AND departement IN ${sql(deps)}`
    : []
  return (l: LigneBrute): ControleLigne => {
    const g = l.jour ? grilles.get(l.jour) ?? null : null
    const t = transports.get(Number(l.id)) ?? null
    return controlerLigne(
      { departement: l.departement, localite: l.localite, poids_reel: num(l.poids_reel), montant_ht: num(l.montant_ht), idenvoi: l.idenvoi ? Number(l.idenvoi) : null, sans_transport: l.sans_transport },
      t, g, g ? localites.filter((c) => Number(c.idgrille) === g.id) : [],
    )
  }
}

function ligneDe(l: LigneBrute, t: TransportFacture | null, c: ControleLigne): LigneFacture {
  return {
    id: Number(l.id), ordre: l.ordre, recepisse: l.recepisse, jour: l.jour, destinataire: l.destinataire, departement: l.departement,
    localite: l.localite, poids_reel: num(l.poids_reel), poids_taxe: num(l.poids_taxe), montant_ht: num(l.montant_ht),
    idenvoi: l.idenvoi ? Number(l.idenvoi) : null, sans_transport: l.sans_transport, transport: t, controle: c,
  }
}

function resumeDe(f: FactureBrute, lignes: readonly LigneFacture[], aujourdhui: string): ResumeFacture {
  const echeance = echeanceDe(f)
  return {
    id: Number(f.id), idtransporteur: Number(f.idtransporteur), numero: f.numero, date_facture: f.date_facture, echeance,
    total_ht: num(f.total_ht), total_ttc: num(f.total_ttc), lecteur: f.lecteur, nb_lignes: lignes.length,
    nb_ecarts: lignes.filter((l) => l.controle.etat === 'ecart').length,
    nb_a_rapprocher: lignes.filter((l) => l.controle.etat === 'a_rapprocher').length,
    statut: f.verifiee_le ? 'verifiee' : 'a_verifier', verifiee_le: f.verifiee_le, verifiee_par: f.verifiee_par ?? '',
    action: actionFacture({ ...f, echeance }, aujourdhui),
  }
}

/** A carrier's invoices, the latest first, with their lines checked. */
export async function listerFactures(idtransporteur: number, sql: Sql = mpsPg()): Promise<ResumeFacture[]> {
  const factures = await sql<FactureBrute[]>`
    SELECT ${COLONNES(sql)} FROM transporteur_facture
     WHERE idtransporteur = ${idtransporteur} AND supprime_le IS NULL ORDER BY date_facture DESC NULLS FIRST, id DESC`
  const lignes = await lignesDe(sql, factures.map((f) => Number(f.id)))
  const transports = await transportsDesLignes(sql, lignes)
  const controler = await controles(sql, idtransporteur, lignes, transports)
  const aujourdhui = aujourdHuiParis()
  return factures.map((f) => resumeDe(
    f,
    lignes.filter((l) => Number(l.idfacture) === Number(f.id)).map((l) => ligneDe(l, transports.get(Number(l.id)) ?? null, controler(l))),
    aujourdhui,
  ))
}

export async function lireFacture(id: number, sql: Sql = mpsPg()): Promise<Facture | null> {
  const [f] = await sql<FactureBrute[]>`SELECT ${COLONNES(sql)} FROM transporteur_facture WHERE id = ${id} AND supprime_le IS NULL`
  if (!f) return null
  const brutes = await lignesDe(sql, [id])
  const transports = await transportsDesLignes(sql, brutes)
  const controler = await controles(sql, Number(f.idtransporteur), brutes, transports)
  const lignes = brutes.map((l) => ligneDe(l, transports.get(Number(l.id)) ?? null, controler(l)))
  const journal = await sql<{ quand: string; par: string | null; titre: string; details: string[] }[]>`
    SELECT to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS quand, cree_par AS par, titre, details
      FROM transporteur_facture_journal WHERE idfacture = ${id} ORDER BY cree_le DESC, id DESC`
  const tete = {
    total_transport: num(f.total_transport), gasoil_taux: num(f.gasoil_taux), gasoil_base: num(f.gasoil_base),
    gasoil_montant: num(f.gasoil_montant), contributions: f.contributions ?? [], total_ht: num(f.total_ht), tva: num(f.tva), total_ttc: num(f.total_ttc),
  }
  return {
    ...resumeDe(f, lignes, aujourdHuiParis()),
    ...tete,
    gasoil_libelle: f.gasoil_libelle, fichier_nom: f.fichier_nom, a_fichier: f.a_fichier, remarques: f.remarques ?? [],
    cree_le: f.cree_le, cree_par: f.cree_par ?? '',
    lignes,
    pied: controlerPied({ ...tete, lignes }),
    journal: journal.map((j) => ({ quand: j.quand, par: j.par ?? '', titre: j.titre, details: j.details ?? [] })),
  }
}

/** The worst action of each carrier's invoices (list of « Transporteurs »). */
export async function actionsFactures(sql: Sql = mpsPg()): Promise<Map<number, ActionTransport & { nb: number }>> {
  const rows = await sql<{ idtransporteur: number; numero: string; date_facture: string | null; echeance: string | null }[]>`
    SELECT idtransporteur, numero, date_facture::text AS date_facture, echeance::text AS echeance
      FROM transporteur_facture WHERE supprime_le IS NULL AND verifiee_le IS NULL ORDER BY coalesce(echeance, date_facture)`
  const aujourdhui = aujourdHuiParis()
  const out = new Map<number, ActionTransport & { nb: number }>()
  for (const r of rows) {
    const a = actionFacture({ ...r, verifiee_le: null }, aujourdhui)
    const id = Number(r.idtransporteur)
    const avant = out.get(id)
    if (!a) continue
    if (!avant) out.set(id, { ...a, nb: 1 })
    else out.set(id, { ...(avant.couleur === 'rouge' || a.couleur !== 'rouge' ? avant : a), nb: avant.nb + 1 })
  }
  for (const [id, a] of out) {
    if (a.nb > 1) out.set(id, { ...a, geste: `Vérifier ${a.nb} factures${a.couleur === 'rouge' ? ', une échéance est proche' : ''}` })
  }
  return out
}

/** The transports a line may be matched to: same département of delivery,
 *  around its day (from 20 days before to 5 after), the closest first. */
export async function candidats(idligne: number, sql: Sql = mpsPg()): Promise<TransportFacture[]> {
  const [l] = await sql<{ jour: string | null; departement: string }[]>`
    SELECT jour::text AS jour, departement FROM transporteur_facture_ligne WHERE id = ${idligne}`
  if (!l) return []
  const tous = (await listerTransports(400, sql)).map(transportFacture)
  const jour = l.jour ? Date.parse(`${l.jour}T12:00:00Z`) : null
  const ecart = (t: TransportFacture) => (jour === null ? 0 : (Date.parse(`${t.depart}T12:00:00Z`) - jour) / 86_400_000)
  return tous
    .filter((t) => (t.destination?.cp ?? '').slice(0, 2) === l.departement && (jour === null || (ecart(t) >= -20 && ecart(t) <= 5)))
    .sort((a, b) => Math.abs(ecart(a)) - Math.abs(ecart(b)))
    .slice(0, 20)
}

export async function lireFichierFacture(id: number, sql: Sql = mpsPg()): Promise<{ nom: string; type: string; contenu: Buffer } | null> {
  const [f] = await sql<{ nom: string; type: string; contenu: Buffer | null }[]>`
    SELECT fichier_nom AS nom, fichier_type AS type, fichier AS contenu FROM transporteur_facture WHERE id = ${id} AND supprime_le IS NULL`
  return f?.contenu ? { nom: f.nom, type: f.type, contenu: f.contenu } : null
}

// ── Writing ─────────────────────────────────────────────

export class RefusFacture extends Error {
  constructor(public code: 'introuvable' | 'deja_deposee' | 'pas_un_pdf' | 'ligne_introuvable' | 'transport_introuvable', message: string, public idfacture?: number) { super(message) }
}

async function journaliser(tx: Sql, idfacture: number, titre: string, details: string[], par: Auteur): Promise<void> {
  await tx`INSERT INTO transporteur_facture_journal (idfacture, titre, details, cree_par_id, cree_par)
           VALUES (${idfacture}, ${titre}, ${tx.json(details)}, ${par.id}, ${par.nom})`
}

/** Who read an invoice, for its journal ('mazet': the deterministic reader of 2026-12-08 to 2026-12-10). */
const NOM_LECTEUR: Record<string, string> = { mazet: 'lecteur Mazet', tricobot: 'agent Factures transport' }

/** An invoice dropped as a PDF: read at once by Tricobot, saved with its lines. */
export async function deposerFacture(
  idtransporteur: number, fichier: { nom: string; type: string; contenu: Buffer }, par: Auteur, sql: Sql = mpsPg(),
): Promise<{ id: number; lue: boolean }> {
  if (!/pdf/i.test(fichier.type) && !/\.pdf$/i.test(fichier.nom)) throw new RefusFacture('pas_un_pdf', 'Déposez la facture en PDF.')
  if (!fichier.contenu.subarray(0, 1024).toString('latin1').includes('%PDF')) throw new RefusFacture('pas_un_pdf', 'Ce fichier n’est pas un PDF lisible.')
  const [tr] = await sql<{ nom: string }[]>`SELECT trim(nom::text) AS nom FROM transporteur WHERE idtransporteur = ${idtransporteur}`
  const lecture = await lireFactureTransport({ pdf: { nom: fichier.nom, contenu: fichier.contenu }, transporteur: tr?.nom ?? '', par })
  const lue = lecture.lue
  const enregistree = await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    if (lue?.numero) {
      const [deja] = await tx<{ id: number }[]>`
        SELECT id FROM transporteur_facture WHERE idtransporteur = ${idtransporteur} AND numero = ${lue.numero} AND supprime_le IS NULL`
      if (deja) throw new RefusFacture('deja_deposee', `La facture ${lue.numero} est déjà là.`, Number(deja.id))
    }
    const [f] = await tx<{ id: number }[]>`
      INSERT INTO transporteur_facture (idtransporteur, numero, date_facture, echeance, total_transport, gasoil_libelle, gasoil_taux, gasoil_base,
        gasoil_montant, contributions, total_ht, tva, total_ttc, lecteur, remarques, agent_run, fichier_nom, fichier_type, fichier, cree_par_id, cree_par)
      VALUES (${idtransporteur}, ${lue?.numero ?? ''}, ${lue?.date_facture ?? null}, ${lue?.echeance ?? null}, ${lue?.total_transport ?? null},
        ${lue?.gasoil?.libelle ?? ''}, ${lue?.gasoil?.taux ?? null}, ${lue?.gasoil?.base ?? null}, ${lue?.gasoil?.montant ?? null},
        ${tx.json(lue?.contributions ?? [])}, ${lue?.total_ht ?? null}, ${lue?.tva ?? null}, ${lue?.total_ttc ?? null}, ${lue?.lecteur ?? ''},
        ${tx.json(lue?.remarques ?? [])}, ${lue ? lecture.run.id : ''}, ${fichier.nom}, ${fichier.type || 'application/pdf'}, ${fichier.contenu}, ${par.id}, ${par.nom})
      RETURNING id`
    const id = Number(f.id)
    for (const [i, l] of (lue?.lignes ?? []).entries()) {
      await tx`INSERT INTO transporteur_facture_ligne (idfacture, ordre, recepisse, jour, destinataire, departement, localite, poids_reel, poids_taxe, montant_ht)
               VALUES (${id}, ${i}, ${l.recepisse}, ${l.jour}, ${l.destinataire}, ${l.departement}, ${l.localite}, ${l.poids_reel}, ${l.poids_taxe}, ${l.montant_ht})`
    }
    await journaliser(tx, id, `Déposée (${fichier.nom})`, [], par)
    await journaliser(tx, id,
      lecture.lue ? `Lue par Tricobot (${NOM_LECTEUR[lecture.lue.lecteur]}, v${lecture.run.version})` : lecture.motif,
      lecture.lue ? [`${lecture.lue.lignes.length} ligne${lecture.lue.lignes.length > 1 ? 's' : ''}`, ...lecture.lue.remarques] : [],
      { id: 0, nom: 'Tricobot' })
    return { id, lue: lue !== null }
  }) as { id: number; lue: boolean }
  if (lecture.run) await rattacherFacture(lecture.run.id, enregistree.id)
  return enregistree
}

const montant = z.number().min(-1_000_000).max(1_000_000).nullable()
const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable()
const corpsFacture = z.object({
  numero: z.string().trim().max(40),
  date_facture: jour,
  echeance: jour,
  total_transport: montant,
  gasoil_libelle: z.string().trim().max(120),
  gasoil_taux: z.number().min(0).max(100).nullable(),
  gasoil_base: montant,
  gasoil_montant: montant,
  contributions: z.array(z.object({ libelle: z.string().trim().max(120), montant: z.number() })).max(30),
  total_ht: montant,
  tva: montant,
  total_ttc: montant,
  lignes: z.array(z.object({
    id: z.number().int().positive().nullable(),
    recepisse: z.string().trim().max(60),
    jour,
    destinataire: z.string().trim().max(120),
    departement: z.string().trim().max(3),
    localite: z.string().trim().max(120),
    poids_reel: z.number().min(0).max(100_000).nullable(),
    poids_taxe: z.number().min(0).max(100_000).nullable(),
    montant_ht: montant,
  })).max(500),
})
export type SaisieFacture = z.infer<typeof corpsFacture>

export function lireSaisieFacture(body: unknown): SaisieFacture | null {
  const p = corpsFacture.safeParse(body)
  return p.success ? p.data : null
}

/** The invoice corrected (or typed): head, foot and lines, as a whole. A line
 *  kept keeps its match to a transport. */
export async function modifierFacture(id: number, s: SaisieFacture, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [f] = await tx<{ id: number }[]>`SELECT id FROM transporteur_facture WHERE id = ${id} AND supprime_le IS NULL FOR UPDATE`
    if (!f) throw new RefusFacture('introuvable', 'Cette facture n’existe plus.')
    await tx`
      UPDATE transporteur_facture SET numero = ${s.numero}, date_facture = ${s.date_facture}, echeance = ${s.echeance},
        total_transport = ${s.total_transport}, gasoil_libelle = ${s.gasoil_libelle}, gasoil_taux = ${s.gasoil_taux},
        gasoil_base = ${s.gasoil_base}, gasoil_montant = ${s.gasoil_montant}, contributions = ${tx.json(s.contributions)},
        total_ht = ${s.total_ht}, tva = ${s.tva}, total_ttc = ${s.total_ttc}
      WHERE id = ${id}`
    const gardees = s.lignes.map((l) => l.id).filter((x): x is number => x !== null)
    if (gardees.length) await tx`DELETE FROM transporteur_facture_ligne WHERE idfacture = ${id} AND id NOT IN ${tx(gardees)}`
    else await tx`DELETE FROM transporteur_facture_ligne WHERE idfacture = ${id}`
    for (const [i, l] of s.lignes.entries()) {
      if (l.id) {
        await tx`UPDATE transporteur_facture_ligne SET ordre = ${i}, recepisse = ${l.recepisse}, jour = ${l.jour}, destinataire = ${l.destinataire},
                   departement = ${l.departement}, localite = ${l.localite}, poids_reel = ${l.poids_reel}, poids_taxe = ${l.poids_taxe}, montant_ht = ${l.montant_ht}
                 WHERE id = ${l.id} AND idfacture = ${id}`
      } else {
        await tx`INSERT INTO transporteur_facture_ligne (idfacture, ordre, recepisse, jour, destinataire, departement, localite, poids_reel, poids_taxe, montant_ht)
                 VALUES (${id}, ${i}, ${l.recepisse}, ${l.jour}, ${l.destinataire}, ${l.departement}, ${l.localite}, ${l.poids_reel}, ${l.poids_taxe}, ${l.montant_ht})`
      }
    }
    await journaliser(tx, id, 'Corrigée', [`${s.lignes.length} ligne${s.lignes.length > 1 ? 's' : ''}`], par)
  })
}

const corpsRapprochement = z.union([
  z.object({ idenvoi: z.number().int().positive() }),
  z.object({ sans_transport: z.string().trim().min(1).max(200) }),
  z.object({ aucun: z.literal(true) }),
])
export type Rapprochement = z.infer<typeof corpsRapprochement>

export function lireRapprochement(body: unknown): Rapprochement | null {
  const p = corpsRapprochement.safeParse(body)
  return p.success ? p.data : null
}

/** A line matched to a transport (its récépissé written on it when it had
 *  none), set without transport with a reason, or set free again. */
export async function rapprocherLigne(idligne: number, r: Rapprochement, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const [l] = await sql<{ idfacture: number; recepisse: string }[]>`SELECT idfacture, recepisse FROM transporteur_facture_ligne WHERE id = ${idligne}`
  if (!l) throw new RefusFacture('ligne_introuvable', 'Cette ligne n’existe plus.')
  if ('idenvoi' in r) {
    const [e] = await sql<{ recepisse: string }[]>`SELECT recepisse FROM envoi WHERE id = ${r.idenvoi}`
    if (!e) throw new RefusFacture('transport_introuvable', 'Ce transport n’existe plus.')
    await sql`UPDATE transporteur_facture_ligne SET idenvoi = ${r.idenvoi}, sans_transport = '' WHERE id = ${idligne}`
    if (!e.recepisse && l.recepisse) await modifierTransport(r.idenvoi, { recepisse: l.recepisse }, par, sql)
    await journaliser(sql, Number(l.idfacture), `Ligne ${l.recepisse} rapprochée du transport N° ${r.idenvoi}`, [], par)
  } else if ('sans_transport' in r) {
    await sql`UPDATE transporteur_facture_ligne SET idenvoi = NULL, sans_transport = ${r.sans_transport} WHERE id = ${idligne}`
    await journaliser(sql, Number(l.idfacture), `Ligne ${l.recepisse} sans transport`, [r.sans_transport], par)
  } else {
    await sql`UPDATE transporteur_facture_ligne SET idenvoi = NULL, sans_transport = '' WHERE id = ${idligne}`
    await journaliser(sql, Number(l.idfacture), `Ligne ${l.recepisse} à rapprocher de nouveau`, [], par)
  }
}

/** « Vérifiée », or not any more. */
export async function marquerVerifiee(id: number, verifiee: boolean, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const fait = verifiee
    ? await sql`UPDATE transporteur_facture SET verifiee_le = now(), verifiee_par = ${par.nom} WHERE id = ${id} AND supprime_le IS NULL AND verifiee_le IS NULL RETURNING id`
    : await sql`UPDATE transporteur_facture SET verifiee_le = NULL, verifiee_par = NULL WHERE id = ${id} AND supprime_le IS NULL AND verifiee_le IS NOT NULL RETURNING id`
  if (fait.length === 0) throw new RefusFacture('introuvable', 'Cette facture a changé entre-temps : rechargez-la.')
  await journaliser(sql, id, verifiee ? 'Vérifiée' : 'Vérification annulée', [], par)
  if (verifiee) await noterLecture(id, par, sql)
}

/** Tricobot's reading scored at « Vérifiée »: what was corrected since. Never
 *  blocks the verification. */
async function noterLecture(id: number, par: Auteur, sql: Sql): Promise<void> {
  try {
    // The due date as stored: the invoice's `echeance` is completed (+30 days) when none is printed.
    const [r] = await sql<{ agent_run: string; echeance: string | null }[]>`
      SELECT agent_run, echeance::text AS echeance FROM transporteur_facture WHERE id = ${id}`
    if (!r?.agent_run) return
    const f = await lireFacture(id, sql)
    if (!f) return
    await noterVerification(r.agent_run, {
      numero: f.numero, date_facture: f.date_facture, echeance: r.echeance,
      total_transport: f.total_transport, gasoil_taux: f.gasoil_taux, gasoil_base: f.gasoil_base, gasoil_montant: f.gasoil_montant,
      contributions: f.contributions, total_ht: f.total_ht, tva: f.tva, total_ttc: f.total_ttc,
      lignes: f.lignes.map((l) => ({
        recepisse: l.recepisse, jour: l.jour, destinataire: l.destinataire, departement: l.departement, localite: l.localite,
        poids_reel: l.poids_reel, poids_taxe: l.poids_taxe, montant_ht: l.montant_ht,
      })),
    }, par)
  } catch (err) {
    console.error('Scoring Tricobot on carrier invoice', id, err)
  }
}

export async function supprimerFacture(id: number, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`UPDATE transporteur_facture SET supprime_le = now(), supprime_par = ${par.nom} WHERE id = ${id} AND supprime_le IS NULL RETURNING id`
  if (fait.length === 0) throw new RefusFacture('introuvable', 'Cette facture n’existe plus.')
}
