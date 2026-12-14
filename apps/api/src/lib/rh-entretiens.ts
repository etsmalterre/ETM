// RH › Entretiens: the individual interview campaigns. Pure rules; storage in
// rh-entretiens-store.ts (rh-store migration 8), routes in
// routes/rh-entretiens.ts, documents in pdf/EntretienPdf.tsx.
//
// Twice a year every employee of a company has an individual interview. A
// campaign (« entretien ») holds what is said to everybody, the general
// points, and for each participant what is said to that person, the personal
// points. Each part prints as one document per employee, with a signature box.
//
// - The signed scan goes to the employee's SUIVI (lib/rh-suivi.ts), never to
//   the Documents tab: dropping it adds an « Entretien » event whose content is
//   the text of the points as printed and whose attachment is the scan, through
//   the Suivi's own writer (hash chain, append-only). A wrong scan is replaced
//   the Suivi's way: a rectificatif carrying the new file.
// - The text freezes with the signature: the general points once one
//   participant's general part is signed, a participant's personal points once
//   that personal part is signed. The campaign's title, type and period, which
//   print on every document, freeze with the first signature too.
// - A status names where a part stands, never an action that is due: there is
//   no deadline here, so nothing is ever red nor amber.

export const TYPES_ENTRETIEN = [
  { cle: 'obligatoire', label: 'Obligatoire' },
  { cle: 'complementaire', label: 'Complémentaire' },
] as const

export type TypeEntretien = (typeof TYPES_ENTRETIEN)[number]['cle']

export const PARTIES = [
  { cle: 'generale', label: 'Partie générale' },
  { cle: 'personnelle', label: 'Partie personnelle' },
] as const

export type PartieEntretien = (typeof PARTIES)[number]['cle']

export function libellePartie(cle: PartieEntretien): string {
  return PARTIES.find((p) => p.cle === cle)!.label
}

export const MAX_TITRE_ENTRETIEN = 120
export const MAX_PERIODE = 60
export const MAX_POINTS = 30
export const MAX_TITRE_POINT = 200
export const MAX_TEXTE_POINT = 5000
/** The text of a part becomes the content of a Suivi event: the Suivi's own limit. */
export const MAX_TEXTE_PARTIE = 20000
/** The signed scan is an attachment of the Suivi: its own limit. */
export const MAX_SCAN_BYTES = 15 * 1024 * 1024

/** A point to go through: a title and a text, plain text both. */
export interface PointEntretien {
  titre: string
  texte: string
}

/** Trimmed points, the wholly empty ones dropped: what is stored and printed. */
export function nettoyerPoints(points: PointEntretien[]): PointEntretien[] {
  return points
    .map((p) => ({ titre: p.titre.trim(), texte: p.texte.replace(/\r\n/g, '\n').trim() }))
    .filter((p) => p.titre !== '' || p.texte !== '')
}

/** The text of a part as printed, numbered: also the content of its Suivi event. */
export function texteDesPoints(points: PointEntretien[]): string {
  return points
    .map((p, i) => [`${i + 1}. ${p.titre}`.trimEnd(), p.texte].filter((l) => l !== '').join('\n'))
    .join('\n\n')
}

export type RefusPoints = 'trop_de_points' | 'point_trop_long' | 'partie_trop_longue'

/** Why a part's points are refused, or null. Expects cleaned points. */
export function refusPoints(points: PointEntretien[]): RefusPoints | null {
  if (points.length > MAX_POINTS) return 'trop_de_points'
  if (points.some((p) => p.titre.length > MAX_TITRE_POINT || p.texte.length > MAX_TEXTE_POINT)) return 'point_trop_long'
  return texteDesPoints(points).length > MAX_TEXTE_PARTIE ? 'partie_trop_longue' : null
}

/** Where a part stands for one participant. A state, never an action due. */
export type StatutPartie = 'a_preparer' | 'a_signer' | 'signe'

export function statutPartie(nbPoints: number, signe: boolean): StatutPartie {
  if (signe) return 'signe'
  return nbPoints > 0 ? 'a_signer' : 'a_preparer'
}

/** A participant is done once the general part is signed and no personal part
 *  waits for a signature (a personal part without a point is not printed). */
export function participantSigne(generale: StatutPartie, personnelle: StatutPartie): boolean {
  return generale === 'signe' && personnelle !== 'a_signer'
}

/** The campaign as named on its documents and in the Suivi. */
export function intituleEntretien(titre: string, periode: string): string {
  return periode.trim() ? `${titre.trim()}, ${periode.trim()}` : titre.trim()
}

/** The title of the Suivi event of a signed part (200 characters, the Suivi's limit). */
export function titreEvenement(titre: string, periode: string, partie: PartieEntretien): string {
  return `${intituleEntretien(titre, periode)} : ${libellePartie(partie).toLowerCase()}`.slice(0, 200)
}

/** The rectificatif that replaces a wrong scan. */
export function evenementDeRemplacement(titre: string, periode: string, partie: PartieEntretien, idRemplace: number) {
  return {
    titre: `Rectificatif : ${titreEvenement(titre, periode, partie)}`.slice(0, 200),
    contenu: `Remplace le document signé joint à l’événement N° ${idRemplace}.`,
  }
}

// ── The interviews' events in the Suivi ───────────────────
// A signed part is an event of the Suivi, so two tabs of the fiche show it:
// Suivi lists it (one card, its title), Entretiens holds what it says. Someone
// with Suivi and without Entretiens reads the card, never the text nor the
// scan (routes/rh.ts); someone with Entretiens and without Suivi opens the
// scan through a route of the Entretiens tab (routes/rh-entretiens.ts).

/** The events of one employee that belong to signed interviews: each event a
 *  part points at (`pointes`), the events it replaced, and every rectificatif
 *  of one of them, typed in the Suivi included. `evenements` = that employee's. */
export function evenementsDEntretien(
  evenements: Array<{ id: number; rectifie: number | null }>,
  pointes: number[],
): Set<number> {
  const parId = new Map(evenements.map((e) => [e.id, e]))
  const racine = (id: number): number => {
    const vus = new Set<number>()
    let courant = id
    while (!vus.has(courant)) {
      vus.add(courant)
      const r = parId.get(courant)?.rectifie
      if (r == null || !parId.has(r)) break
      courant = r
    }
    return courant
  }
  const racines = new Set(pointes.filter((id) => parId.has(id)).map(racine))
  return new Set(evenements.filter((e) => racines.has(racine(e.id))).map((e) => e.id))
}

/** What the Suivi's export prints in place of an interview's text for a reader
 *  without the Entretiens tab. */
export const CONTENU_RESERVE = 'Contenu réservé : il se lit dans l’onglet Entretiens de la fiche.'

/** An interview's event as shown to a reader without the Entretiens tab: its
 *  card (title, date, type, seal), nothing of what was said nor signed. */
export function reserverEvenement<E extends { presents: string; contenu: string; pieces: unknown[] }>(e: E): E & { reserve: true } {
  return { ...e, presents: '', contenu: '', pieces: [], reserve: true }
}

const SCANS_ACCEPTES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])

export type RefusSignature = 'partie_vide' | 'date_invalide' | 'date_future' | 'fichier_manquant' | 'fichier_refuse'

/** Why a signed scan is refused, or null. `statut` = the part's own status. */
export function refusSignature(s: {
  statut: StatutPartie
  /** YYYY-MM-DD, the day of the interview. */
  dateEntretien: string
  /** YYYY-MM-DD, Paris. */
  aujourdhui: string
  fichier: { typeMime: string; taille: number } | null
}): RefusSignature | null {
  if (s.statut === 'a_preparer') return 'partie_vide'
  const d = new Date(`${s.dateEntretien}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.dateEntretien) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s.dateEntretien) {
    return 'date_invalide'
  }
  if (s.dateEntretien > s.aujourdhui) return 'date_future'
  if (!s.fichier || s.fichier.taille === 0) return 'fichier_manquant'
  return SCANS_ACCEPTES.has(s.fichier.typeMime) ? null : 'fichier_refuse'
}

// ── Annexes ───────────────────────────────────────────
// Files joined to a part: the general one (the same for everybody, e.g. a
// comparison of the prime under two barèmes) or one participant's personal
// one. The paper that is signed must carry them, so they are appended to the
// part's printed PDF: only what can be appended is taken (a PDF, a PNG or a
// JPEG image, each made a page), and they freeze with the part's text.

/** Annexes on one part. */
export const MAX_ANNEXES = 10
/** One file: the documents' own limit (lib/rh-documents.ts). */
export const MAX_ANNEXE_BYTES = 15 * 1024 * 1024
export const MAX_LIBELLE_ANNEXE = 200

const ANNEXES_ACCEPTEES = new Set(['application/pdf', 'image/jpeg', 'image/png'])

export function annexeAcceptee(typeMime: string): boolean {
  return ANNEXES_ACCEPTEES.has(typeMime)
}

/** Is the part an annex belongs to frozen? The general part (`personnelle`
 *  false) once ONE participant's general part is signed, the same rule as its
 *  points; a personal part once that part is signed. */
export function annexesFigees(s: { personnelle: boolean; generaleSignee: boolean; personnelleSignee: boolean }): boolean {
  return s.personnelle ? s.personnelleSignee : s.generaleSignee
}

export type RefusAnnexe = 'partie_signee' | 'trop_d_annexes' | 'fichier_manquant' | 'annexe_refusee'

/** Why a new annex is refused, or null. `dejaLa` = annexes already on that part. */
export function refusAnnexe(s: { figee: boolean; dejaLa: number; typeMime: string; taille: number }): RefusAnnexe | null {
  if (s.figee) return 'partie_signee'
  if (s.taille <= 0) return 'fichier_manquant'
  if (!annexeAcceptee(s.typeMime)) return 'annexe_refusee'
  return s.dejaLa >= MAX_ANNEXES ? 'trop_d_annexes' : null
}

/** The label of an annex: what was typed, else the file name without its extension. */
export function libelleAnnexe(libelle: string | null | undefined, nomFichier: string): string {
  const saisi = (libelle ?? '').trim()
  if (saisi) return saisi.slice(0, MAX_LIBELLE_ANNEXE)
  const sansExtension = nomFichier.trim().replace(/\.[A-Za-z0-9]{1,8}$/, '').trim()
  return (sansExtension || nomFichier.trim() || 'Annexe').slice(0, MAX_LIBELLE_ANNEXE)
}

/** The text sealed in the Suivi when a part is signed: its points as printed,
 *  then its annexes by label, file name and SHA-256, so that the evidence names
 *  exactly the files that were joined to the signed paper. */
export function texteSigne(
  points: PointEntretien[],
  annexes: Array<{ libelle: string; nomFichier: string; sha256: string }>,
): string {
  const texte = texteDesPoints(points)
  if (annexes.length === 0) return texte
  const liste = annexes.map((a, i) => `${i + 1}. ${a.libelle} (${a.nomFichier}, SHA-256 ${a.sha256})`).join('\n')
  return `${texte}\n\nAnnexes :\n${liste}`
}

export type RefusEntretien =
  | RefusPoints
  | RefusSignature
  | RefusAnnexe
  | 'annexe_illisible'
  | 'introuvable'
  | 'entretien_signe'
  | 'partie_signee'
  | 'participant_signe'
  | 'deja_participant'
  | 'autre_societe'

export const MESSAGES_REFUS_ENTRETIEN: Record<Exclude<RefusEntretien, 'introuvable'>, string> = {
  trop_de_points: `Une partie compte ${MAX_POINTS} points au maximum.`,
  point_trop_long: 'Un point est trop long.',
  partie_trop_longue: 'Le texte de cette partie est trop long.',
  partie_vide: 'Cette partie n’a aucun point : il n’y a pas de document à signer.',
  date_invalide: 'La date de l’entretien n’est pas valide.',
  date_future: 'La date de l’entretien ne peut pas être dans le futur.',
  fichier_manquant: 'Aucun fichier reçu, ou le fichier est vide.',
  fichier_refuse: 'Le document signé doit être un PDF ou une image.',
  entretien_signe: 'Un document de cet entretien est signé : il ne peut plus être modifié ni supprimé.',
  partie_signee: 'Cette partie est signée : son texte est figé.',
  participant_signe: 'Ce participant a un document signé : il ne peut plus être retiré.',
  deja_participant: 'Cette personne participe déjà à cet entretien.',
  autre_societe: 'Cette personne n’appartient pas à la société de cet entretien.',
  trop_d_annexes: `Une partie compte ${MAX_ANNEXES} annexes au maximum.`,
  annexe_refusee: 'Une annexe doit être un PDF, ou une image PNG ou JPEG : elle est imprimée avec la partie.',
  annexe_illisible: 'Ce PDF ne peut pas être joint à l’impression (protégé ou endommagé).',
}

/** A refusal that says the state changed under the request (409), not that the request is wrong (400). */
export function estConflit(code: RefusEntretien): boolean {
  return ['entretien_signe', 'partie_signee', 'participant_signe', 'deja_participant', 'trop_d_annexes'].includes(code)
}
