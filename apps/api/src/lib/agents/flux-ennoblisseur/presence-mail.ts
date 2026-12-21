// Tricobot ON the mail he handled (Vincent 2026-12-15: « à chaque fois que
// Tricobot fait une action, il faut que ce soit clair et net et qu'on voie
// Tricobot apparaître sur l'email »). What he says on a mail of contact@ whose
// BL he read, for the Gmail extension (apps/gmail-extension):
//
//   attend  a person has something to do in ETM: a réception to validate (he
//           « prepared » it: in supervisé nothing is received before the
//           validation), or an aide to settle. For someone who can receive, he
//           comes OVER the mail with ONE button, « Ouvrir la commande ». No
//           « Compris »: the validation in ETM closes the loop and archives the
//           mail (archivage-mail.ts), never a click in Gmail.
//   fait    nothing to do: received alone, or judged by a person. He stays on
//           the mail, calm (no veil, no button), also once it is archived.
//
// ⚠️ The WORDS are made here, never in the extension: an update of the
// extension waits for the Chrome Web Store's review, the API does not. Another
// agent that wants Tricobot on its mails returns the same `PresenceMail`.
//
// Pure: the runs of the mail and their points in, the sentences out.

import type { AgentRun } from '../store.js'
import type { Saisie } from './saisies.js'
import { lireReception } from './reception-bl.js'

export interface PresenceMail {
  etat: 'attend' | 'fait'
  /** `attend` only: the caller is someone who can do it (Tricobot comes over the mail). */
  pourToi: boolean
  titre: string
  /** What he did with the mail, one sentence per BL. */
  lignes: string[]
  /** `attend`: what the person is asked to do; null when nothing. */
  consigne: string | null
  /** Where the work is done in ETM (a path of the ERP), null when there is nowhere to send. */
  lien: { libelle: string; chemin: string } | null
  /** He archived the mail himself (archivage-mail.ts). */
  archive: boolean
}

interface Element {
  attend: boolean
  /** He could not prepare the réception alone: a person settles it. */
  aide?: boolean
  phrase: string
  commande: number
}

/** What a BL run stores (bl-ennoblisseur.ts `ResultatBl`), as far as this file reads it. */
interface ResultatLu {
  extraction?: { numero_bordereau?: string; pieces?: unknown[] } | null
  resolution?: { commandeId?: number | null; lot?: string } | null
  controles?: Array<{ gravite?: string; message?: string }> | null
  mailArchive?: { le: string } | null
}

const lu = (r: AgentRun) => (r.resultat ?? {}) as unknown as ResultatLu

const jour = (iso: string | null): string => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit' }).format(d)
}

/** « par Isabelle Dupont le 12/12 », « par Isabelle Dupont », « le 12/12 » or ''. */
export const signe = (par: string | null, le: string | null): string => [par?.trim() ? `par ${par.trim()}` : '', jour(le) ? `le ${jour(le)}` : ''].filter(Boolean).join(' ')

const rouleaux = (n: number) => `${n} rouleau${n > 1 ? 'x' : ''}`

/** A long reason is the order's bubble's business: here its first lines, cut. */
function court(texte: string): string {
  const t = texte.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ')
  return t.length > 280 ? `${t.slice(0, 279).trimEnd()}…` : t
}

export const point = (phrase: string) => (/[.!?…]$/.test(phrase) ? phrase : `${phrase}.`)

/** What he says of ONE BL of the mail, null when he has nothing to say of it
 *  (read in observation, a test, a PDF that was no BL). */
function element(run: AgentRun, s: Saisie | undefined): Element | null {
  if (run.mode !== 'actif' || run.source === 'essai_manuel') return null
  if ((run.competence ?? 'bl') !== 'bl') return null
  const r = lu(run)
  const p = lireReception(s?.proposition ?? null)
  const bordereau = (p?.bordereau || r.extraction?.numero_bordereau || '').trim()
  const bl = bordereau ? `BL ${bordereau}` : 'BL'
  const commande = s ? s.idcommande : Number(r.resolution?.commandeId) || 0
  const sur = commande > 0 ? ` sur la commande ${commande}` : ''
  const n = p?.pieces.length ?? r.extraction?.pieces?.length ?? 0
  const lot = (p?.lot || r.resolution?.lot || '').trim()
  const detail = [n > 0 ? rouleaux(n) : '', lot ? `lot ${lot}` : ''].filter(Boolean).join(', ')

  if (s) {
    const qui = signe(s.revuPar, s.revuLe)
    switch (s.statut) {
      case 'a_revoir':
        if (s.decision === 'saisie') return { attend: true, commande, phrase: point(`J’ai préparé la réception du ${bl}${sur}${detail ? ` : ${detail}` : ''}`) }
        return {
          attend: true, aide: true, commande,
          phrase: point(commande > 0
            ? `${bl}, commande ${commande} : je n’ai pas pu préparer sa réception seul. ${court(s.explication)}`.trim()
            : `${bl} : je n’ai pas su le rattacher à une commande. ${court(s.explication)}`.trim()),
        }
      case 'autonome':
        return { attend: false, commande, phrase: point(`J’ai réceptionné seul le ${bl}${sur}${detail ? ` : ${detail}` : ''}`) }
      case 'validee':
        return { attend: false, commande, phrase: point(`${bl} : ${n > 0 ? `${rouleaux(n)} réceptionné${n > 1 ? 's' : ''}` : 'réceptionné'}${sur}${qui ? `, validé ${qui}` : ''}`) }
      case 'corrigee':
        return { attend: false, commande, phrase: point(`${bl} : réceptionné${sur}${qui ? `, corrigé ${qui}` : ', puis corrigé'}`) }
      case 'supprimee':
        return { attend: false, commande, phrase: point(`${bl} : pas à réceptionner${qui ? `, décidé ${qui}` : ''}`) }
      case 'resolue':
        return { attend: false, commande, phrase: point(s.valeurFinale ? `${bl} : réceptionné${sur}${qui ? ` ${qui}` : ''}` : `${bl} : rien à réceptionner${qui ? `, décidé ${qui}` : ''}`) }
      default:
        return null
    }
  }

  // A run without its point: every run before 2026-11-11, a mail read twice.
  switch (run.statut) {
    case 'ecrit':
      return { attend: false, commande, phrase: point(`${bl} : réception préparée${sur}`) }
    case 'deja_importe':
      return { attend: false, commande, phrase: point(`${bl} : je l’avais déjà lu, rien de nouveau`) }
    case 'verifie': {
      const qui = signe(run.verification?.par?.nom ?? null, run.verification?.le ?? null)
      return { attend: false, commande, phrase: point(`${bl} : vérifié${qui ? ` ${qui}` : ''}`) }
    }
    case 'a_verifier': {
      const bloquants = (r.controles ?? []).filter((c) => c.gravite === 'bloquant' && (c.message ?? '').trim()).map((c) => String(c.message).trim())
      return { attend: true, aide: true, commande, phrase: point(`${bl} : je n’ai pas pu préparer sa réception seul. ${court(bloquants.join('\n'))}`.trim()) }
    }
    default:
      return null
  }
}

/** Tricobot on ONE mail: its BL runs and their points (by run id). Null when he
 *  has nothing to say on it. `peutReceptionner`: the caller opens Sous-traitants ›
 *  Ennoblissement, where the réception is validated. */
export function presenceBl(runs: readonly AgentRun[], saisies: readonly Saisie[], peutReceptionner: boolean): PresenceMail | null {
  const parRun = new Map(saisies.map((s) => [s.runId, s]))
  // A run a later one re-processed is told by that one.
  const repris = new Set(runs.map((r) => r.retraiteDe).filter(Boolean))
  const elements = runs
    .filter((r) => !repris.has(r.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((r) => element(r, parRun.get(r.id)))
    .filter((e): e is Element => e !== null)
  if (elements.length === 0) return null
  const archive = runs.some((r) => !!lu(r).mailArchive)
  const enAttente = elements.filter((e) => e.attend)

  if (enAttente.length === 0) {
    return {
      etat: 'fait', pourToi: false,
      titre: 'C’est bon, j’ai géré ce mail.',
      lignes: [...elements.map((e) => e.phrase), ...(archive ? ['J’ai archivé ce mail.'] : [])],
      consigne: null,
      lien: lienCommande(elements, 'Voir'),
      archive,
    }
  }

  const aide = enAttente.every((e) => e.aide)
  const lien = lienCommande(enAttente, 'Ouvrir')
  const consigne = aide
    ? (lien ? 'Dis-moi quoi faire dans ETM.' : 'Il est à réceptionner à la main dans ETM.')
    : peutReceptionner
      ? 'Merci de vérifier ma saisie dans ETM : rien n’est réceptionné tant que tu n’as pas validé.'
      : 'Rien n’est réceptionné tant que ma saisie n’a pas été validée dans ETM.'
  return {
    etat: 'attend', pourToi: peutReceptionner,
    titre: aide ? 'J’ai lu ce mail, mais j’ai besoin de toi.' : 'J’ai traité ce mail.',
    lignes: [...enAttente.map((e) => e.phrase), ...elements.filter((e) => !e.attend).map((e) => e.phrase)],
    consigne,
    lien,
    archive,
  }
}

/** The order to open: the first one named. Several BLs of one mail are almost
 *  always on one order; another one is a click away in ETM. */
function lienCommande(elements: readonly Element[], verbe: 'Ouvrir' | 'Voir'): PresenceMail['lien'] {
  const commande = elements.find((e) => e.commande > 0)?.commande
  return commande ? { libelle: `${verbe} la commande ${commande}`, chemin: `/sous-traitants/ennoblissement?commande=${commande}` } : null
}
