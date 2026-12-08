import { describe, expect, it } from 'vitest'
import {
  MAX_ANNEXES,
  MAX_POINTS,
  MAX_TEXTE_POINT,
  annexeAcceptee,
  annexesFigees,
  estConflit,
  evenementDeRemplacement,
  intituleEntretien,
  libelleAnnexe,
  nettoyerPoints,
  participantSigne,
  refusAnnexe,
  refusPoints,
  refusSignature,
  statutPartie,
  texteDesPoints,
  texteSigne,
  titreEvenement,
} from './rh-entretiens.js'

const pt = (titre: string, texte = '') => ({ titre, texte })

describe('points d’une partie', () => {
  it('trims them and drops the wholly empty ones', () => {
    expect(nettoyerPoints([pt('  Sécurité ', ' Port des EPI.\r\nRappel. '), pt('  ', '\n'), pt('', 'Texte seul')])).toEqual([
      pt('Sécurité', 'Port des EPI.\nRappel.'),
      pt('', 'Texte seul'),
    ])
  })

  it('prints them numbered, the text under its title', () => {
    expect(texteDesPoints([pt('Sécurité', 'Port des EPI.'), pt('Horaires'), pt('', 'Texte seul')])).toBe(
      '1. Sécurité\nPort des EPI.\n\n2. Horaires\n\n3.\nTexte seul',
    )
    expect(texteDesPoints([])).toBe('')
  })

  it('accepts an ordinary part', () => {
    expect(refusPoints([pt('Sécurité', 'Port des EPI.'), pt('Horaires')])).toBeNull()
    expect(refusPoints([])).toBeNull()
  })

  it('refuses too many points, a point too long, a part too long', () => {
    expect(refusPoints(Array.from({ length: MAX_POINTS + 1 }, (_, i) => pt(`Point ${i}`)))).toBe('trop_de_points')
    expect(refusPoints([pt('Long', 'x'.repeat(MAX_TEXTE_POINT + 1))])).toBe('point_trop_long')
    expect(refusPoints([pt('x'.repeat(201))])).toBe('point_trop_long')
    // Five points of 4 500 characters each fit one by one, not together.
    expect(refusPoints(Array.from({ length: 5 }, (_, i) => pt(`Point ${i}`, 'x'.repeat(4500))))).toBe('partie_trop_longue')
  })
})

describe('statut d’une partie', () => {
  it('goes from à préparer to à signer to signé', () => {
    expect(statutPartie(0, false)).toBe('a_preparer')
    expect(statutPartie(3, false)).toBe('a_signer')
    expect(statutPartie(3, true)).toBe('signe')
  })

  it('counts a participant as done once nothing waits for a signature', () => {
    expect(participantSigne('signe', 'signe')).toBe(true)
    // A personal part without a point is not printed: nothing to sign.
    expect(participantSigne('signe', 'a_preparer')).toBe(true)
    expect(participantSigne('signe', 'a_signer')).toBe(false)
    expect(participantSigne('a_signer', 'signe')).toBe(false)
    expect(participantSigne('a_preparer', 'a_preparer')).toBe(false)
  })
})

describe('ce qui va au Suivi', () => {
  it('names the campaign with its period', () => {
    expect(intituleEntretien('Entretien individuel', 'Décembre 2026')).toBe('Entretien individuel, Décembre 2026')
    expect(intituleEntretien(' Entretien individuel ', '  ')).toBe('Entretien individuel')
  })

  it('titles the event with the campaign and the part', () => {
    expect(titreEvenement('Entretien individuel', 'Décembre 2026', 'generale')).toBe(
      'Entretien individuel, Décembre 2026 : partie générale',
    )
    expect(titreEvenement('Entretien individuel', '', 'personnelle')).toBe('Entretien individuel : partie personnelle')
  })

  it('replaces a wrong scan with a rectificatif that names the event', () => {
    expect(evenementDeRemplacement('Entretien individuel', 'Décembre 2026', 'generale', 12)).toEqual({
      titre: 'Rectificatif : Entretien individuel, Décembre 2026 : partie générale',
      contenu: 'Remplace le document signé joint à l’événement N° 12.',
    })
  })
})

describe('dépôt du document signé', () => {
  const pdf = { typeMime: 'application/pdf', taille: 1200 }
  const base = { statut: 'a_signer' as const, dateEntretien: '2026-12-04', aujourdhui: '2026-12-04', fichier: pdf }

  it('accepts a PDF or an image dated today or earlier', () => {
    expect(refusSignature(base)).toBeNull()
    expect(refusSignature({ ...base, dateEntretien: '2026-11-20' })).toBeNull()
    expect(refusSignature({ ...base, fichier: { typeMime: 'image/jpeg', taille: 10 } })).toBeNull()
    // A signed part takes a new scan: the replacement of a wrong one.
    expect(refusSignature({ ...base, statut: 'signe' })).toBeNull()
  })

  it('refuses a part that has no point: nothing was printed', () => {
    expect(refusSignature({ ...base, statut: 'a_preparer' })).toBe('partie_vide')
  })

  it('refuses a date to come or that does not exist', () => {
    expect(refusSignature({ ...base, dateEntretien: '2026-12-05' })).toBe('date_future')
    expect(refusSignature({ ...base, dateEntretien: '2026-02-30' })).toBe('date_invalide')
    expect(refusSignature({ ...base, dateEntretien: '' })).toBe('date_invalide')
  })

  it('refuses no file, an empty file, another kind of file', () => {
    expect(refusSignature({ ...base, fichier: null })).toBe('fichier_manquant')
    expect(refusSignature({ ...base, fichier: { typeMime: 'application/pdf', taille: 0 } })).toBe('fichier_manquant')
    expect(refusSignature({ ...base, fichier: { typeMime: 'text/html', taille: 10 } })).toBe('fichier_refuse')
  })
})

describe('code de réponse d’un refus', () => {
  it('tells a state that changed (409) from a wrong request (400)', () => {
    expect(estConflit('partie_signee')).toBe(true)
    expect(estConflit('entretien_signe')).toBe(true)
    expect(estConflit('date_future')).toBe(false)
    expect(estConflit('partie_trop_longue')).toBe(false)
  })
})

describe('annexes d’une partie', () => {
  const pdf = { typeMime: 'application/pdf', taille: 1000 }

  it('freezes the general part as soon as one general part is signed', () => {
    expect(annexesFigees({ personnelle: false, generaleSignee: false, personnelleSignee: true })).toBe(false)
    expect(annexesFigees({ personnelle: false, generaleSignee: true, personnelleSignee: false })).toBe(true)
  })

  it('freezes a personal part with its own signature only', () => {
    expect(annexesFigees({ personnelle: true, generaleSignee: true, personnelleSignee: false })).toBe(false)
    expect(annexesFigees({ personnelle: true, generaleSignee: false, personnelleSignee: true })).toBe(true)
  })

  it('refuses an annex on a signed part before anything else', () => {
    expect(refusAnnexe({ figee: true, dejaLa: 0, ...pdf })).toBe('partie_signee')
    expect(refusAnnexe({ figee: true, dejaLa: MAX_ANNEXES, typeMime: 'text/plain', taille: 0 })).toBe('partie_signee')
  })

  it('takes only what prints with the part: a PDF, a PNG or a JPEG', () => {
    expect(refusAnnexe({ figee: false, dejaLa: 0, ...pdf })).toBeNull()
    expect(refusAnnexe({ figee: false, dejaLa: 0, typeMime: 'image/png', taille: 10 })).toBeNull()
    expect(refusAnnexe({ figee: false, dejaLa: 0, typeMime: 'image/jpeg', taille: 10 })).toBeNull()
    expect(refusAnnexe({ figee: false, dejaLa: 0, typeMime: 'image/webp', taille: 10 })).toBe('annexe_refusee')
    expect(refusAnnexe({ figee: false, dejaLa: 0, typeMime: 'application/vnd.ms-excel', taille: 10 })).toBe('annexe_refusee')
    expect(annexeAcceptee('application/pdf')).toBe(true)
  })

  it('refuses an empty file and one annex too many', () => {
    expect(refusAnnexe({ figee: false, dejaLa: 0, typeMime: 'application/pdf', taille: 0 })).toBe('fichier_manquant')
    expect(refusAnnexe({ figee: false, dejaLa: MAX_ANNEXES - 1, ...pdf })).toBeNull()
    expect(refusAnnexe({ figee: false, dejaLa: MAX_ANNEXES, ...pdf })).toBe('trop_d_annexes')
    expect(estConflit('trop_d_annexes')).toBe(true)
  })

  it('labels an annex by what was typed, else its file name', () => {
    expect(libelleAnnexe('  Comparatif prime ', 'x.pdf')).toBe('Comparatif prime')
    expect(libelleAnnexe('', 'Prime ancien vs nouveau barème.pdf')).toBe('Prime ancien vs nouveau barème')
    expect(libelleAnnexe(null, '.pdf')).toBe('.pdf')
  })

  it('seals the annexes with the text of the signed part', () => {
    expect(texteSigne([pt('Prime', 'Nouveau barème.')], [])).toBe('1. Prime\nNouveau barème.')
    expect(texteSigne([pt('Prime')], [{ libelle: 'Comparatif', nomFichier: 'c.pdf', sha256: 'ab12' }])).toBe(
      '1. Prime\n\nAnnexes :\n1. Comparatif (c.pdf, SHA-256 ab12)',
    )
  })
})
