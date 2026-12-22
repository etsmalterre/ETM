// Dictation in the Tricobot chatbot: the words of the trade given to the
// transcription, and what it still gets wrong. The audio is never kept.

import { transcrire } from '../mistral.js'

/** One word each, no space nor comma (see transcrire()). */
export const MOTS_METIER = [
  'MATEL', 'Bontemps', 'TAD', 'Malterre', 'Tricobot', 'Moreuil', 'TRM', 'ETM',
  'ennoblisseur', 'ennoblissement', 'teinturier', 'tricoteur', 'tricotage', 'bonneterie', 'sous-traitant',
  'tombé', 'métier', 'écru', 'fini', 'coloris', 'laize', 'titrage', 'freinte', 'grammage', 'vrillage', 'métrage',
  'jersey', 'interlock', 'molleton', 'piqué', 'maille', 'élasthanne', 'polyester', 'coton', 'bobine',
  'rouleau', 'lot', 'reprise', 'soumission', 'relance', 'délai', 'avis', 'devis', 'brouillon', 'Isabelle',
]

/** Names heard as a better-known word (seen on 2026-12-22: « Mattel »). */
export function corrigerNoms(texte: string): string {
  return texte.replace(/\bmatt?ell?\b/gi, 'MATEL')
}

export async function dicter(audio: Buffer, type: string): Promise<string> {
  const { texte } = await transcrire(audio, type, MOTS_METIER)
  return corrigerNoms(texte)
}
