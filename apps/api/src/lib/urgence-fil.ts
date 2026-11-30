// An urgency asked of a YARN SUPPLIER on one of its order lines (Vincent 2026-11-30,
// client order 3959 waiting for yarn order 733: « je compte gagner le délai en
// demandant au fournisseur de livrer son fil en 7 jours »).
//
// The twin of lib/urgence-sst.ts (a knitter, a dyer) for `ref_fil_commande`: same
// facts, same reading (`urgenceLigne`, shared), its own table `urgence_fil`
// (migration 0091, append-only: the API role may SELECT / INSERT).
//
//   - asked on a line still to receive, with the date wished — before the delivery
//     date the supplier gave, when it gave one;
//   - the supplier's answer is its delivery date: the urgency awaits while the
//     line's date is what it was when we asked, and no 'refus' / 'levee' closed it.
//     An earlier date is free on a yarn line (lib/report-delai-fil.ts), so the
//     answer needs no exception there;
//   - the answer is due REPONSE_URGENCE_J working days after the ask, never typed.
//     Until that day whoever reads the urgency stays neutral (the client line
//     waiting for the yarn, lib/urgence-commande-client.ts; the yarn order's card,
//     lib/cycle-commande-fil.ts); from the working day after it is ours to chase;
//   - while it awaits, the « Fil » step of a client line's earliest date ends on
//     the date wished, as an estimate (lib/delai-au-plus-tot.ts);
//   - answered, the line stays « urgente » (the siren) until it is received.
//
// Dates are 'YYYY-MM-DD' here, like lib/urgence-sst.ts.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import { plusOuvres } from './delai-sst.js'
import type { UrgenceEtape } from './delai-au-plus-tot.js'
import {
  REPONSE_URGENCE_J, UrgenceRefusee, enAttenteDeReponse, isoDe, refusDateSouhaitee, urgenceLigne,
  type AuteurUrgence, type FaitUrgence, type GesteMail, type TypeFaitUrgence, type UrgenceLigne,
} from './urgence-sst.js'

/** Today in Europe/Paris, 'YYYY-MM-DD'. */
export function aujourdhuiIso(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date())
}

// ── Reads ────────────────────────────────────────────────

/** The urgency facts of each yarn order line, oldest first. */
export async function lireFaitsUrgenceFil(ligneIds: readonly number[], sql: Sql = mpsPg()): Promise<Map<number, FaitUrgence[]>> {
  const out = new Map<number, FaitUrgence[]>()
  const ids = [...new Set(ligneIds.filter((x) => x > 0))]
  if (ids.length === 0) return out
  const rows = await sql<{ ligne: number; type: string; le: string; jour: string; reponse: string | null; souhaitee: string | null; avant: string | null; note: string | null; par: string | null }[]>`
    SELECT idref_fil_commande AS ligne, type,
           to_char(le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD"T"HH24:MI') AS le,
           to_char(le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS jour,
           to_char(reponse_attendue, 'YYYY-MM-DD') AS reponse, to_char(date_souhaitee, 'YYYY-MM-DD') AS souhaitee,
           to_char(delai_avant, 'YYYY-MM-DD') AS avant, note, par
      FROM urgence_fil WHERE idref_fil_commande = ANY(${ids}) ORDER BY le, id`
  for (const r of rows) {
    const lid = Number(r.ligne)
    out.set(lid, [...(out.get(lid) ?? []), {
      type: r.type as TypeFaitUrgence, le: r.le, jour: r.jour, reponseAttendue: r.reponse, dateSouhaitee: r.souhaitee,
      delaiAvant: r.avant, note: r.note, par: r.par,
    }])
  }
  return out
}

/** The urgency of each yarn order line that has one. `delai`: the line's delivery date today
 *  ('YYYY-MM-DD', 'YYYYMMDD', or empty). */
export async function urgencesLignesFil(
  lignes: readonly { id: number; delai: string | null | undefined }[], aujourdhui: string = aujourdhuiIso(), sql: Sql = mpsPg(),
): Promise<Map<number, UrgenceLigne>> {
  const out = new Map<number, UrgenceLigne>()
  const ok = lignes.filter((l) => l.id > 0)
  if (ok.length === 0) return out
  const faits = await lireFaitsUrgenceFil(ok.map((l) => l.id), sql)
  for (const l of ok) {
    const f = faits.get(l.id)
    if (!f) continue
    const u = urgenceLigne(f, isoDe(l.delai), aujourdhui)
    if (u) out.set(l.id, u)
  }
  return out
}

/** The same, as the « Fil » step of a client line reads it (lib/delai-au-plus-tot.ts, dates YYYYMMDD):
 *  only an urgency still awaiting its answer — once answered, the supplier's date speaks. */
export async function urgencesEtapeFil(
  lignes: readonly { id: number; delai: string | null | undefined }[], sql: Sql = mpsPg(),
): Promise<Map<number, UrgenceEtape>> {
  const out = new Map<number, UrgenceEtape>()
  const compact = (iso: string) => iso.replace(/-/g, '')
  for (const [id, u] of await urgencesLignesFil(lignes, aujourdhuiIso(), sql)) {
    if (!enAttenteDeReponse(u)) continue
    out.set(id, {
      demandeeLe: compact(u.demandeeLe), reponseAttendue: compact(u.reponseAttendue), aRelancer: u.etat === 'a_relancer',
      dateSouhaitee: u.dateSouhaitee ? compact(u.dateSouhaitee) : null,
    })
  }
  return out
}

// ── Gestures ─────────────────────────────────────────────

interface LigneFil { cmd: number; delai: string | null; recue: boolean }

async function ligneDe(sql: Sql, idligne: number): Promise<LigneFil | null> {
  const [l] = await sql<{ cmd: number; delai: string | null; etat: number | null; etat_cmd: number | null }[]>`
    SELECT l.idcommande_fil AS cmd, to_char(l.date_livraison, 'YYYY-MM-DD') AS delai, l.etat, c.etat AS etat_cmd
      FROM ref_fil_commande l
      LEFT JOIN commande_fil c ON c.idcommande_fil = l.idcommande_fil
     WHERE l.idref_fil_commande = ${idligne}`
  if (!l) return null
  return { cmd: Number(l.cmd), delai: isoDe(l.delai), recue: Number(l.etat) === 1 || Number(l.etat_cmd) === 1 }
}

async function ligneOuverte(sql: Sql, idcommande: number, idligne: number): Promise<LigneFil> {
  const l = await ligneDe(sql, idligne)
  if (!l || l.cmd !== idcommande) throw new UrgenceRefusee('ligne_inconnue', 'Ligne introuvable sur cette commande.', 404)
  return l
}

async function urgenceDe(sql: Sql, idligne: number, delai: string | null, aujourdhui: string): Promise<UrgenceLigne | null> {
  return urgenceLigne((await lireFaitsUrgenceFil([idligne], sql)).get(idligne) ?? [], delai, aujourdhui)
}

/** True while an urgency awaits the supplier's answer on the line. */
export async function urgenceFilEnAttente(idligne: number, delaiActuel: unknown, sql: Sql = mpsPg()): Promise<boolean> {
  const faits = (await lireFaitsUrgenceFil([idligne], sql)).get(idligne)
  if (!faits) return false
  return enAttenteDeReponse(urgenceLigne(faits, isoDe(delaiActuel), '0000-00-00'))
}

/** « Passer en urgence » / the relance: the supplier is asked to deliver on `dateSouhaitee`. The
 *  first ask opens the urgency, the next ones while it awaits are relances (the date may be left
 *  out: it keeps the one asked); asked again once answered, it opens a new one on the date now in
 *  place. */
export async function demanderUrgenceFil(d: {
  idcommande: number; idligne: number; dateSouhaitee?: string | null; note?: string
  par: AuteurUrgence; aujourdhui: string
}, sql: Sql = mpsPg()): Promise<void> {
  const l = await ligneOuverte(sql, d.idcommande, d.idligne)
  if (l.recue) throw new UrgenceRefusee('ligne_terminee', 'Cette ligne est déjà reçue.')
  const actuelle = await urgenceDe(sql, d.idligne, l.delai, d.aujourdhui)
  const enCours = enAttenteDeReponse(actuelle)
  const garde = enCours && (!d.dateSouhaitee || d.dateSouhaitee === actuelle.dateSouhaitee) ? actuelle.dateSouhaitee : null
  const dateSouhaitee = garde ?? d.dateSouhaitee ?? null
  if (!garde) {
    const refus = refusDateSouhaitee(dateSouhaitee, l.delai, d.aujourdhui)
    if (refus) throw new UrgenceRefusee('date_souhaitee_invalide', refus, 400)
  }
  const reponseAttendue = plusOuvres(d.aujourdhui, REPONSE_URGENCE_J)
  await sql`
    INSERT INTO urgence_fil (idcommande_fil, idref_fil_commande, type, reponse_attendue, date_souhaitee, delai_avant, note, par_id, par)
    VALUES (${l.cmd}, ${d.idligne}, ${enCours ? 'relance' : 'demande'}, ${reponseAttendue}::date, ${dateSouhaitee}::date,
            ${l.delai}::date, ${(d.note ?? '').trim() || null}, ${d.par.id}, ${d.par.nom})`
}

/** 'refus' = the supplier cannot, its date stands; 'levee' = given up on our side. */
export async function cloreUrgenceFil(type: 'refus' | 'levee', d: { idcommande: number; idligne: number; note?: string; par: AuteurUrgence; aujourdhui: string }, sql: Sql = mpsPg()): Promise<void> {
  const l = await ligneOuverte(sql, d.idcommande, d.idligne)
  const u = await urgenceDe(sql, d.idligne, l.delai, d.aujourdhui)
  // A refusal answers an ask still awaited; a levée also takes the « urgente » mark off an answered one.
  if (!u || (type === 'refus' && !enAttenteDeReponse(u))) {
    throw new UrgenceRefusee('pas_d_urgence', type === 'refus' ? 'Aucune urgence n’attend de réponse sur cette ligne.' : 'Aucune urgence sur cette ligne.')
  }
  await sql`
    INSERT INTO urgence_fil (idcommande_fil, idref_fil_commande, type, delai_avant, note, par_id, par)
    VALUES (${l.cmd}, ${d.idligne}, ${type}, ${l.delai}::date, ${(d.note ?? '').trim() || null}, ${d.par.id}, ${d.par.nom})`
}

/** Called by the writer of a line's delivery date, AFTER the write: when an urgency was awaiting and
 *  the supplier moved the date it had given, the answer is a fact of its own. A FIRST date needs
 *  nothing here: the urgency reads as answered by itself. Never throws: the date is written. */
export async function noterReponseUrgenceFil(idligne: number, avant: unknown, apres: unknown, par: AuteurUrgence | null, sql: Sql = mpsPg()): Promise<void> {
  try {
    const a = isoDe(avant)
    const b = isoDe(apres)
    if (!a || !b || a === b) return
    if (!(await urgenceFilEnAttente(idligne, a, sql))) return
    const l = await ligneDe(sql, idligne)
    if (!l) return
    await sql`
      INSERT INTO urgence_fil (idcommande_fil, idref_fil_commande, type, delai_avant, delai_donne, par_id, par)
      VALUES (${l.cmd}, ${idligne}, 'reponse', ${a}::date, ${b}::date, ${par?.id ?? 0}, ${par?.nom ?? null})`
  } catch (err) {
    console.error('[urgence-fil] réponse non notée pour la ligne', idligne, err)
  }
}

// ── The mail to the supplier ─────────────────────────────

const jjmmaaaa = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

/** The pre-filled mail of a gesture, short like the bon de commande's. `article` the yarn,
 *  « REF - coloris ». Pure. */
export function texteMailUrgenceFil(p: {
  geste: GesteMail; numero: number; article: string | null; dateSouhaitee: string | null; delai: string | null; demandeeLe: string | null
}): { subject: string; body: string } {
  const cmd = `commande N°${p.numero}${p.article ? ` (${p.article})` : ''}`
  const souhaite = p.dateSouhaitee ? jjmmaaaa(p.dateSouhaitee) : null
  if (p.geste === 'levee') {
    return {
      subject: `Commande N°${p.numero} : demande d’urgence annulée — ETS Malterre`,
      body: 'Bonjour,\n\n'
        + `Nous annulons notre demande d’urgence sur notre ${cmd}.\n\n`
        + (p.delai ? `Votre livraison du ${jjmmaaaa(p.delai)} reste inchangée.` : 'Merci de nous indiquer votre date de livraison habituelle.')
        + '\n\nMerci pour votre compréhension.\n\nCordialement,',
    }
  }
  const sujet = `URGENT — Commande N°${p.numero}${souhaite ? ` : livraison souhaitée le ${souhaite}` : ''} — ETS Malterre`
  if (p.geste === 'relance') {
    return {
      subject: `Relance — ${sujet}`,
      body: 'Bonjour,\n\n'
        + `Nous revenons vers vous au sujet de notre demande d’urgence${p.demandeeLe ? ` du ${jjmmaaaa(p.demandeeLe)}` : ''} sur notre ${cmd}`
        + (souhaite ? ` : nous souhaitons être livrés le ${souhaite}.` : '.')
        + '\n\nPouvez-vous nous répondre aujourd’hui : cette date est-elle possible, et sinon laquelle ?\n\nMerci d’avance.\n\nCordialement,',
    }
  }
  return {
    subject: sujet,
    body: 'Bonjour,\n\n'
      + `Nous avons besoin de recevoir en urgence notre ${cmd}.\n\n`
      + (souhaite ? `Livraison souhaitée : ${souhaite}.\n` : '')
      + (p.delai ? `Livraison que vous nous avez annoncée : ${jjmmaaaa(p.delai)}.\n` : '')
      + '\nPouvez-vous nous confirmer cette date, ou nous indiquer au plus vite ce qui est possible ?\n\nMerci d’avance.\n\nCordialement,',
  }
}

/** What the mail of a gesture is written from: the line's date and the latest ask (read from the
 *  facts, so it works once the urgency is given up too). Null when the line is unknown. */
export async function contexteMailUrgenceFil(idcommande: number, idligne: number, sql: Sql = mpsPg()): Promise<{ delai: string | null; dateSouhaitee: string | null; demandeeLe: string | null } | null> {
  const l = await ligneDe(sql, idligne)
  if (!l || l.cmd !== idcommande) return null
  const faits = (await lireFaitsUrgenceFil([idligne], sql)).get(idligne) ?? []
  const demandes = faits.filter((f) => f.type === 'demande' || f.type === 'relance')
  return {
    delai: l.delai,
    dateSouhaitee: [...demandes].reverse().find((f) => f.dateSouhaitee)?.dateSouhaitee ?? null,
    demandeeLe: [...faits].reverse().find((f) => f.type === 'demande')?.jour ?? null,
  }
}

/** The mail was sent: a fact, to whom. */
export async function noterMailUrgenceFil(d: { idcommande: number; idligne: number; geste: GesteMail; destinataires: readonly string[]; par: AuteurUrgence }, sql: Sql = mpsPg()): Promise<void> {
  await sql`
    INSERT INTO urgence_fil (idcommande_fil, idref_fil_commande, type, geste, destinataires, par_id, par)
    VALUES (${d.idcommande}, ${d.idligne}, 'mail', ${d.geste}, ${d.destinataires.join(', ').slice(0, 2000)}, ${d.par.id}, ${d.par.nom})`
}
