// Expe › Transporteurs › Factures (repo expe; Vincent 2026-12-08): a
// carrier's invoices, checked line by line. Migration 0108.
//
// Laetitia receives Mazet's invoice every month and checked each line by hand:
// find the shipment, check the weight, recompute the price with the grid.
//   - The invoice is added by DROPPING ITS PDF, or arrives on contact@ and the
//     Triage hands it over (Vincent 2026-12-11, `deposer`, the same sequence).
//     Tricobot reads it at once: the
//     Expe agent « Transport » (lib/agents/factures-transport/, Vincent
//     2026-12-10: OCR + model, any carrier; it replaced the Mazet reader of
//     2026-12-08). A reading that fails, or the agent off: Tricobot says so,
//     the lines are typed. Its journal says who read; its remarks are stored
//     on the invoice; « Vérifiée » scores the reading (what was corrected).
//   - Each line is matched to a transport (Expe `envoi`): the one a person
//     chose, else the one whose `recepisse` is the line's (computed). A line
//     may stay without transport, with a reason (« avant Expe », a parcel…).
//     Choosing a transport writes the récépissé on it when it had none.
//   - The checks are computed, never stored: the price expected of a line
//     (the « Prix convenu » of its transport, else the unit price Tricobot
//     read in the tariff document of its day, multiplied here; the typed
//     grids are gone since 2026-12-10), our weight beside the billed one,
//     then the foot: the sum of the lines, the gasoil (its rate x the
//     transport), the totals.
//   - A person decides each line « conforme » or « écart » (with what is
//     wrong); the invoice's state is computed from them (Vincent 2026-12-10):
//     a line undecided = à vérifier, all conforme = conforme, all decided
//     with an écart = écart. An écart is clarified by mail to the carrier
//     (transporteur_facture_clarification: the request, then the relances).
//
// Colours (Malterre rule): to check is ours, red « Vérifier la facture N° » at
// once (Vincent 2026-12-10), its due date in the gesture from 7 days before it
// (30 days from its date when none is printed). An écart: red « Clarifier l'écart » until the mail goes, then
// neutral for JOURS_CLARIFICATION working days (the carrier's turn), then red
// « Relancer ». Conforme: neutral.

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import type { Auteur } from './expe-envoi.js'
import {
  COMPETENCE_VERIFICATION, FACTURES_TRANSPORT_NOM, FACTURES_TRANSPORT_SLUG, FACTURES_TRANSPORT_VERSION_INITIALE, lireFactureTransport, noterVerification, rattacherFacture,
  type OrigineLecture,
} from './agents/factures-transport/agent.js'
import type { FactureLue } from './agents/factures-transport/lecture.js'
import type { AgentRun } from './agents/store.js'
import { tirerCompetence } from './agents/store.js'
import { calculDeLigne, prixDeLigne, type TarifLu } from './agents/factures-transport/tarif.js'
import { ajouterJoursOuvres } from './jours-ouvres.js'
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
  /** € HT agreed with the carrier (tab « Prix »), null when none. */
  prix_convenu: number | null
  /** A free parcel's content (« Nouveau colis »), null for a transport of documents. */
  colis: string | null
}

export interface ControleLigne {
  transport: 'choisi' | 'recepisse' | 'sans_transport' | 'a_rapprocher'
  /** What Tricobot read in the tariff document of its day (v2), with the
   *  price the code computes from it. */
  tarif: { document: string; case: string; trouve: boolean; prix: number | null; calcul: string | null } | null
  /** Where `prix_attendu` comes from: the « Prix convenu » of its transport,
   *  or the tariff read. */
  source: 'convenu' | 'tarif' | null
  /** € HT expected at the billed weight; null with `message`. */
  prix_attendu: number | null
  /** Billed minus expected, € (0 when right). */
  ecart_prix: number | null
  /** Our weight: weighed, else estimated. */
  notre_poids: number | null
  poids_estime: boolean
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
  /** What Tricobot read in the tariff for it (v2), null when nothing. */
  tarif_lu: TarifLu | null
  /** A person's verdict on the line (step « Vérification »), null while none. */
  decision: 'conforme' | 'ecart' | null
  decision_note: string
  decision_par: string
  /** What Tricobot proposed (never changes once written): his transport, his
   *  verdict and why. Null / '' when he did not check this invoice. */
  idenvoi_tricobot: number | null
  decision_tricobot: 'conforme' | 'ecart' | null
  pourquoi_tricobot: string
  transport: TransportFacture | null
  controle: ControleLigne
}

/** Tricobot's proposal on an invoice, who validated it, and his point
 *  (claude_doc/agents_autonomie.md, one point per invoice, Vincent 2026-12-11). */
export interface TricobotFacture {
  propose_le: string; valide_le: string | null; valide_par: string
  /** Would he have validated it alone (« saisie ») or does he ask (« aide »)? Null before 2026-12-11. */
  decision: 'saisie' | 'aide' | null
  /** Why he asks, one sentence each (empty for a « saisie »). */
  doutes: string[]
  /** How it ran: a person validates (supervisé), or he validated it alone (autonome). */
  mode: 'supervise' | 'autonome' | null
  /** A person changed something of his proposal or his reading. */
  corrige: boolean
  /** An aide: « Ai-je bien fait de te demander ? », null while unanswered. */
  doute_justifie: boolean | null
  doute_pourquoi: string
}

/** What a person changed of Tricobot's proposal, with why (his lesson). */
export interface RetourTricobot { idligne: number; quoi: 'rapprochement' | 'decision'; tricobot: string; personne: string; pourquoi: string; par: string; le: string }

export interface ControlePied { libelle: string; lu: number | null; attendu: number | null; ok: boolean }

export interface EntreeJournalFacture {
  quand: string; par: string; titre: string; details: string[]
  /** A step of the invoice's life (« Historique » of its dialog, Vincent 2026-12-10), not a detail of its lines. */
  jalon: boolean
}

/** The steps of an invoice's life: received, conforme or in écart, the
 *  clarification asked and its relances. Each line's verdict, matching or
 *  correction stays in the journal only. */
export function estJalon(titre: string): boolean {
  return /^(Déposée|Vérifiée par Tricobot|Vérification de Tricobot validée|Facture conforme|Facture en écart|Clarification demandée|Relance )/.test(titre)
}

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
  /** Lines a person marked « écart ». */
  nb_ecarts_notes: number
  /** Lines with no verdict yet. */
  nb_sans_decision: number
  tricobot: TricobotFacture | null
  /** Computed from the lines: one undecided, all conforme, or an écart. */
  statut: StatutFacture
  /** The écart asked to the carrier, null while not. */
  clarification: Clarification | null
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
  retours: RetourTricobot[]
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

/** Working days the carrier has to answer a clarification, again after each
 *  relance (Vincent 2026-12-10: « 3 jours », to measure). */
export const JOURS_CLARIFICATION = 3

/** 'a_valider': Tricobot matched and checked it, nothing counts until a
 *  person validates (supervised, claude_doc/agents_autonomie.md §2). */
export type StatutFacture = 'a_verifier' | 'a_valider' | 'ecart' | 'conforme'

/** The state of an invoice from its lines' verdicts. Pure. */
export function statutDe(decisions: readonly (string | null)[], tricobotAValider = false): StatutFacture {
  if (tricobotAValider) return 'a_valider'
  if (decisions.length === 0 || decisions.some((d) => d === null)) return 'a_verifier'
  return decisions.includes('ecart') ? 'ecart' : 'conforme'
}

export interface Clarification {
  /** 'YYYY-MM-DD HH:MI' Paris. */
  demande_le: string
  demande_par: string
  nb_relances: number
  /** The last contact: the request or a relance. */
  dernier_le: string
  dernier_canal: 'email' | 'telephone'
  /** 'YYYY-MM-DD': the day the carrier's time ends (JOURS_CLARIFICATION
   *  working days after the last contact); ours to chase after it. */
  reponse_due: string
}

export interface ContactClarification { type: 'demande' | 'relance'; canal: 'email' | 'telephone'; cree_le: string; cree_par: string }

/** What was asked of the carrier about an invoice, null when nothing. Pure. */
export function clarificationDe(contacts: readonly ContactClarification[]): Clarification | null {
  const tri = [...contacts].sort((a, b) => a.cree_le.localeCompare(b.cree_le))
  const demande = tri.find((c) => c.type === 'demande')
  if (!demande) return null
  const dernier = tri[tri.length - 1]
  const jour = dernier.cree_le.slice(0, 10)
  const due = ajouterJoursOuvres(jour.replace(/-/g, ''), JOURS_CLARIFICATION)
  return {
    demande_le: demande.cree_le, demande_par: demande.cree_par, nb_relances: tri.filter((c) => c.type === 'relance').length,
    dernier_le: dernier.cree_le, dernier_canal: dernier.canal, reponse_due: `${due.slice(0, 4)}-${due.slice(4, 6)}-${due.slice(6, 8)}`,
  }
}

/** What Malterre has to do about an invoice. Pure. */
export function actionFacture(
  f: { numero: string; echeance: string | null; date_facture: string | null },
  statut: StatutFacture,
  clarification: Clarification | null,
  aujourdhui: string,
  transporteur = '',
): ActionTransport | null {
  const n = f.numero || 'sans numéro'
  if (statut === 'conforme') return null
  if (statut === 'a_valider') return { couleur: 'rouge', geste: `Valider la vérification de Tricobot (facture ${n})` }
  if (statut === 'ecart') {
    if (!clarification) return { couleur: 'rouge', geste: `Clarifier l’écart de la facture ${n}` }
    if (aujourdhui > clarification.reponse_due) {
      return { couleur: 'rouge', geste: `Relancer ${transporteur || 'le transporteur'} (facture ${n}, sans réponse depuis le ${jj(clarification.dernier_le.slice(0, 10))})` }
    }
    return null
  }
  // To check: red at once (Vincent 2026-12-10: the ball is in our court, only
  // we can move it); its due date joins the gesture in its last 7 days.
  const due = echeanceDe(f)
  const geste = `Vérifier la facture ${n}`
  if (!due) return { couleur: 'rouge', geste }
  const reste = Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${aujourdhui}T12:00:00Z`)) / 86_400_000)
  return { couleur: 'rouge', geste: reste <= JOURS_ROUGE ? `${geste} (échéance ${reste < 0 ? 'passée' : 'le'} ${jj(due)})` : geste }
}

/** One line against its transport and the tariff of its day: the « Prix
 *  convenu » of its transport first, else the price computed from what
 *  Tricobot read in the tariff document. Pure. */
export function controlerLigne(
  l: Pick<LigneFacture, 'poids_reel' | 'montant_ht' | 'idenvoi' | 'sans_transport'>
    & Partial<Pick<LigneFacture, 'poids_taxe' | 'tarif_lu'>>,
  t: TransportFacture | null,
): ControleLigne {
  const transport: ControleLigne['transport'] = t ? (l.idenvoi ? 'choisi' : 'recepisse') : l.sans_transport ? 'sans_transport' : 'a_rapprocher'
  const notre = t ? (t.poids_pese ?? t.poids_brut) : null
  const base: ControleLigne = {
    transport, tarif: null, source: null, prix_attendu: null, ecart_prix: null,
    notre_poids: notre, poids_estime: !!t && t.poids_pese === null && t.poids_brut !== null, message: null, etat: 'ok',
  }
  const lu = l.tarif_lu ?? null
  const prixTarif = prixDeLigne(lu, { poids_reel: l.poids_reel, poids_taxe: l.poids_taxe ?? null })
  if (lu) base.tarif = { document: lu.document, case: lu.case, trouve: lu.trouve, prix: prixTarif, calcul: calculDeLigne(lu, { poids_reel: l.poids_reel, poids_taxe: l.poids_taxe ?? null }) }
  if (t?.prix_convenu != null) {
    base.prix_attendu = t.prix_convenu
    base.source = 'convenu'
  } else if (prixTarif !== null) {
    base.prix_attendu = prixTarif
    base.source = 'tarif'
  } else {
    base.message = lu ? (lu.case || 'Tarif : prix non trouvé.') : 'Aucun tarif lu pour ce jour.'
  }
  if (base.prix_attendu !== null) base.ecart_prix = l.montant_ht === null ? null : arrondi2(l.montant_ht - base.prix_attendu)
  const prixFaux = base.prix_attendu === null || base.ecart_prix === null || Math.abs(base.ecart_prix) >= 0.005
  base.etat = transport === 'a_rapprocher' ? 'a_rapprocher' : prixFaux ? 'ecart' : 'ok'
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
    prix_convenu: t.prix_convenu, colis: t.colis ? (t.colis.contenu ?? '') : null,
  }
}

// ── Reading ─────────────────────────────────────────────

interface FactureBrute {
  id: number; idtransporteur: number; numero: string; date_facture: string | null; echeance: string | null
  total_transport: string | null; gasoil_libelle: string; gasoil_taux: string | null; gasoil_base: string | null; gasoil_montant: string | null
  contributions: { libelle: string; montant: number }[]; total_ht: string | null; tva: string | null; total_ttc: string | null
  lecteur: string; fichier_nom: string; a_fichier: boolean
  transporteur_nom: string | null
  cree_le: string; cree_par: string | null; remarques: string[] | null; agent_run: string
  tricobot_propose_le: string | null; tricobot_valide_le: string | null; tricobot_valide_par: string | null
  tricobot_decision: 'saisie' | 'aide' | null; tricobot_doutes: string[] | null; tricobot_mode: 'supervise' | 'autonome' | null
  tricobot_corrige: boolean; tricobot_doute_justifie: boolean | null; tricobot_doute_pourquoi: string
}

/** Tricobot's proposal waits for a person. */
const tricobotAValider = (f: Pick<FactureBrute, 'tricobot_propose_le' | 'tricobot_valide_le'>) => !!f.tricobot_propose_le && !f.tricobot_valide_le

const COLONNES = (sql: Sql) => sql`
  id, idtransporteur, numero, date_facture::text AS date_facture, echeance::text AS echeance,
  total_transport::text, gasoil_libelle, gasoil_taux::text, gasoil_base::text, gasoil_montant::text, contributions,
  total_ht::text, tva::text, total_ttc::text, lecteur, fichier_nom, fichier IS NOT NULL AS a_fichier, remarques, agent_run,
  (SELECT nom FROM transporteur WHERE idtransporteur = transporteur_facture.idtransporteur) AS transporteur_nom,
  to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS cree_le, cree_par,
  to_char(tricobot_propose_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS tricobot_propose_le,
  to_char(tricobot_valide_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS tricobot_valide_le, tricobot_valide_par,
  tricobot_decision, tricobot_doutes, tricobot_mode, tricobot_corrige, tricobot_doute_justifie, tricobot_doute_pourquoi`

const num = (v: string | number | null | undefined): number | null => (v == null || v === '' ? null : Number(v))

interface LigneBrute {
  id: number; idfacture: number; ordre: number; recepisse: string; jour: string | null; destinataire: string; departement: string
  localite: string; poids_reel: string | null; poids_taxe: string | null; montant_ht: string | null; idenvoi: number | null; sans_transport: string
  tarif_lu: TarifLu | null
  decision: 'conforme' | 'ecart' | null; decision_note: string; decision_par: string | null
  idenvoi_tricobot: number | null; decision_tricobot: 'conforme' | 'ecart' | null; pourquoi_tricobot: string
}

async function lignesDe(sql: Sql, ids: readonly number[]): Promise<LigneBrute[]> {
  if (ids.length === 0) return []
  return sql<LigneBrute[]>`
    SELECT id, idfacture, ordre, recepisse, jour::text AS jour, destinataire, departement, localite, poids_reel::text, poids_taxe::text,
           montant_ht::text, idenvoi, sans_transport, tarif_lu, decision, decision_note, decision_par,
           idenvoi_tricobot, decision_tricobot, pourquoi_tricobot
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

/** The check of each line, from its transport. */
function controles(transports: Map<number, TransportFacture>) {
  return (l: LigneBrute): ControleLigne => controlerLigne(
    {
      poids_reel: num(l.poids_reel), poids_taxe: num(l.poids_taxe), montant_ht: num(l.montant_ht),
      idenvoi: l.idenvoi ? Number(l.idenvoi) : null, sans_transport: l.sans_transport, tarif_lu: l.tarif_lu ?? null,
    },
    transports.get(Number(l.id)) ?? null,
  )
}

function ligneDe(l: LigneBrute, t: TransportFacture | null, c: ControleLigne): LigneFacture {
  return {
    id: Number(l.id), ordre: l.ordre, recepisse: l.recepisse, jour: l.jour, destinataire: l.destinataire, departement: l.departement,
    localite: l.localite, poids_reel: num(l.poids_reel), poids_taxe: num(l.poids_taxe), montant_ht: num(l.montant_ht),
    idenvoi: l.idenvoi ? Number(l.idenvoi) : null, sans_transport: l.sans_transport, tarif_lu: l.tarif_lu ?? null,
    decision: l.decision ?? null, decision_note: l.decision_note ?? '', decision_par: l.decision_par ?? '',
    idenvoi_tricobot: l.idenvoi_tricobot ? Number(l.idenvoi_tricobot) : null, decision_tricobot: l.decision_tricobot ?? null,
    pourquoi_tricobot: l.pourquoi_tricobot ?? '', transport: t, controle: c,
  }
}

/** The clarification contacts of these invoices. */
async function clarificationsDe(sql: Sql, ids: readonly number[]): Promise<Map<number, Clarification>> {
  if (ids.length === 0) return new Map()
  const rows = await sql<(ContactClarification & { idfacture: number })[]>`
    SELECT idfacture, type, canal, to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS cree_le, coalesce(cree_par, '') AS cree_par
      FROM transporteur_facture_clarification WHERE idfacture IN ${sql(ids as number[])}`
  const par = new Map<number, ContactClarification[]>()
  for (const r of rows) par.set(Number(r.idfacture), [...(par.get(Number(r.idfacture)) ?? []), r])
  const out = new Map<number, Clarification>()
  for (const [id, c] of par) { const x = clarificationDe(c); if (x) out.set(id, x) }
  return out
}

function resumeDe(f: FactureBrute, lignes: readonly LigneFacture[], aujourdhui: string, clarification: Clarification | null): ResumeFacture {
  const echeance = echeanceDe(f)
  const statut = statutDe(lignes.map((l) => l.decision), tricobotAValider(f))
  return {
    id: Number(f.id), idtransporteur: Number(f.idtransporteur), numero: f.numero, date_facture: f.date_facture, echeance,
    total_ht: num(f.total_ht), total_ttc: num(f.total_ttc), lecteur: f.lecteur, nb_lignes: lignes.length,
    nb_ecarts: lignes.filter((l) => l.controle.etat === 'ecart').length,
    nb_a_rapprocher: lignes.filter((l) => l.controle.etat === 'a_rapprocher').length,
    nb_ecarts_notes: lignes.filter((l) => l.decision === 'ecart').length,
    nb_sans_decision: lignes.filter((l) => l.decision === null).length,
    tricobot: f.tricobot_propose_le ? {
      propose_le: f.tricobot_propose_le, valide_le: f.tricobot_valide_le, valide_par: f.tricobot_valide_par ?? '',
      decision: f.tricobot_decision, doutes: f.tricobot_doutes ?? [], mode: f.tricobot_mode, corrige: f.tricobot_corrige,
      doute_justifie: f.tricobot_doute_justifie, doute_pourquoi: f.tricobot_doute_pourquoi,
    } : null,
    statut, clarification: statut === 'ecart' ? clarification : null,
    action: actionFacture({ ...f, echeance }, statut, clarification, aujourdhui, f.transporteur_nom?.trim() ?? ''),
  }
}

/** A carrier's invoices, the latest first, with their lines checked. */
export async function listerFactures(idtransporteur: number, sql: Sql = mpsPg()): Promise<ResumeFacture[]> {
  const factures = await sql<FactureBrute[]>`
    SELECT ${COLONNES(sql)} FROM transporteur_facture
     WHERE idtransporteur = ${idtransporteur} AND supprime_le IS NULL ORDER BY date_facture DESC NULLS FIRST, id DESC`
  const lignes = await lignesDe(sql, factures.map((f) => Number(f.id)))
  const transports = await transportsDesLignes(sql, lignes)
  const controler = controles(transports)
  const clar = await clarificationsDe(sql, factures.map((f) => Number(f.id)))
  const aujourdhui = aujourdHuiParis()
  return factures.map((f) => resumeDe(
    f,
    lignes.filter((l) => Number(l.idfacture) === Number(f.id)).map((l) => ligneDe(l, transports.get(Number(l.id)) ?? null, controler(l))),
    aujourdhui, clar.get(Number(f.id)) ?? null,
  ))
}

export async function lireFacture(id: number, sql: Sql = mpsPg()): Promise<Facture | null> {
  const [f] = await sql<FactureBrute[]>`SELECT ${COLONNES(sql)} FROM transporteur_facture WHERE id = ${id} AND supprime_le IS NULL`
  if (!f) return null
  const brutes = await lignesDe(sql, [id])
  const transports = await transportsDesLignes(sql, brutes)
  const controler = controles(transports)
  const lignes = brutes.map((l) => ligneDe(l, transports.get(Number(l.id)) ?? null, controler(l)))
  const journal = await sql<{ quand: string; par: string | null; titre: string; details: string[] }[]>`
    SELECT to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS quand, cree_par AS par, titre, details
      FROM transporteur_facture_journal WHERE idfacture = ${id} ORDER BY cree_le DESC, id DESC`
  const retours = await sql<{ idligne: number; quoi: RetourTricobot['quoi']; tricobot: string; personne: string; pourquoi: string; par: string | null; le: string }[]>`
    SELECT idligne, quoi, tricobot, personne, pourquoi, cree_par AS par, to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS le
      FROM transporteur_facture_retour WHERE idfacture = ${id} ORDER BY cree_le, id`
  const tete = {
    total_transport: num(f.total_transport), gasoil_taux: num(f.gasoil_taux), gasoil_base: num(f.gasoil_base),
    gasoil_montant: num(f.gasoil_montant), contributions: f.contributions ?? [], total_ht: num(f.total_ht), tva: num(f.tva), total_ttc: num(f.total_ttc),
  }
  return {
    ...resumeDe(f, lignes, aujourdHuiParis(), (await clarificationsDe(sql, [id])).get(id) ?? null),
    ...tete,
    gasoil_libelle: f.gasoil_libelle, fichier_nom: f.fichier_nom, a_fichier: f.a_fichier, remarques: f.remarques ?? [],
    cree_le: f.cree_le, cree_par: f.cree_par ?? '',
    lignes,
    pied: controlerPied({ ...tete, lignes }),
    journal: journal.map((j) => ({ quand: j.quand, par: j.par ?? '', titre: j.titre, details: j.details ?? [], jalon: estJalon(j.titre) })),
    retours: retours.map((r) => ({ ...r, idligne: Number(r.idligne), par: r.par ?? '' })),
  }
}

/** The worst action of each carrier's invoices (list of « Transporteurs »). */
/** What a carrier's invoices ask, with how many wait for Tricobot's
 *  validation (`tricobot`: he takes over the carrier's screen, Vincent 2026-12-11). */
export type ActionFactures = ActionTransport & { nb: number; tricobot: number }

export async function actionsFactures(sql: Sql = mpsPg()): Promise<Map<number, ActionFactures>> {
  const rows = await sql<{
    id: number; idtransporteur: number; numero: string; date_facture: string | null; echeance: string | null; transporteur_nom: string | null
    decisions: (string | null)[]; tricobot_propose_le: string | null; tricobot_valide_le: string | null
  }[]>`
    SELECT f.id, f.idtransporteur, f.numero, f.date_facture::text AS date_facture, f.echeance::text AS echeance,
           f.tricobot_propose_le::text AS tricobot_propose_le, f.tricobot_valide_le::text AS tricobot_valide_le,
           (SELECT nom FROM transporteur WHERE idtransporteur = f.idtransporteur) AS transporteur_nom,
           coalesce((SELECT json_agg(l.decision) FROM transporteur_facture_ligne l WHERE l.idfacture = f.id), '[]') AS decisions
      FROM transporteur_facture f WHERE f.supprime_le IS NULL ORDER BY coalesce(f.echeance, f.date_facture)`
  const clar = await clarificationsDe(sql, rows.map((r) => Number(r.id)))
  const aujourdhui = aujourdHuiParis()
  const out = new Map<number, ActionFactures>()
  for (const r of rows) {
    const aValider = tricobotAValider(r)
    const a = actionFacture({ ...r, echeance: echeanceDe(r) }, statutDe(r.decisions, aValider), clar.get(Number(r.id)) ?? null, aujourdhui, r.transporteur_nom?.trim() ?? '')
    const id = Number(r.idtransporteur)
    const avant = out.get(id)
    if (!a) continue
    const t = aValider ? 1 : 0
    if (!avant) out.set(id, { ...a, nb: 1, tricobot: t })
    else out.set(id, { ...(avant.couleur === 'rouge' || a.couleur !== 'rouge' ? avant : a), nb: avant.nb + 1, tricobot: avant.tricobot + t })
  }
  for (const [id, a] of out) {
    if (a.nb > 1) out.set(id, { ...a, geste: `${a.nb} factures à traiter${a.couleur === 'rouge' ? ` : ${a.geste.charAt(0).toLowerCase()}${a.geste.slice(1)}` : ''}` })
  }
  return out
}

// ── The tab « Transports » of a carrier (Vincent 2026-12-10) ──
//
// Every transport of a carrier, with the invoice lines that bill it: to see
// which transports are billed, by which invoice, at what price against the
// price expected, and whether that invoice was checked. Computed, nothing
// stored for it. A transport not billed yet is neutral (the carrier is the
// one to act); only an invoice to check keeps its colour (actionFacture).

/** One invoice line billing a transport. */
export interface FacturationTransport {
  idfacture: number
  numero: string
  date_facture: string | null
  idligne: number
  recepisse: string
  montant_ht: number | null
  /** The price the line's check expects (the tarif of its day), null when none. */
  prix_tarif: number | null
  statut: StatutFacture
  /** Its PDF is stored (an invoice typed by hand may have none). */
  a_fichier: boolean
  /** The invoice's action (to check), null once checked. */
  action: ActionTransport | null
}

export interface TransportDuTransporteur {
  idenvoi: number
  /** 'YYYY-MM-DD': its departure declared, else its pickup planned, else its making. */
  depart: string
  statut: Transport['statut']
  destinataire: string
  destination: Transport['destination']
  lieu: Transport['lieu']
  nb_racks: number | null
  /** Weighed, else the estimate (goods + racks), else the goods alone. */
  poids: number | null
  poids_estime: boolean
  recepisse: string
  numero_suivi: string
  documents: Transport['documents']
  /** A free parcel: what it holds. */
  colis: string | null
  /** € HT expected: the « Prix convenu », else what the tarif gives for its lines. */
  prix_attendu: number | null
  source_prix: 'convenu' | 'tarif' | null
  factures: FacturationTransport[]
  /** € HT billed: the sum of its lines, null when not billed. */
  facture_ht: number | null
  /** Billed minus expected, € (null when one is missing). */
  ecart: number | null
}

/** One transport of a carrier with the lines billing it. Pure. */
export function transportDuTransporteur(t: Transport, lignes: readonly FacturationTransport[]): TransportDuTransporteur {
  const pese = t.poids_pese
  const estime = t.poids_brut ?? (t.poids > 0 ? t.poids : null)
  const factureHt = lignes.length > 0 && lignes.every((l) => l.montant_ht !== null)
    ? arrondi2(lignes.reduce((n, l) => n + (l.montant_ht ?? 0), 0)) : null
  const tarif = lignes.length > 0 && lignes.every((l) => l.prix_tarif !== null)
    ? arrondi2(lignes.reduce((n, l) => n + (l.prix_tarif ?? 0), 0)) : null
  const attendu = t.prix_convenu ?? tarif
  return {
    idenvoi: t.idenvoi, depart: departDe(t), statut: t.statut, destinataire: t.destinataire, destination: t.destination, lieu: t.lieu,
    nb_racks: t.nb_racks, poids: pese ?? estime, poids_estime: pese === null && estime !== null,
    recepisse: t.recepisse, numero_suivi: t.numero_suivi, documents: t.documents, colis: t.colis?.contenu ?? null,
    prix_attendu: attendu, source_prix: t.prix_convenu !== null ? 'convenu' : tarif !== null ? 'tarif' : null,
    factures: [...lignes],
    facture_ht: factureHt,
    ecart: factureHt !== null && attendu !== null ? arrondi2(factureHt - attendu) : null,
  }
}

/** The envois whose documents (or free parcel) name this carrier. */
async function envoisDuTransporteur(sql: Sql, idtransporteur: number): Promise<number[]> {
  const rows = await sql<{ idenvoi: number }[]>`
    SELECT ed.idenvoi FROM envoi_document ed
      JOIN expedition x ON x.idsociete = 1 AND x.idexpedition = ed.iddocument
     WHERE ed.type_doc = 'avis' AND x.idtransporteur = ${idtransporteur}
    UNION
    SELECT ed.idenvoi FROM envoi_document ed
      JOIN expedition_divers d ON d.idexpedition_divers = ed.iddocument
     WHERE ed.type_doc = 'avis_divers' AND d.idtransporteur = ${idtransporteur}
    UNION
    SELECT ed.idenvoi FROM envoi_document ed
      JOIN bon_transfert b ON b.idbon_transfert = ed.iddocument
     WHERE ed.type_doc = 'bon_transfert' AND b.idtransporteur = ${idtransporteur}
    UNION
    SELECT ed.idenvoi FROM envoi_document ed
      JOIN prospect_echantillons p ON p.id = ed.iddocument
     WHERE ed.type_doc = 'echantillons' AND p.idtransporteur = ${idtransporteur}
    UNION
    SELECT idenvoi FROM envoi_colis WHERE idtransporteur = ${idtransporteur}`
  return rows.map((r) => Number(r.idenvoi))
}

/** Tab « Transports »: every transport of a carrier, the latest departure
 *  first, with the lines of its invoices that bill it (a transport billed by
 *  this carrier shows even when its documents name another one). */
export async function listerTransportsDuTransporteur(idtransporteur: number, sql: Sql = mpsPg()): Promise<TransportDuTransporteur[]> {
  const factures = await sql<FactureBrute[]>`
    SELECT ${COLONNES(sql)} FROM transporteur_facture WHERE idtransporteur = ${idtransporteur} AND supprime_le IS NULL`
  const lignes = await lignesDe(sql, factures.map((f) => Number(f.id)))
  const [transportsLignes, ids] = await Promise.all([transportsDesLignes(sql, lignes), envoisDuTransporteur(sql, idtransporteur)])
  const controler = controles(transportsLignes)
  const clar = await clarificationsDe(sql, factures.map((f) => Number(f.id)))
  const statuts = new Map(factures.map((f) => [Number(f.id), statutDe(lignes.filter((l) => Number(l.idfacture) === Number(f.id)).map((l) => l.decision ?? null))]))
  const aujourdhui = aujourdHuiParis()
  const factureDe = new Map(factures.map((f) => [Number(f.id), f]))
  const parEnvoi = new Map<number, FacturationTransport[]>()
  for (const l of lignes) {
    const t = transportsLignes.get(Number(l.id))
    const f = factureDe.get(Number(l.idfacture))
    if (!t || !f) continue
    const echeance = echeanceDe(f)
    const liste = parEnvoi.get(t.idenvoi) ?? []
    liste.push({
      idfacture: Number(f.id), numero: f.numero, date_facture: f.date_facture, idligne: Number(l.id), recepisse: l.recepisse,
      montant_ht: num(l.montant_ht), prix_tarif: controler(l).prix_attendu, statut: statuts.get(Number(f.id)) ?? 'a_verifier', a_fichier: f.a_fichier,
      action: actionFacture({ ...f, echeance }, statuts.get(Number(f.id)) ?? 'a_verifier', clar.get(Number(f.id)) ?? null, aujourdhui, f.transporteur_nom?.trim() ?? ''),
    })
    parEnvoi.set(t.idenvoi, liste)
  }
  const transports = await lireTransportsDe([...new Set([...ids, ...parEnvoi.keys()])], sql)
  return transports
    .map((t) => transportDuTransporteur(t, parEnvoi.get(t.idenvoi) ?? []))
    .sort((a, b) => b.depart.localeCompare(a.depart) || b.idenvoi - a.idenvoi)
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
  constructor(public code: 'introuvable' | 'deja_deposee' | 'pas_un_pdf' | 'ligne_introuvable' | 'transport_introuvable' | 'deja_sur_la_facture' | 'pas_en_ecart' | 'pas_a_valider' | 'ligne_lue' | 'avis_requis', message: string, public idfacture?: number) { super(message) }
}

async function journaliser(tx: Sql, idfacture: number, titre: string, details: string[], par: Auteur): Promise<void> {
  await tx`INSERT INTO transporteur_facture_journal (idfacture, titre, details, cree_par_id, cree_par)
           VALUES (${idfacture}, ${titre}, ${tx.json(details)}, ${par.id}, ${par.nom})`
}

/** Who read an invoice, for its journal ('mazet': the deterministic reader of 2026-12-08 to 2026-12-10). */
const NOM_LECTEUR: Record<string, string> = { mazet: 'lecteur Mazet', tricobot: `agent ${FACTURES_TRANSPORT_NOM}` }

/** An invoice dropped as a PDF by a person (« Ajouter une facture »): read at
 *  once by Tricobot, saved with its lines, even unread (to type). */
export async function deposerFacture(
  idtransporteur: number, fichier: { nom: string; type: string; contenu: Buffer }, par: Auteur, sql: Sql = mpsPg(),
): Promise<{ id: number; lue: boolean }> {
  const d = await deposer(idtransporteur, fichier, par, sql)
  return { id: d.id!, lue: d.lue }
}

/** What became of one PDF. `id` null = nothing stored (`motif` says why);
 *  `deja` = an invoice of that number was already there (`id` is it). */
export interface Depot {
  id: number | null
  lue: boolean
  deja: boolean
  run: AgentRun | null
  motif: string | null
}

/** The one sequence of a dropped PDF, for « Ajouter une facture » and for a
 *  mail the Triage handed over (agents/factures-transport/recevoir.ts): read
 *  (`lireFactureTransport`), store, tie the run to the invoice, propose the
 *  verification. With `origine` (the Triage): nothing is stored when the
 *  reading found neither a number nor a line (a relance, a relevé, CGV, or a
 *  reading that failed), and an invoice already there is « déjà là », not an
 *  error. Refused (RefusFacture) when the file is no PDF. */
export async function deposer(
  idtransporteur: number, fichier: { nom: string; type: string; contenu: Buffer }, par: Auteur, sql: Sql = mpsPg(),
  origine?: OrigineLecture,
): Promise<Depot> {
  if (!/pdf/i.test(fichier.type) && !/\.pdf$/i.test(fichier.nom)) throw new RefusFacture('pas_un_pdf', 'Déposez la facture en PDF.')
  if (!fichier.contenu.subarray(0, 1024).toString('latin1').includes('%PDF')) throw new RefusFacture('pas_un_pdf', 'Ce fichier n’est pas un PDF lisible.')
  const [tr] = await sql<{ nom: string }[]>`SELECT trim(nom::text) AS nom FROM transporteur WHERE idtransporteur = ${idtransporteur}`
  const lecture = await lireFactureTransport({ pdf: { nom: fichier.nom, contenu: fichier.contenu }, idtransporteur, transporteur: tr?.nom ?? '', par, origine })
  const lue = lecture.lue
  if (origine && !estUneFacture(lue)) {
    return { id: null, lue: false, deja: false, run: lecture.run, motif: lecture.lue ? 'Ni numéro ni ligne lus : ce n’est pas une facture, rien n’est créé dans Expe.' : `${lecture.motif.replace(/\. À saisir$/, '')} : rien n’est créé dans Expe.` }
  }
  let enregistree: { id: number; lue: boolean }
  try {
    enregistree = await sql.begin(async (t) => {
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
        await tx`INSERT INTO transporteur_facture_ligne (idfacture, ordre, recepisse, jour, destinataire, departement, localite, poids_reel, poids_taxe, montant_ht, tarif_lu)
                 VALUES (${id}, ${i}, ${l.recepisse}, ${l.jour}, ${l.destinataire}, ${l.departement}, ${l.localite}, ${l.poids_reel}, ${l.poids_taxe}, ${l.montant_ht},
                         ${l.tarif ? tx.json(l.tarif as unknown as Parameters<typeof tx.json>[0]) : null})`
      }
      await journaliser(tx, id, `Déposée (${fichier.nom})`, [], par)
      await journaliser(tx, id,
        lecture.lue ? `Lue par Tricobot (${NOM_LECTEUR[lecture.lue.lecteur]}, v${lecture.run.version})` : lecture.motif,
        lecture.lue ? [`${lecture.lue.lignes.length} ligne${lecture.lue.lignes.length > 1 ? 's' : ''}`, ...lecture.lue.remarques] : [],
        { id: 0, nom: 'Tricobot' })
      return { id, lue: lue !== null }
    }) as { id: number; lue: boolean }
  } catch (err) {
    if (origine && err instanceof RefusFacture && err.code === 'deja_deposee' && err.idfacture) {
      return { id: err.idfacture, lue: false, deja: true, run: lecture.run, motif: err.message }
    }
    throw err
  }
  if (lecture.run) await rattacherFacture(lecture.run.id, enregistree.id)
  if (lue) await journaliserTarif(enregistree.id, lecture.run.resultat as { tarifs?: { libelle: string }[]; tarif_motif?: string }, sql)
  if (lue) await proposerVerification(enregistree.id, sql)
  return { ...enregistree, deja: false, run: lecture.run, motif: null }
}

/** A reading worth an invoice in Expe: a number or at least one line. */
export const estUneFacture = (lue: FactureLue | null): boolean => !!lue && (!!lue.numero || lue.lignes.length > 0)

/** What Tricobot read in the tariff (v2), in the invoice's journal. Never
 *  blocks the invoice. */
async function journaliserTarif(id: number, r: { tarifs?: { libelle: string }[]; tarif_motif?: string }, sql: Sql): Promise<void> {
  try {
    if (!r.tarifs && !r.tarif_motif) return
    const f = await lireFacture(id, sql)
    if (!f) return
    const trouves = f.lignes.filter((l) => l.controle.tarif?.prix != null)
    const details = (r.tarifs ?? []).map((t) => `Tarif « ${t.libelle} »`)
    if (r.tarif_motif) details.push(r.tarif_motif)
    for (const l of f.lignes.filter((x) => x.controle.tarif && x.controle.tarif.prix === null)) {
      details.push(`Ligne ${l.recepisse || l.ordre + 1} : ${l.controle.tarif!.case || 'prix non trouvé'}`)
    }
    await journaliser(sql, id, `Tarif lu par Tricobot : ${trouves.length} ligne${trouves.length > 1 ? 's' : ''} sur ${f.lignes.length} avec un prix`, details, { id: 0, nom: 'Tricobot' })
  } catch (err) {
    console.error('Journaling the tariff reading of carrier invoice', id, err)
  }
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
    await jugerAutonome(tx, id, par)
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
export async function rapprocherLigne(idligne: number, r: Rapprochement, par: Auteur, sql: Sql = mpsPg(), pourquoi = ''): Promise<void> {
  const [l] = await sql<{ idfacture: number; recepisse: string; idenvoi: number | null; idenvoi_tricobot: number | null }[]>`
    SELECT idfacture, recepisse, idenvoi, idenvoi_tricobot FROM transporteur_facture_ligne WHERE id = ${idligne}`
  if (!l) throw new RefusFacture('ligne_introuvable', 'Cette ligne n’existe plus.')
  if (!('idenvoi' in r && Number(r.idenvoi) === Number(l.idenvoi_tricobot))) await jugerAutonome(sql, Number(l.idfacture), par)
  // The transport the line is on now: chosen, else the one carrying its
  // récépissé. Taken off, it loses that récépissé: otherwise the line finds
  // it again by it at once and taking it off does nothing (Vincent
  // 2026-12-11). It was wrong anyway: given by a match by date, or mistyped.
  const [avant] = l.idenvoi
    ? await sql<{ id: number; recepisse: string }[]>`SELECT id, recepisse FROM envoi WHERE id = ${l.idenvoi}`
    : l.recepisse ? await sql<{ id: number; recepisse: string }[]>`SELECT id, recepisse FROM envoi WHERE recepisse = ${l.recepisse} LIMIT 1` : []
  if (avant && l.recepisse && avant.recepisse === l.recepisse && !('idenvoi' in r && Number(r.idenvoi) === Number(avant.id))) {
    await modifierTransport(Number(avant.id), { recepisse: '' }, par, sql)
  }
  // Tricobot's matching replaced while his proposal waits: a lesson for him.
  const aValider = par.nom !== 'Tricobot' && await statutActuel(sql, Number(l.idfacture)) === 'a_valider'
  // Back to the transport he chose: he was right, the change is no lesson.
  if (aValider && 'idenvoi' in r && Number(r.idenvoi) === Number(l.idenvoi_tricobot)) {
    await sql`DELETE FROM transporteur_facture_retour WHERE idligne = ${idligne} AND quoi = 'rapprochement'`
  } else if (aValider) {
    // One retour per line: taking his transport off, then choosing another, is
    // one correction; the why given first is kept when the second says none.
    const [avant] = await sql<{ pourquoi: string }[]>`
      DELETE FROM transporteur_facture_retour WHERE idligne = ${idligne} AND quoi = 'rapprochement' RETURNING pourquoi`
    await noterRetour(sql, { idfacture: Number(l.idfacture), id: idligne }, 'rapprochement',
      l.idenvoi_tricobot ? `Transport N° ${l.idenvoi_tricobot}` : 'Aucun transport',
      'idenvoi' in r ? `Transport N° ${r.idenvoi}` : 'sans_transport' in r ? `Sans transport : ${r.sans_transport}` : 'À rapprocher',
      pourquoi.trim() || avant?.pourquoi || '', par)
  }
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

/** Manual matching (Vincent 2026-12-10, step « Rapprochement »): one of the
 *  carrier's transports put on the invoice as a line of its own, built from
 *  what WE know of it (its day, récépissé, destinataire, town); the billed
 *  weight and amount are left to the step « Vérification ». Refused once the
 *  invoice is checked, or when the transport is already on it. */
export async function ajouterTransport(idfacture: number, idenvoi: number, par: Auteur, sql: Sql = mpsPg(), pourquoi = ''): Promise<{ idligne: number }> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await factureOuverte(tx, idfacture)
    await jugerAutonome(tx, idfacture, par)
    const [deja] = await tx`SELECT 1 FROM transporteur_facture_ligne WHERE idfacture = ${idfacture} AND idenvoi = ${idenvoi}`
    if (deja) throw new RefusFacture('deja_sur_la_facture', `Le transport N° ${idenvoi} est déjà sur cette facture.`)
    const [brut] = await lireTransportsDe([idenvoi], tx)
    if (!brut) throw new RefusFacture('transport_introuvable', 'Ce transport n’existe plus.')
    const tr = transportFacture(brut)
    const [{ ordre }] = await tx<{ ordre: number }[]>`
      SELECT coalesce(max(ordre) + 1, 0)::int AS ordre FROM transporteur_facture_ligne WHERE idfacture = ${idfacture}`
    const [l] = await tx<{ id: number }[]>`
      INSERT INTO transporteur_facture_ligne (idfacture, ordre, recepisse, jour, destinataire, departement, localite, idenvoi)
      VALUES (${idfacture}, ${ordre}, ${tr.recepisse}, ${tr.depart || null}, ${tr.destinataire},
              ${(tr.destination?.cp ?? '').slice(0, 2)}, ${tr.destination?.ville ?? ''}, ${idenvoi})
      RETURNING id`
    await journaliser(tx, idfacture, `Transport N° ${idenvoi} rapproché`, [tr.destinataire].filter(Boolean), par)
    // A transport Tricobot left off while his proposal waits: a lesson for him.
    if (par.nom !== 'Tricobot' && await statutActuel(tx, idfacture) === 'a_valider') {
      await noterRetour(tx, { idfacture, id: Number(l.id) }, 'rapprochement', 'Pas sur la facture', `Transport N° ${idenvoi} ajouté`, pourquoi, par)
    }
    return { idligne: Number(l.id) }
  }) as Promise<{ idligne: number }>
}

/** A line taken off the invoice (a transport rapproché by mistake). Refused for
 *  a line read on the invoice (its transport changes instead). */
export async function retirerLigne(idligne: number, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [l] = await tx<{ idfacture: number; idenvoi: number | null; recepisse: string; lue: boolean }[]>`
      SELECT l.idfacture, l.idenvoi, l.recepisse,
             (l.montant_ht IS NOT NULL OR l.poids_reel IS NOT NULL OR l.tarif_lu IS NOT NULL) AS lue
        FROM transporteur_facture_ligne l JOIN transporteur_facture f ON f.id = l.idfacture
       WHERE l.id = ${idligne} AND f.supprime_le IS NULL FOR UPDATE OF f`
    if (!l) throw new RefusFacture('ligne_introuvable', 'Cette ligne n’existe plus.')
    // A line the invoice carries is the invoice: only its transport changes.
    if (l.lue) throw new RefusFacture('ligne_lue', 'Cette ligne est sur la facture : changez son rapprochement plutôt que de la retirer.')
    await factureOuverte(tx, Number(l.idfacture))
    await tx`DELETE FROM transporteur_facture_ligne WHERE id = ${idligne}`
    // Taken off again: the lesson of its adding goes with it.
    await tx`DELETE FROM transporteur_facture_retour WHERE idligne = ${idligne}`
    await journaliser(tx, Number(l.idfacture), l.idenvoi ? `Transport N° ${l.idenvoi} retiré de la facture` : `Ligne ${l.recepisse} retirée`, [], par)
  })
}

// ── Step « Vérification »: a person's verdict ─────────────

const corpsDecision = z.object({
  decision: z.enum(['conforme', 'ecart']).nullable(),
  note: z.string().max(500).default(''),
})
export type Decision = z.infer<typeof corpsDecision>
export function lireDecision(body: unknown): Decision | null {
  const r = corpsDecision.safeParse(body)
  if (!r.success) return null
  // An écart says what is wrong.
  if (r.data.decision === 'ecart' && !r.data.note.trim()) return null
  return { decision: r.data.decision, note: r.data.decision === 'ecart' ? r.data.note.trim() : '' }
}

/** The invoice exists (locked for the change). */
async function factureOuverte(tx: Sql, idfacture: number): Promise<void> {
  const [f] = await tx`SELECT 1 FROM transporteur_facture WHERE id = ${idfacture} AND supprime_le IS NULL FOR UPDATE`
  if (!f) throw new RefusFacture('introuvable', 'Cette facture n’existe plus.')
}

/** The state of an invoice now, Tricobot's proposal awaiting included. */
async function statutActuel(tx: Sql, idfacture: number): Promise<StatutFacture> {
  const [f] = await tx<{ tricobot_propose_le: string | null; tricobot_valide_le: string | null }[]>`
    SELECT tricobot_propose_le::text AS tricobot_propose_le, tricobot_valide_le::text AS tricobot_valide_le FROM transporteur_facture WHERE id = ${idfacture}`
  const decisions = (await tx<{ decision: string | null }[]>`SELECT decision FROM transporteur_facture_ligne WHERE idfacture = ${idfacture}`).map((r) => r.decision)
  return statutDe(decisions, !!f && tricobotAValider(f))
}

const libelleDecision = (d: string | null) => (d === 'conforme' ? 'Conforme' : d === 'ecart' ? 'Écart' : 'Sans verdict')

/** A person changed what Tricobot proposed while it waits for its validation:
 *  the fact, with why, for his score and his lessons. */
async function noterRetour(
  tx: Sql, l: { idfacture: number; id: number }, quoi: RetourTricobot['quoi'], tricobot: string, personne: string, pourquoi: string, par: Auteur,
): Promise<void> {
  await tx`INSERT INTO transporteur_facture_retour (idfacture, idligne, quoi, tricobot, personne, pourquoi, cree_par_id, cree_par)
           VALUES (${l.idfacture}, ${l.id}, ${quoi}, ${tricobot}, ${personne}, ${pourquoi.trim()}, ${par.id}, ${par.nom})`
}

/** One line « conforme », « écart » with its note, or back to undecided.
 *  Journaled; the invoice's state follows. When it becomes conforme,
 *  Tricobot's reading is scored (what was corrected since). */
export async function deciderLigne(idligne: number, d: Decision, par: Auteur, sql: Sql = mpsPg(), pourquoi = ''): Promise<void> {
  const fait = await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [l] = await tx<{ idfacture: number; recepisse: string; idenvoi: number | null; decision: string | null; decision_tricobot: string | null; pourquoi_tricobot: string }[]>`
      SELECT idfacture, recepisse, idenvoi, decision, decision_tricobot, pourquoi_tricobot FROM transporteur_facture_ligne WHERE id = ${idligne}`
    if (!l) throw new RefusFacture('ligne_introuvable', 'Cette ligne n’existe plus.')
    const idfacture = Number(l.idfacture)
    await factureOuverte(tx, idfacture)
    const avant = await statutActuel(tx, idfacture)
    if (d.decision !== l.decision_tricobot) await jugerAutonome(tx, idfacture, par)
    // Tricobot's verdict replaced while his proposal waits: a lesson for him.
    if (avant === 'a_valider' && l.decision_tricobot && d.decision !== null && d.decision !== l.decision_tricobot) {
      await noterRetour(tx, { idfacture, id: idligne }, 'decision', libelleDecision(l.decision_tricobot),
        `${libelleDecision(d.decision)}${d.note ? ` : ${d.note}` : ''}`, pourquoi, par)
    }
    // Back to Tricobot's own verdict before validating: he was right, his
    // verdict is his again and the change is no lesson.
    const sienne = avant === 'a_valider' && !!l.decision_tricobot && d.decision === l.decision_tricobot
    if (sienne) await tx`DELETE FROM transporteur_facture_retour WHERE idligne = ${idligne} AND quoi = 'decision'`
    const note = sienne && d.decision === 'ecart' ? l.pourquoi_tricobot : d.note
    await tx`
      UPDATE transporteur_facture_ligne SET decision = ${d.decision}, decision_note = ${note},
        decision_le = ${d.decision ? tx`now()` : null}, decision_par = ${d.decision ? (sienne ? 'Tricobot' : par.nom) : null}
      WHERE id = ${idligne}`
    const apres = await statutActuel(tx, idfacture)
    const quoi = l.idenvoi ? `Transport N° ${l.idenvoi}` : `Ligne ${l.recepisse || 'sans récépissé'}`
    await journaliser(tx, idfacture,
      d.decision === 'conforme' ? `${quoi} conforme` : d.decision === 'ecart' ? `${quoi} en écart` : `${quoi} à revoir`,
      d.note ? [d.note] : [], par)
    if (apres !== avant && (apres === 'conforme' || apres === 'ecart')) {
      await journaliser(tx, idfacture, apres === 'conforme' ? 'Facture conforme' : 'Facture en écart', [], par)
    }
    const [f] = await tx<{ propose: boolean }[]>`SELECT tricobot_propose_le IS NOT NULL AS propose FROM transporteur_facture WHERE id = ${idfacture}`
    return { idfacture, devientConforme: apres === 'conforme' && avant !== 'conforme', tricobot: !!f?.propose }
  }) as { idfacture: number; devientConforme: boolean; tricobot: boolean }
  // An invoice Tricobot checked is scored at its validation (validerVerification).
  if (fait.devientConforme && !fait.tricobot) await noterLecture(fait.idfacture, par, sql)
}

// ── Tricobot matches and checks (supervised) ─────────────
//
// Vincent 2026-12-10: once he read an invoice, Tricobot does the two steps
// himself. Matching: the transport whose récépissé the line carries, else the
// one transport of the carrier to that département within 3 days. Checking:
// the code's own check of the line (controlerLigne: the price billed against
// the « Prix convenu », else the tariff he read), never the model's opinion.
// His proposal is written on the lines, with a copy that never changes, and
// counts once a person validates it; what she changes before, with why, is
// his lesson and his score.

const TRICOBOT: Auteur = { id: 0, nom: 'Tricobot' }
const euroTb = (n: number) => `${n.toFixed(2).replace('.', ',')} €`

/** Tricobot's verdict on a line, from its check. Pure. */
export function verdictTricobot(
  l: Pick<LigneFacture, 'recepisse' | 'montant_ht'>, c: ControleLigne,
): { decision: 'conforme' | 'ecart' | null; pourquoi: string } {
  if (c.etat === 'a_rapprocher') return { decision: null, pourquoi: `Je n’ai trouvé aucun transport pour le récépissé ${l.recepisse || '(aucun)'} : à rapprocher.` }
  if (l.montant_ht === null) return { decision: null, pourquoi: 'Je n’ai pas lu de montant sur cette ligne : à vérifier sur le PDF.' }
  if (c.prix_attendu === null) return { decision: null, pourquoi: `Je ne peux pas vérifier le prix : ${c.message ?? 'aucun prix attendu'}.`.replace('..', '.') }
  // The price once: where it comes from, its calculation, then the billed one against it.
  const attendu = c.source === 'convenu'
    ? `Prix convenu : ${euroTb(c.prix_attendu)}.`
    : `Tarif (${c.tarif?.case ?? c.tarif?.document ?? 'tarif lu'}) : ${c.tarif?.calcul ?? euroTb(c.prix_attendu)}.`
  if (c.etat === 'ok') return { decision: 'conforme', pourquoi: `${attendu} Facturé pareil.` }
  const ecart = c.ecart_prix ?? l.montant_ht - c.prix_attendu
  return { decision: 'ecart', pourquoi: `${attendu} Facturé ${euroTb(l.montant_ht)} : ${ecart > 0 ? '+' : ''}${euroTb(ecart)}.` }
}

/** Would Tricobot validate this invoice alone (Vincent 2026-12-11)? Only when
 *  nothing is left to doubt: every line matched by its récépissé (never by the
 *  date) and conforme, the foot recomputes, no remark on the PDF, a number, no
 *  avoir. Otherwise he asks, and says why: each doubt one sentence. An écart is
 *  always asked (it leads to a mail to the carrier). Pure. */
export function doutesTricobot(f: {
  numero: string
  remarques: readonly string[]
  pied: readonly Pick<ControlePied, 'libelle' | 'ok'>[]
  lignes: readonly Pick<LigneFacture, 'idenvoi_tricobot' | 'decision_tricobot' | 'pourquoi_tricobot'>[]
}): string[] {
  const doutes: string[] = []
  const n = (k: number, un: string, plusieurs: string) => `${k} ${k > 1 ? plusieurs : un}`
  if (f.lignes.length === 0) doutes.push('Je n’ai lu aucune ligne sur cette facture.')
  if (!f.numero) doutes.push('Je n’ai pas lu son numéro.')
  const sans = f.lignes.filter((l) => l.idenvoi_tricobot === null).length
  if (sans) doutes.push(`${n(sans, 'ligne', 'lignes')} sans transport trouvé.`)
  const parDate = f.lignes.filter((l) => l.idenvoi_tricobot !== null && l.pourquoi_tricobot.startsWith('Seul transport')).length
  if (parDate) doutes.push(`${n(parDate, 'ligne rapprochée', 'lignes rapprochées')} par la date, pas par le récépissé.`)
  const ecarts = f.lignes.filter((l) => l.decision_tricobot === 'ecart').length
  if (ecarts) doutes.push(`${n(ecarts, 'écart', 'écarts')} de prix.`)
  const nonVerifiees = f.lignes.filter((l) => l.idenvoi_tricobot !== null && l.decision_tricobot === null).length
  if (nonVerifiees) doutes.push(`${n(nonVerifiees, 'ligne que je n’ai pas pu vérifier', 'lignes que je n’ai pas pu vérifier')}.`)
  const faux = f.pied.filter((p) => !p.ok)
  if (faux.length) doutes.push(`Le pied ne retombe pas : ${faux.map((p) => p.libelle).join(', ')}.`)
  for (const r of f.remarques) doutes.push(`Sur le PDF : ${r.replace(/\.$/, '')}.`)
  return doutes
}

/** Tricobot matches and checks every line of an invoice he read; his
 *  proposal waits for a person (statut 'a_valider'). Lines a person already
 *  matched or decided are kept as they are. */
export async function proposerVerification(idfacture: number, sql: Sql = mpsPg()): Promise<void> {
  const f = await lireFacture(idfacture, sql)
  if (!f || f.lignes.length === 0) return
  // 1. Matching: the récépissé, else the one candidate within 3 days not taken.
  const pris = new Set(f.lignes.map((l) => l.transport?.idenvoi).filter((x): x is number => !!x))
  const rapproches: string[] = []
  for (const l of f.lignes) {
    let id = l.idenvoi ?? l.transport?.idenvoi ?? null
    let comment = l.idenvoi ? '' : l.transport ? `Récépissé ${l.recepisse} : transport N° ${l.transport.idenvoi}.` : ''
    if (!id && !l.sans_transport) {
      const jour = l.jour ? Date.parse(`${l.jour}T12:00:00Z`) : null
      const proches = (await candidats(l.id, sql)).filter((t) => !pris.has(t.idenvoi)
        && jour !== null && Math.abs(Date.parse(`${t.depart}T12:00:00Z`) - jour) <= 3 * 86_400_000)
      if (proches.length === 1) {
        id = proches[0].idenvoi
        comment = `Seul transport vers le ${l.departement} parti autour du ${l.jour?.split('-').reverse().join('/')} : N° ${id}.`
      }
    }
    if (id && !l.idenvoi) {
      pris.add(id)
      await rapprocherLigne(l.id, { idenvoi: id }, TRICOBOT, sql)
    }
    await sql`UPDATE transporteur_facture_ligne SET idenvoi_tricobot = ${id}, pourquoi_tricobot = ${comment} WHERE id = ${l.id}`
    if (id) rapproches.push(String(id))
  }
  // 2. Checking, on the lines now matched.
  const g = await lireFacture(idfacture, sql)
  if (!g) return
  let conformes = 0, ecarts = 0, sans = 0
  for (const l of g.lignes) {
    const v = verdictTricobot(l, l.controle)
    const pourquoi = [l.pourquoi_tricobot, v.pourquoi].filter(Boolean).join(' ')
    await sql`UPDATE transporteur_facture_ligne SET decision_tricobot = ${v.decision}, pourquoi_tricobot = ${pourquoi} WHERE id = ${l.id}`
    if (l.decision === null && v.decision) {
      await sql`UPDATE transporteur_facture_ligne SET decision = ${v.decision}, decision_note = ${v.decision === 'ecart' ? v.pourquoi : ''},
                  decision_le = now(), decision_par = 'Tricobot' WHERE id = ${l.id}`
    }
    if (v.decision === 'conforme') conformes += 1
    else if (v.decision === 'ecart') ecarts += 1
    else sans += 1
  }
  // 3. His point: would he validate it alone? Drawn alone in autonomie and
  // sure of it, he does (doctrine §2: a doubt always hands over).
  const h = await lireFacture(idfacture, sql)
  if (!h) return
  const doutes = doutesTricobot(h)
  const decision = doutes.length ? 'aide' : 'saisie'
  const seul = decision === 'saisie' && await tirerVerification()
  await sql`UPDATE transporteur_facture SET tricobot_propose_le = now(), tricobot_valide_le = NULL, tricobot_valide_par = NULL,
              tricobot_decision = ${decision}, tricobot_doutes = ${sql.json(doutes)}, tricobot_mode = ${seul ? 'autonome' : 'supervise'},
              tricobot_corrige = false, tricobot_doute_justifie = NULL, tricobot_doute_pourquoi = '' WHERE id = ${idfacture}`
  const n = g.lignes.length
  await journaliser(sql, idfacture, `Vérifiée par Tricobot : ${rapproches.length} ligne${rapproches.length > 1 ? 's' : ''} rapprochée${rapproches.length > 1 ? 's' : ''} sur ${n}`, [
    `${conformes} conforme${conformes > 1 ? 's' : ''}, ${ecarts} en écart${sans ? `, ${sans} sans verdict` : ''}`,
    ...(doutes.length ? ['Il ne l’aurait pas validée seul :', ...doutes] : []),
  ], TRICOBOT)
  if (seul) {
    await sql`UPDATE transporteur_facture SET tricobot_valide_le = now(), tricobot_valide_par = 'Tricobot' WHERE id = ${idfacture}`
    await journaliser(sql, idfacture, 'Vérification de Tricobot validée', ['seul, en autonomie'], TRICOBOT)
    await journaliser(sql, idfacture, 'Facture conforme', [], TRICOBOT)
  }
}

/** The draw of the skill « Facturation » (key verification) (store.ts): never alone outside autonomie. */
async function tirerVerification(): Promise<boolean> {
  try {
    return await tirerCompetence(FACTURES_TRANSPORT_SLUG, FACTURES_TRANSPORT_VERSION_INITIALE, COMPETENCE_VERIFICATION, 'supervise')
  } catch (err) {
    console.error('Drawing Tricobot’s invoice verification', err)
    return false
  }
}

/** A person changes an invoice Tricobot validated alone: his point is judged
 *  wrong (fiabilité), and the console proposes to step down (doctrine §5). */
async function jugerAutonome(sql: Sql, idfacture: number, par: Auteur): Promise<void> {
  if (par.nom === 'Tricobot') return
  await sql`UPDATE transporteur_facture SET tricobot_corrige = true
             WHERE id = ${idfacture} AND tricobot_mode = 'autonome' AND tricobot_valide_par = 'Tricobot' AND NOT tricobot_corrige`
}

/** A person validates Tricobot's proposal (as it is now, her changes
 *  included): the invoice's state follows its lines, and Tricobot is scored
 *  on his reading and on what she changed of his matching and verdicts. */
export async function validerVerification(
  idfacture: number, par: Auteur, sql: Sql = mpsPg(),
  /** An aide: « Ai-je bien fait de te demander ? » (required then; its why required on « non »). */
  avis: { justifie: boolean; pourquoi: string } | null = null,
): Promise<void> {
  const fait = await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await factureOuverte(tx, idfacture)
    if (await statutActuel(tx, idfacture) !== 'a_valider') throw new RefusFacture('pas_a_valider', 'Il n’y a pas de vérification de Tricobot à valider sur cette facture.')
    const [{ tricobot_decision: decision }] = await tx<{ tricobot_decision: string | null }[]>`SELECT tricobot_decision FROM transporteur_facture WHERE id = ${idfacture}`
    if (decision === 'aide' && !avis) throw new RefusFacture('avis_requis', 'Dis à Tricobot s’il a bien fait de te demander.')
    if (avis && !avis.justifie && !avis.pourquoi.trim()) throw new RefusFacture('avis_requis', 'Dis à Tricobot ce qui lui aurait permis de décider seul.')
    await tx`UPDATE transporteur_facture SET tricobot_valide_le = now(), tricobot_valide_par = ${par.nom},
               tricobot_doute_justifie = ${decision === 'aide' ? avis!.justifie : null},
               tricobot_doute_pourquoi = ${decision === 'aide' ? avis!.pourquoi.trim() : ''} WHERE id = ${idfacture}`
    const retours = await tx<{ quoi: string; tricobot: string; personne: string; pourquoi: string; recepisse: string }[]>`
      SELECT r.quoi, r.tricobot, r.personne, r.pourquoi, coalesce(l.recepisse, '') AS recepisse
        FROM transporteur_facture_retour r LEFT JOIN transporteur_facture_ligne l ON l.id = r.idligne
       WHERE r.idfacture = ${idfacture} ORDER BY r.cree_le, r.id`
    const lignes = retours.map((r) => `Récépissé ${r.recepisse}, ${r.quoi === 'decision' ? 'verdict' : 'rapprochement'} : ${r.tricobot} → ${r.personne}`)
    await journaliser(tx, idfacture, 'Vérification de Tricobot validée', retours.length ? lignes : ['sans changement'], par)
    const apres = await statutActuel(tx, idfacture)
    if (apres === 'conforme' || apres === 'ecart') await journaliser(tx, idfacture, apres === 'conforme' ? 'Facture conforme' : 'Facture en écart', [], par)
    if (decision === 'aide' && avis) {
      await journaliser(tx, idfacture, avis.justifie ? 'Tricobot a bien fait de demander' : 'Tricobot pouvait décider seul', avis.pourquoi.trim() ? [avis.pourquoi.trim()] : [], par)
    }
    return {
      corrections: lignes,
      commentaire: [
        ...retours.filter((r) => r.pourquoi).map((r) => `Récépissé ${r.recepisse} : ${r.pourquoi}`),
        ...(avis?.pourquoi.trim() ? [`${avis.justifie ? 'Il a bien fait de demander' : 'Il pouvait décider seul'} : ${avis.pourquoi.trim()}`] : []),
      ].join('\n'),
    }
  }) as { corrections: string[]; commentaire: string }
  const corrections = await noterLecture(idfacture, par, sql, fait)
  // His point (fiabilité): anything changed of his matching, his verdicts or his reading.
  await sql`UPDATE transporteur_facture SET tricobot_corrige = ${fait.corrections.length > 0 || corrections > 0} WHERE id = ${idfacture}`
}

// ── Clarifying an écart with the carrier ─────────────────

/** What we know of an invoice for its clarification mail. */
export interface FactureAClarifier {
  id: number; numero: string; date_facture: string | null; total_ht: number | null; idtransporteur: number
  statut: StatutFacture
  ecarts: { jour: string | null; recepisse: string; destinataire: string; departement: string; localite: string; note: string }[]
  /** The request mailed (to answer in its thread), null when none was. */
  fil: { to: string[]; cc: string[]; sujet: string; message_id: string; thread_id: string | null } | null
}

export async function factureAClarifier(id: number, sql: Sql = mpsPg()): Promise<FactureAClarifier | null> {
  const f = await lireFacture(id, sql)
  if (!f) return null
  const [d] = await sql<{ destinataires: { to?: string[]; cc?: string[] }; sujet: string; message_id: string; thread_id: string | null }[]>`
    SELECT destinataires, sujet, message_id, thread_id FROM transporteur_facture_clarification
     WHERE idfacture = ${id} AND type = 'demande' AND canal = 'email' ORDER BY cree_le DESC LIMIT 1`
  return {
    id: f.id, numero: f.numero, date_facture: f.date_facture, total_ht: f.total_ht, idtransporteur: f.idtransporteur, statut: f.statut,
    ecarts: f.lignes.filter((l) => l.decision === 'ecart').map((l) => ({
      jour: l.jour, recepisse: l.recepisse, destinataire: l.transport?.destinataire || l.destinataire,
      departement: l.departement, localite: l.localite, note: l.decision_note,
    })),
    fil: d ? { to: d.destinataires?.to ?? [], cc: d.destinataires?.cc ?? [], sujet: d.sujet, message_id: d.message_id, thread_id: d.thread_id } : null,
  }
}

const euro = (n: number | null) => (n === null ? '' : `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`)

/** The request's subject and text, as Laetitia would write it. Pure. */
export function mailClarification(f: Pick<FactureAClarifier, 'numero' | 'date_facture' | 'total_ht' | 'ecarts'>): { sujet: string; corps: string } {
  const lignes = f.ecarts.map((e) => {
    const ou = [e.destinataire, [e.departement, e.localite].filter(Boolean).join(' ')].filter(Boolean).join(', ')
    return `- ${e.jour ? `${jj(e.jour)}, ` : ''}récépissé ${e.recepisse || '?'} (${ou}) : ${e.note}`
  })
  return {
    sujet: `Facture N°${f.numero || '?'} - demande de clarification - ETS Malterre`,
    corps: [
      'Bonjour,',
      '',
      `En vérifiant votre facture N°${f.numero || '?'}${f.date_facture ? ` du ${jj(f.date_facture)}` : ''}${f.total_ht !== null ? ` (${euro(f.total_ht)} HT)` : ''}, ` +
        `nous avons relevé ${f.ecarts.length > 1 ? 'les écarts suivants' : 'l’écart suivant'} :`,
      ...lignes,
      '',
      `Pourriez-vous nous ${f.ecarts.length > 1 ? 'les' : 'l’'}expliquer, ou nous adresser un avoir ?`,
      '',
      'Merci d’avance,',
      'Cordialement,',
    ].join('\n'),
  }
}

/** The text of a relance, sent in the request's thread. Pure. */
export function mailRelanceClarification(numero: string): string {
  return `Bonjour,\n\nAvez-vous pu regarder notre demande ci-dessous au sujet de votre facture N°${numero || '?'} ? ` +
    'Merci de nous indiquer ce qu’il en est.\n\nCordialement,'
}

/** A clarification contact recorded: the request mailed, or a relance (by
 *  mail in its thread, or a call noted). Journaled. */
export async function enregistrerClarification(
  idfacture: number,
  c: { type: 'demande' | 'relance'; canal: 'email' | 'telephone'; note?: string; to?: string[]; cc?: string[]; sujet?: string; message_id?: string; thread_id?: string | null },
  par: Auteur, sql: Sql = mpsPg(),
): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await factureOuverte(tx, idfacture)
    await tx`
      INSERT INTO transporteur_facture_clarification (idfacture, type, canal, note, destinataires, sujet, message_id, thread_id, cree_par_id, cree_par)
      VALUES (${idfacture}, ${c.type}, ${c.canal}, ${c.note ?? ''}, ${tx.json({ to: c.to ?? [], cc: c.cc ?? [] })}, ${c.sujet ?? ''},
              ${c.message_id ?? ''}, ${c.thread_id ?? null}, ${par.id}, ${par.nom})`
    const titre = c.type === 'demande' ? 'Clarification demandée par mail'
      : c.canal === 'email' ? 'Relance par mail' : 'Relance par téléphone'
    await journaliser(tx, idfacture, titre, [...(c.to?.length ? [c.to.join(', ')] : []), ...(c.note ? [c.note] : [])], par)
  })
}

/** Tricobot's reading scored once the invoice is conforme: what was corrected
 *  since. Never blocks the decision. */
/** Scores the run of his reading; returns how many fields of it a person corrected. */
async function noterLecture(id: number, par: Auteur, sql: Sql, verification?: { corrections: string[]; commentaire: string }): Promise<number> {
  try {
    // The due date as stored: the invoice's `echeance` is completed (+30 days) when none is printed.
    const [r] = await sql<{ agent_run: string; echeance: string | null }[]>`
      SELECT agent_run, echeance::text AS echeance FROM transporteur_facture WHERE id = ${id}`
    if (!r?.agent_run) return 0
    const f = await lireFacture(id, sql)
    if (!f) return 0
    return await noterVerification(r.agent_run, {
      numero: f.numero, date_facture: f.date_facture, echeance: r.echeance,
      total_transport: f.total_transport, gasoil_taux: f.gasoil_taux, gasoil_base: f.gasoil_base, gasoil_montant: f.gasoil_montant,
      contributions: f.contributions, total_ht: f.total_ht, tva: f.tva, total_ttc: f.total_ttc,
      lignes: f.lignes.map((l) => ({
        recepisse: l.recepisse, jour: l.jour, destinataire: l.destinataire, departement: l.departement, localite: l.localite,
        poids_reel: l.poids_reel, poids_taxe: l.poids_taxe, montant_ht: l.montant_ht,
      })),
    }, par, verification)
  } catch (err) {
    console.error('Scoring Tricobot on carrier invoice', id, err)
    return 0
  }
}

export async function supprimerFacture(id: number, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`UPDATE transporteur_facture SET supprime_le = now(), supprime_par = ${par.nom} WHERE id = ${id} AND supprime_le IS NULL RETURNING id`
  if (fait.length === 0) throw new RefusFacture('introuvable', 'Cette facture n’existe plus.')
}
