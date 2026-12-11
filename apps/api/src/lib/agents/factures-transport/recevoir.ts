// Agent « Transport »: a carrier's invoice received on contact@ (Vincent
// 2026-12-11). The Triage sorts the mail « Facture transport » and hands it
// here (triage/transmission.ts); it stays the only reader of contact@, this
// agent never polls a mailbox. Laetitia's own mailbox is never read: carriers
// are asked to write to contact@, and « Ajouter une facture » in Expe ›
// Transporteurs › Factures stays as it is.
//
// The carrier is the company the annuaire recognised in the sender (type
// `transporteur`: `transporteur.mail` or one of Expe's contacts of the
// carrier). Anyone else is refused before anything is read (`refusTransporteur`,
// the Triage's hand-off says why).
//
// Each PDF goes through the SAME sequence as « Ajouter une facture »
// (lib/expe-factures.ts `deposer`: read, store, tie the run, propose the
// verification), with the mail as the run's origin. What changes for a mail:
//   - a PDF where the reading found neither a number nor a line (a relance,
//     a relevé, CGV, or a reading that failed) creates nothing in Expe: its
//     run is « ignoré » (or « erreur ») and says so;
//   - an invoice already there (Laetitia dropped it by hand) is « déjà là »,
//     its run « ignoré », never an error;
//   - a mail with no PDF leaves one « ignoré » run, nothing to read.

import type { MessageInfo, PieceJointeInfo } from '../../gmail-reader.js'
import { lirePieceJointe } from '../../gmail-reader.js'
import { deposer, RefusFacture, type Depot } from '../../expe-factures.js'
import { ajouterRun, modifierRun, nouvelIdRun, type AgentMode, type AgentRun, type AgentVersion, type Auteur, type RunSource } from '../store.js'
import { TRIAGE_BOITE } from '../triage/constantes.js'
import type { Organisation } from '../triage/annuaire.js'
import { FACTURES_TRANSPORT_SLUG, type ResultatFactureTransport } from './agent.js'

const TRICOBOT: Auteur = { id: 0, nom: 'Tricobot' }

/** The Triage's `Destinataire.refus`: only a carrier of the annuaire. */
export function refusTransporteur(expediteur: Organisation | null): string | null {
  if (expediteur?.type === 'transporteur') return null
  return expediteur
    ? `transporteur inconnu : l’expéditeur est ${expediteur.nom}, pas un transporteur d’Expe (son adresse sur la fiche du transporteur ou l’un de ses contacts)`
    : 'transporteur inconnu : l’adresse de l’expéditeur n’est ni sur la fiche d’un transporteur ni chez l’un de ses contacts (Expe › Transporteurs)'
}

export const estPdf = (p: Pick<PieceJointeInfo, 'nom' | 'mimeType'>): boolean => /pdf/i.test(p.mimeType) || /\.pdf$/i.test(p.nom)

/** What a run says of a PDF that created no invoice (pure, tests). */
export function issueSansFacture(d: Pick<Depot, 'id' | 'deja' | 'run' | 'motif'>, nom: string): { statut: AgentRun['statut']; resume: string } | null {
  if (d.id !== null && !d.deja) return null
  if (d.deja) return { statut: 'ignore', resume: `${nom} : ${d.motif ?? 'déjà là'} Rien de nouveau dans Expe.` }
  // A reading that failed keeps its « erreur » (a pilot looks at it); a PDF read
  // but with no number nor line is no invoice.
  if (d.run?.statut === 'erreur') return { statut: 'erreur', resume: `${nom} : ${d.motif ?? 'lecture impossible'}` }
  return { statut: 'ignore', resume: `${nom} : ${d.motif ?? 'pas une facture'}` }
}

/** The Triage's `Destinataire.recevoir`. Under this agent's lock (transmission.ts). */
export async function recevoirFactureTransport(
  m: MessageInfo,
  ctx: { mode: AgentMode; version: AgentVersion; source: RunSource; lancePar: Auteur | null; expediteur: Organisation | null },
  /** Injected by the tests. */
  io: {
    lirePiece: (messageId: string, attachmentId: string) => Promise<Buffer>
    deposer: typeof deposer
  } = { lirePiece: (id, att) => lirePieceJointe(TRIAGE_BOITE, id, att), deposer },
): Promise<AgentRun[]> {
  const refus = refusTransporteur(ctx.expediteur)
  if (refus) throw new Error(refus) // transmission.ts checks it first: never reached
  const transporteur = ctx.expediteur!
  const message = { id: m.id, threadId: m.threadId, de: m.de, sujet: m.sujet, date: m.date }
  const par = ctx.lancePar ?? TRICOBOT
  const pdfs = m.piecesJointes.filter(estPdf)
  if (pdfs.length === 0) {
    const resultat: ResultatFactureTransport = { transporteur: transporteur.nom, idfacture: null, ocr: null, lue: null }
    const run: AgentRun = {
      id: nouvelIdRun(), slug: FACTURES_TRANSPORT_SLUG, createdAt: new Date().toISOString(), source: ctx.source, mode: ctx.mode,
      lancePar: par, message, fichiers: [], version: ctx.version.version, model: ctx.version.model, statut: 'ignore',
      resultat: resultat as unknown as Record<string, unknown>, resume: `Aucun PDF joint à « ${m.sujet} » : rien à lire`, coutUsd: 0, dureeMs: 0,
    }
    await ajouterRun(run)
    return [run]
  }
  // Every attachment first: a Gmail failure stops before anything is written (retried).
  const fichiers = await Promise.all(pdfs.map(async (p) => ({ nom: p.nom, type: p.mimeType || 'application/pdf', contenu: await io.lirePiece(m.id, p.attachmentId) })))
  const runs: AgentRun[] = []
  for (const f of fichiers) {
    let d: Depot
    try {
      d = await io.deposer(transporteur.id, f, par, undefined, { source: ctx.source, message })
    } catch (err) {
      // A « .pdf » that is no PDF: nothing read, said in a run of its own.
      if (!(err instanceof RefusFacture) || err.code !== 'pas_un_pdf') throw err
      const run: AgentRun = {
        id: nouvelIdRun(), slug: FACTURES_TRANSPORT_SLUG, createdAt: new Date().toISOString(), source: ctx.source, mode: ctx.mode,
        lancePar: par, message, fichiers: [], version: ctx.version.version, model: ctx.version.model, statut: 'ignore',
        resultat: { transporteur: transporteur.nom, idfacture: null, ocr: null, lue: null }, resume: `${f.nom} : ${err.message}`, coutUsd: 0, dureeMs: 0,
      }
      await ajouterRun(run)
      runs.push(run)
      continue
    }
    if (!d.run) continue // the agent was switched off meanwhile: transmission.ts said it
    const issue = issueSansFacture(d, f.nom)
    if (issue) {
      await modifierRun(FACTURES_TRANSPORT_SLUG, d.run.id, (r) => {
        r.statut = issue.statut
        r.resume = issue.resume
        if (d.deja) r.resultat = { ...r.resultat, deja: d.id }
      })
      runs.push({ ...d.run, statut: issue.statut, resume: issue.resume })
    } else {
      runs.push(d.run)
    }
  }
  return runs
}
