// « Attente doc » of a yarn order: asking the supplier for what it owes us, and chasing it
// (Vincent 2026-12-01, order 728 Trifitrofa: « nous attendons les certificats GOTS, il devrait
// y avoir un process dans attente doc qui permet de demander les docs et relancer régulièrement »).
//
// The yarn is in; the order stays open while an organic lot has no GOTS certificate or no
// invoice is attached (lib/cycle-commande-fil.ts). What is ours to do:
//   - the CERTIFICATE is asked of the supplier from the reception of the lot (Vincent's choice),
//     then chased every RELANCE_DOCS_J working days until it comes;
//   - the INVOICE is first ours to attach (amber: it travels with the yarn, dated p50 6 days
//     before the lot) — from FACTURE_A_DEMANDER_J calendar days after the first reception it is
//     asked of the supplier too, in the same mail, on the same rhythm;
//   - one mail asks for everything missing (« Demander les documents », the header's « @ »
//     button); sending it IS the request (`mail_commande_fil` type 'demande_docs', migration
//     0098). Red = the request (or its relance) is due; neutral while the supplier is in time —
//     waiting is never coloured.

import type { CycleCommandeFil } from './cycle-commande-fil.js'
import { ouvresEntre, plusOuvres } from './delai-sst.js'

/** Working days the supplier gets after each request before we chase again. */
export const RELANCE_DOCS_J = 10
/** Calendar days after the first reception from which a missing invoice is asked of the supplier. */
export const FACTURE_A_DEMANDER_J = 15

export interface DocumentsFil {
  /** Organic lots without a GOTS certificate, asked of the supplier. */
  certificats: number
  /** No invoice attached, old enough to be asked of the supplier. */
  facture: boolean
  /** No invoice attached, still ours to attach (amber). */
  factureAJoindre: boolean
  /** Days since the first reception (calendar). */
  joursDepuisReception: number
  /** The first day something is to be asked, 'YYYY-MM-DD' (may be to come). */
  aDemanderDes: string
  /** Our latest request, 'YYYY-MM-DD'. */
  derniereDemande: string | null
  /** The day the (next) request is due, 'YYYY-MM-DD'. */
  relance: string
  /** That day has come and something is to ask: red. */
  aDemander: boolean
  /** Working days since our latest request, and the days the supplier gets. */
  joursDepuisDemande: number | null
  joursAccordes: number
}

const jour = (iso: string) => iso.slice(0, 10)
const plusJours = (iso: string, n: number) => new Date(Date.parse(`${jour(iso)}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const joursEntre = (a: string, b: string) => Math.round((Date.parse(`${jour(b)}T00:00:00Z`) - Date.parse(`${jour(a)}T00:00:00Z`)) / 86_400_000)

/** What an order in « Attente doc » asks of its supplier, null when nothing is awaited from it.
 *  `demandes`: our requests, sorted 'YYYY-MM-DD'. Pure. */
export function documentsCommandeFil(c: CycleCommandeFil, demandes: readonly string[], aujourdhui: string): DocumentsFil | null {
  if (c.etape !== 'attente') return null
  const certificat = c.attentes.includes('certificat')
  const sansFacture = c.attentes.includes('facture')
  if (!certificat && !sansFacture) return null
  const recu = c.premiere_reception ? jour(c.premiere_reception) : aujourdhui
  const depuis = Math.max(0, joursEntre(recu, aujourdhui))
  const factureDes = plusJours(recu, FACTURE_A_DEMANDER_J)
  const facture = sansFacture && factureDes <= aujourdhui

  const lotsSans = c.lots_bio.filter((l) => !l.certifie)
  const certificatDes = lotsSans.map((l) => (l.date_entree ? jour(l.date_entree) : recu)).sort()[0] ?? recu
  const debut = [certificat ? certificatDes : null, sansFacture ? factureDes : null].filter((d): d is string => !!d).sort()[0]
  const derniere = demandes.at(-1) ?? null
  const apres = derniere ? plusOuvres(derniere, RELANCE_DOCS_J) : null
  const relance = apres && apres > debut ? apres : debut
  return {
    certificats: certificat ? lotsSans.length : 0,
    facture,
    factureAJoindre: sansFacture && !facture,
    joursDepuisReception: depuis,
    aDemanderDes: debut,
    derniereDemande: derniere,
    relance,
    aDemander: relance <= aujourdhui && (certificat || facture),
    joursDepuisDemande: derniere ? Math.max(0, ouvresEntre(derniere, aujourdhui)) : null,
    joursAccordes: RELANCE_DOCS_J,
  }
}

/** « Certificat GOTS », « Facture », « Certificat GOTS et facture ». */
export function quoiDocuments(d: DocumentsFil): string {
  return d.certificats > 0 && d.facture ? 'Certificat GOTS et facture' : d.certificats > 0 ? 'Certificat GOTS' : 'Facture'
}

const jjmmaaaa = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

/** The request mail as it opens: short, the person reads it before it leaves. `lots`: the lots
 *  without a certificate, by the supplier's own number when known. Pure. */
export function mailDemandeDocuments(p: {
  numero: number; commandeLe: string | null; recuLe: string | null; lots: string[]; facture: boolean; derniereDemande: string | null
}): { subject: string; body: string } {
  const manque: string[] = []
  if (p.lots.length > 0) manque.push(`- le certificat de transaction GOTS ${p.lots.length > 1 ? 'des lots' : 'du lot'} ${p.lots.join(', ')}`)
  if (p.facture) manque.push('- votre facture')
  return {
    subject: `${p.derniereDemande ? 'Relance — ' : ''}Documents de notre commande N°${p.numero} — ETS Malterre`,
    body: 'Bonjour,\n\n'
      + `Nous avons bien reçu le fil de notre commande N°${p.numero}${p.commandeLe ? ` du ${jjmmaaaa(p.commandeLe)}` : ''}`
      + `${p.recuLe ? ` (réception du ${jjmmaaaa(p.recuLe)})` : ''}. `
      + `${p.derniereDemande ? `Malgré notre demande du ${jjmmaaaa(p.derniereDemande)}, nous` : 'Nous'} n’avons pas encore :\n`
      + `${manque.join('\n')}\n\n`
      + 'Pouvez-vous nous les transmettre ?\n\nMerci d’avance.\n\nCordialement,',
  }
}
