// RH › Entretiens: one part of an individual interview, printed for one
// employee (lib/rh-entretiens.ts). The general part and the personal part are
// two documents: each carries the campaign, the employee, the numbered points,
// an empty ruled zone for the employee's own remarks, and two signature boxes.
// It is printed, signed by hand, scanned, and the scan goes to the Suivi.
// The part's annexes are listed before the signatures, and their pages are
// appended after this document by the route (routes/rh-entretiens.ts), so the
// paper signed is the whole of what the person was given.

import React from 'react'
import { View, Text, StyleSheet } from '@react-pdf/renderer'
import { MalterreDocument } from './MalterreDocument.js'
import { colors, company, companyTrm, sizes } from './theme.js'
import { TYPES_ENTRETIEN, libellePartie, type PartieEntretien, type PointEntretien, type TypeEntretien } from '../rh-entretiens.js'

export interface EntretienPdfData {
  societe: 'etm' | 'trm'
  titre: string
  type: TypeEntretien
  periode: string
  partie: PartieEntretien
  employe: { nom: string; poste: string }
  points: PointEntretien[]
  /** The labels of the part's annexes, in print order. */
  annexes?: string[]
}

// Typed text is set in Helvetica, a PDF standard font: the bundled Lato drops
// the accent of a capital (« Évolution » printed « Evolution »,
// claude_doc/pdf_email.md), and what is signed must be what was written.
const TAPE = 'Helvetica'
const TAPE_GRAS = 'Helvetica-Bold'

/** Ruled lines left for the employee's handwriting. */
const LIGNES_OBSERVATIONS = 6

const styles = StyleSheet.create({
  intro: { flexDirection: 'row', gap: 10 },
  introCard: { flex: 1, borderWidth: 0.75, borderColor: colors.border, borderRadius: 4, padding: 8 },
  label: { fontSize: sizes.fontSm, color: colors.muted, fontWeight: 700, lineHeight: 1 },
  introValue: { fontSize: sizes.fontMd, color: colors.text, fontFamily: TAPE_GRAS, marginTop: 3, lineHeight: 1.25 },
  introDetail: { fontSize: sizes.fontSm, fontFamily: TAPE, color: colors.muted, marginTop: 2, lineHeight: 1.3 },
  points: { marginTop: 14 },
  point: { flexDirection: 'row', gap: 6, marginTop: 10 },
  pointNum: { width: 16, fontSize: sizes.fontMd, fontFamily: TAPE_GRAS, color: colors.primary, lineHeight: 1.3 },
  pointCorps: { flex: 1 },
  pointTitre: { fontSize: sizes.fontMd, fontFamily: TAPE_GRAS, color: colors.text, lineHeight: 1.3 },
  pointTexte: { fontSize: sizes.fontMd, fontFamily: TAPE, color: colors.text, lineHeight: 1.5, marginTop: 2 },
  pointTexteSeul: { marginTop: -1 },
  annexes: { marginTop: 18 },
  annexe: { flexDirection: 'row', gap: 6, marginTop: 4 },
  annexeTexte: { flex: 1, fontSize: sizes.fontMd, fontFamily: TAPE, color: colors.text, lineHeight: 1.3 },
  // The closing block stays in one piece: remarks and signatures on one sheet.
  fin: { marginTop: 22 },
  ligne: { height: 20, borderBottomWidth: 0.5, borderBottomColor: colors.borderStrong },
  signatures: { flexDirection: 'row', gap: 10, marginTop: 18 },
  signature: { flex: 1, height: 96, borderWidth: 0.75, borderColor: colors.borderStrong, borderRadius: 4, padding: 8 },
  signatureQui: { fontSize: sizes.fontMd, fontFamily: TAPE_GRAS, color: colors.text, lineHeight: 1.2 },
  signatureLigne: { fontSize: sizes.fontSm, color: colors.muted, marginTop: 6, lineHeight: 1.2 },
})

export function EntretienPdf({ data }: { data: EntretienPdfData }) {
  const partie = libellePartie(data.partie)
  const type = TYPES_ENTRETIEN.find((t) => t.cle === data.type)?.label ?? ''
  return (
    <MalterreDocument
      documentType="Entretien individuel"
      reference={partie}
      documentDate={data.periode}
      title={`${data.titre} - ${partie} - ${data.employe.nom}`}
      issuer={data.societe === 'trm' ? companyTrm : company}
    >
      <View style={styles.intro}>
        <View style={styles.introCard}>
          <Text style={styles.label}>Salarié</Text>
          <Text style={styles.introValue}>{data.employe.nom}</Text>
          <Text style={styles.introDetail}>{data.employe.poste || ' '}</Text>
        </View>
        <View style={styles.introCard}>
          <Text style={styles.label}>Entretien</Text>
          <Text style={styles.introValue}>{data.titre}</Text>
          <Text style={styles.introDetail}>{[type, data.periode].filter(Boolean).join(', ') || ' '}</Text>
        </View>
      </View>

      <View style={styles.points}>
        {data.points.map((p, i) => (
          // A short point stays whole; a long one may run over the page.
          <View key={i} style={styles.point} wrap={p.texte.length > 900}>
            <Text style={styles.pointNum}>{i + 1}.</Text>
            <View style={styles.pointCorps}>
              {p.titre !== '' && <Text style={styles.pointTitre}>{p.titre}</Text>}
              {/* Without a title the text starts on the number's own line. */}
              {p.texte !== '' && <Text style={p.titre === '' ? [styles.pointTexte, styles.pointTexteSeul] : styles.pointTexte}>{p.texte}</Text>}
            </View>
          </View>
        ))}
      </View>

      {(data.annexes?.length ?? 0) > 0 && (
        <View style={styles.annexes} wrap={false}>
          <Text style={styles.label}>Annexes jointes</Text>
          {data.annexes!.map((a, i) => (
            <View key={i} style={styles.annexe}>
              <Text style={styles.pointNum}>{i + 1}.</Text>
              <Text style={styles.annexeTexte}>{a}</Text>
            </View>
          ))}
        </View>
      )}

      <View style={styles.fin} wrap={false}>
        <Text style={styles.label}>Observations du salarié</Text>
        {Array.from({ length: LIGNES_OBSERVATIONS }, (_, i) => <View key={i} style={styles.ligne} />)}
        <View style={styles.signatures}>
          {['Le salarié', 'La direction'].map((qui) => (
            <View key={qui} style={styles.signature}>
              <Text style={styles.signatureQui}>{qui}</Text>
              <Text style={styles.signatureLigne}>Date :</Text>
              <Text style={styles.signatureLigne}>Signature :</Text>
            </View>
          ))}
        </View>
      </View>
    </MalterreDocument>
  )
}
