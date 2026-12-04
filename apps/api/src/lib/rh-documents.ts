// RH › Employés › Documents: the files kept on an employee's fiche (contract,
// avenant, diploma, medical certificate…). Pure rules; storage in rh-store.ts
// (`employe_document`, migration 6), routes in routes/rh.ts.
//
// Ordinary documents, unlike the Suivi (lib/rh-suivi.ts): a label can be
// changed and a document deleted. What must stand as evidence goes to the
// Suivi, which is append-only. Bytes live in PostgreSQL (bytea), never on disk,
// and are served `Cache-Control: private` behind the RH grant only.

/** One file, the Suivi's own limit for an attachment. */
export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024
/** Documents on one fiche. */
export const MAX_DOCUMENTS = 50
export const MAX_LIBELLE = 200

/** The label shown on the card: what was typed, else the file name without its
 *  extension, else « Document ». */
export function libelleDocument(libelle: string | null | undefined, nomFichier: string): string {
  const saisi = (libelle ?? '').trim()
  if (saisi) return saisi.slice(0, MAX_LIBELLE)
  const sansExtension = nomFichier.trim().replace(/\.[A-Za-z0-9]{1,8}$/, '').trim()
  return (sansExtension || nomFichier.trim() || 'Document').slice(0, MAX_LIBELLE)
}

/** Where a document is filed on the fiche (Vincent, 2026-12-04: « dans contrat
 *  je veux pouvoir charger des contrats et l'onglet documents sert à charger
 *  tous autres documents »): `contrat` = the employment contract and its
 *  avenants, loaded and listed in the « Contrat » tab; `autre` = everything
 *  else, in « Documents ». One list, one limit (MAX_DOCUMENTS) for both. The
 *  avis of an arrêt is always `autre`. */
export const CATEGORIES_DOCUMENT = ['autre', 'contrat'] as const
export type CategorieDocument = (typeof CATEGORIES_DOCUMENT)[number]

/** The category a request names; anything else (a console bundle from before
 *  the categories sends none) is an ordinary document. */
export function categorieDocument(v: unknown): CategorieDocument {
  return v === 'contrat' ? 'contrat' : 'autre'
}

export type RefusDocument = 'fichier_manquant' | 'trop_de_documents'

/** Why a new document is refused, or null. `dejaLa` = documents on the fiche. */
export function refusAjoutDocument(dejaLa: number, taille: number): RefusDocument | null {
  if (taille <= 0) return 'fichier_manquant'
  if (dejaLa >= MAX_DOCUMENTS) return 'trop_de_documents'
  return null
}

export const MESSAGES_REFUS_DOCUMENT: Record<RefusDocument | 'trop_lourd', string> = {
  fichier_manquant: 'Aucun fichier reçu, ou un fichier vide.',
  trop_de_documents: `Cette fiche a déjà ${MAX_DOCUMENTS} documents, le maximum.`,
  trop_lourd: 'Le document dépasse 15 Mo.',
}

/** Only what a browser renders safely is shown inline; anything else is
 *  downloaded. Shared with the Suivi's attachments. */
export function afficheEnLigne(typeMime: string): boolean {
  return typeMime === 'application/pdf' || /^image\/(png|jpeg|gif|webp)$/.test(typeMime)
}
