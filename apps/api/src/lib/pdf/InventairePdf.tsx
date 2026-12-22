// The documents of the yearly inventory (Console Administration ›
// Inventaire, 2026-12-05): stock de fil, stock tombé de métier, stock fini, and
// since 2026-12-22 stock escrime (MFProd's: pieces, not kilos).
// One component, the document picks the columns (a fil line has a lot and a
// supplier, a piece a number). The tombé de métier document lists the pieces
// disponibles AND en ennoblissement as ONE stock (Vincent, 2026-12-05: a
// single category, nothing on the sheet tells them apart).
//
// Same content as the WinDev prints they continue (`ETAT_InventaireFil`,
// `ETAT_InventaireTM`, `ETAT_InventaireFini`, last printed 31/12/2025): the
// band of three figures, the depreciation rules, one line per lot or piece
// grouped by magasin with a subtotal each, the grand total, page numbers.
// The rules printed are `reglesDepreciation()`: what the code applies.
//
// Built from the FROZEN lines of an arrêté (lib/inventaire-arrete.ts), never
// from a fresh valuation: the document and the arrêté cannot disagree.
//
// Landscape A4 on the shared MalterreDocument frame, the house table
// (PointageFilPdf: grey header, gold rule).
//
// ⚠️ The pagination is COMPUTED (inventaire-pages.ts), one logical Page per
// sheet: left to @react-pdf, 1 500 rows take 16 s of synchronous CPU, during
// which the API answers nobody. Every block here therefore has the height
// that file plans for it: change a height in both, never in one.

import React from 'react'
import { View, Text, StyleSheet } from '@react-pdf/renderer'
import { MalterreDocument } from './MalterreDocument.js'
import { colors, sizes } from './theme.js'
import { DOCUMENTS, dateFr, sommer, type DocInventaire, type LigneInventaire, type Montants } from '../inventaire.js'
import { reglesDepreciation } from '../valorisation-stock.js'
import {
  BANDE_HAUTEUR, CELLULE_MARGE_H, EN_TETE_MAGASIN, LIGNE_HAUTEUR, LIGNE_MARGE_H, MARGE_HAUT_PREMIERE, POLICE_LIGNE,
  SOUS_TOTAL_HAUTEUR, TOTAL, colonnesDe, paginer, type Bloc,
} from './inventaire-pages.js'

// ── Input shape ──────────────────────────────────────────

export interface InventairePdfData {
  doc: DocInventaire
  /** Date of the arrêté, 'YYYY-MM-DD'. */
  date: string
  /** The document's lines, in print order (`lignesDuDocument`). */
  lignes: LigneInventaire[]
}

// ── Formatting ───────────────────────────────────────────

/** French number with plain spaces: the bundled Lato has no narrow no-break
 *  space glyph (same replace as PointageFilPdf). */
function nombre(v: number, decimales: number): string {
  return v
    .toLocaleString('fr-FR', { minimumFractionDigits: decimales, maximumFractionDigits: decimales })
    .replace(/ | /g, ' ')
}
const kg = (v: number, decimales = 2) => `${nombre(v, decimales)} kg`
const euros = (v: number, decimales = 2) => `${nombre(v, decimales)} €`
/** « 1 piste », « 44 pièces » (escrime), else kilos. */
const quantite = (l: LigneInventaire) =>
  l.unite ? `${nombre(l.poids, 0)} ${l.unite}${l.poids > 1 ? (l.unite === 'rouleau' ? 'x' : 's') : ''}` : kg(l.poids)
const pourcent = (taux: number) => `${Math.round(taux * 100)} %`

/** Mark of a line whose cost is incomplete, explained under the total. */
const MARQUE_INCOMPLET = ' *'

// ── Styles ───────────────────────────────────────────────

const styles = StyleSheet.create({
  // First sheet: the three figures on the left, the rules on the right.
  bande: { flexDirection: 'row', alignItems: 'stretch', height: BANDE_HAUTEUR },
  chiffres: { flexDirection: 'row', width: '52%' },
  chiffre: {
    flexGrow: 1,
    flexBasis: 0,
    marginRight: 10,
    borderWidth: 0.75,
    borderColor: colors.borderStrong,
    borderStyle: 'solid',
    borderRadius: 6,
    backgroundColor: colors.bgCream,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  chiffreLabel: { fontSize: sizes.fontSm, color: colors.muted, lineHeight: 1.2 },
  chiffreValeur: { fontSize: 16, fontWeight: 900, color: colors.primary, lineHeight: 1.3, marginTop: 3 },
  regles: {
    width: '48%',
    borderWidth: 0.75,
    borderColor: colors.borderStrong,
    borderStyle: 'solid',
    borderRadius: 6,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  reglesTitre: { fontSize: sizes.fontSm, fontWeight: 700, color: colors.text, lineHeight: 1.3 },
  regle: { fontSize: sizes.fontSm, color: colors.text, lineHeight: 1.35 },

  // A magasin's name and the column header, at the top of each sheet that
  // lists it.
  enTete: { paddingTop: EN_TETE_MAGASIN.margeHaut },
  magasinLigne: { flexDirection: 'row', alignItems: 'flex-end', height: EN_TETE_MAGASIN.nom, paddingBottom: 3 },
  magasin: { fontSize: sizes.fontMd, fontWeight: 900, color: colors.primary, lineHeight: 1.2 },
  suite: { fontSize: sizes.fontSm, color: colors.muted, lineHeight: 1.2, marginLeft: 5 },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.bgMuted,
    borderBottomWidth: 2,
    borderBottomColor: colors.gold,
    borderBottomStyle: 'solid',
    paddingHorizontal: LIGNE_MARGE_H,
    height: EN_TETE_MAGASIN.colonnes,
  },
  // Sentence case: an accented CAPITAL loses its accent in @react-pdf with the
  // bundled Lato (claude_doc/pdf_email.md), « RÉFÉRENCE » printed « REFERENCE ».
  th: { fontSize: POLICE_LIGNE, fontWeight: 900, color: colors.text, lineHeight: 1.2, paddingHorizontal: CELLULE_MARGE_H },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: LIGNE_HAUTEUR,
    paddingVertical: 2,
    paddingHorizontal: LIGNE_MARGE_H,
    borderBottomWidth: 0.5,
    borderBottomColor: '#EEEEEE',
    borderBottomStyle: 'solid',
  },
  td: { fontSize: POLICE_LIGNE, lineHeight: 1.2, color: colors.text, paddingHorizontal: CELLULE_MARGE_H },
  tdMuted: { fontSize: POLICE_LIGNE, lineHeight: 1.2, color: colors.muted, paddingHorizontal: CELLULE_MARGE_H },
  right: { textAlign: 'right' },
  sousTotal: {
    flexDirection: 'row',
    alignItems: 'center',
    height: SOUS_TOTAL_HAUTEUR,
    paddingHorizontal: LIGNE_MARGE_H,
    backgroundColor: colors.bgTotal,
    borderTopWidth: 0.75,
    borderTopColor: colors.borderStrong,
    borderTopStyle: 'solid',
  },
  tdTotal: {
    fontSize: POLICE_LIGNE, lineHeight: 1.2, color: colors.text, fontWeight: 700, paddingHorizontal: CELLULE_MARGE_H,
  },

  total: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: TOTAL.margeHaut,
    height: TOTAL.hauteur,
    paddingHorizontal: LIGNE_MARGE_H,
    borderTopWidth: 2,
    borderTopColor: colors.gold,
    borderTopStyle: 'solid',
    backgroundColor: colors.bgMuted,
  },
  tdGrandTotal: {
    fontSize: sizes.fontBase, lineHeight: 1.2, color: colors.primary, fontWeight: 900, paddingHorizontal: CELLULE_MARGE_H,
  },
  note: { fontSize: sizes.fontXs, color: colors.muted, lineHeight: 1.3, marginTop: 5 },
  vide: { fontSize: sizes.fontBase, color: colors.muted, marginTop: 14 },
})

const pluriel = (n: number) => `${n} ${n > 1 ? 'lignes' : 'ligne'}`

// ── Component ─────────────────────────────────────────────

export function InventairePdf({ data }: { data: InventairePdfData }) {
  const fil = data.doc === 'fil'
  const escrime = data.doc === 'escrime'
  const largeurs = colonnesDe(data.doc)
  const COL = Object.fromEntries(
    Object.entries(largeurs).map(([k, v]) => [k, { width: `${v}%` }]),
  ) as Record<keyof typeof largeurs, { width: string }>
  const total = sommer(data.lignes)
  const sujet = DOCUMENTS[data.doc].sujet
  const jour = dateFr(data.date)
  const [premiere, ...suivantes] = paginer(data.doc, data.lignes)

  /** A subtotal or the grand total: label, kg, valeur d'achat, valeur actuelle. */
  const ligneTotal = (libelle: string, m: Montants, style: typeof styles.tdTotal | typeof styles.tdGrandTotal) => (
    <>
      <Text style={[style, COL.libelle]}>{libelle}</Text>
      {/* Pistes, rolls and accessories do not add up. */}
      <Text style={[style, COL.poids, styles.right]}>{escrime ? '' : kg(m.poids, 0)}</Text>
      <Text style={[style, COL.prix]} />
      <Text style={[style, COL.brut, styles.right]}>{euros(m.brut, 0)}</Text>
      <Text style={[style, COL.taux]} />
      <Text style={[style, COL.net, styles.right]}>{euros(m.net, 0)}</Text>
    </>
  )

  const bloc = (b: Bloc, i: number) => {
    switch (b.genre) {
      case 'entete':
        return (
          <View key={i} style={styles.enTete}>
            <View style={styles.magasinLigne}>
              <Text style={styles.magasin}>{b.magasin}</Text>
              {b.suite ? <Text style={styles.suite}>(suite)</Text> : null}
            </View>
            <View style={styles.tableHeader}>
              <Text style={[styles.th, COL.reference]}>Référence</Text>
              <Text style={[styles.th, COL.numero]}>{fil ? 'Lot' : 'Numéro'}</Text>
              {fil ? <Text style={[styles.th, COL.fournisseur]}>Fournisseur</Text> : null}
              <Text style={[styles.th, COL.date]}>{fil ? "Date d'entrée" : escrime ? 'Commandé le' : 'Date de saisie'}</Text>
              <Text style={[styles.th, COL.poids, styles.right]}>{fil ? 'Stock' : escrime ? 'Quantité' : 'Poids'}</Text>
              <Text style={[styles.th, COL.prix, styles.right]}>{escrime ? 'Prix unitaire' : 'Prix au kg'}</Text>
              <Text style={[styles.th, COL.brut, styles.right]}>Valeur d'achat</Text>
              <Text style={[styles.th, COL.taux, styles.right]}>Dépréc.</Text>
              <Text style={[styles.th, COL.net, styles.right]}>Valeur actuelle</Text>
            </View>
          </View>
        )
      case 'ligne': {
        const l = b.ligne
        return (
          <View key={i} style={[styles.row, { minHeight: b.hauteur }]} wrap={false}>
            <Text style={[styles.td, COL.reference]}>{l.reference}</Text>
            <Text style={[styles.td, COL.numero]}>{l.numero}</Text>
            {fil ? <Text style={[styles.td, COL.fournisseur]}>{l.fournisseur ?? ''}</Text> : null}
            <Text style={[styles.tdMuted, COL.date]}>{l.date ? dateFr(l.date) : ''}</Text>
            <Text style={[styles.td, COL.poids, styles.right]}>{quantite(l)}</Text>
            <Text style={[styles.td, COL.prix, styles.right]}>
              {l.prixKg > 0 ? euros(l.prixKg) : ''}{l.incomplete ? MARQUE_INCOMPLET : ''}
            </Text>
            <Text style={[styles.td, COL.brut, styles.right]}>{euros(l.brut)}</Text>
            <Text style={[styles.tdMuted, COL.taux, styles.right]}>{pourcent(l.taux)}</Text>
            <Text style={[styles.td, COL.net, styles.right]}>{euros(l.net)}</Text>
          </View>
        )
      }
      case 'sousTotal':
        return (
          <View key={i} style={styles.sousTotal}>
            {ligneTotal(`Total ${b.magasin} (${pluriel(b.montants.lignes)})`, b.montants, styles.tdTotal)}
          </View>
        )
      case 'total':
        return (
          <View key={i}>
            <View style={styles.total}>
              {ligneTotal(`Total ${sujet.toLowerCase()} (${pluriel(b.montants.lignes)})`, b.montants, styles.tdGrandTotal)}
            </View>
            {b.note ? (
              <Text style={styles.note}>
                {escrime
                  ? "* Prix d'achat absent : ligne valorisée au tarif ou au dernier prix connu, ou à 0 € faute de prix."
                  : "* Coût incomplet : le prix d'achat d'un fil de cette ligne n'est pas connu, sa valeur est sous-estimée."}
              </Text>
            ) : null}
          </View>
        )
    }
  }

  return (
    <MalterreDocument
      documentType="Inventaire"
      reference={sujet}
      documentDate={jour}
      orientation="landscape"
      title={`Inventaire - ${sujet} - ${jour}`}
      contentPaddingTop={MARGE_HAUT_PREMIERE}
      extraPages={suivantes.map((page, p) => <React.Fragment key={p}>{page.map(bloc)}</React.Fragment>)}
    >
      <View style={styles.bande}>
        <View style={styles.chiffres}>
          <View style={styles.chiffre}>
            <Text style={styles.chiffreLabel}>{escrime ? 'Pistes' : 'Stock'}</Text>
            <Text style={styles.chiffreValeur}>
              {escrime ? nombre(data.lignes.filter((l) => l.unite === 'piste').length, 0) : kg(total.poids, 0)}
            </Text>
          </View>
          <View style={styles.chiffre}>
            <Text style={styles.chiffreLabel}>Valeur d'achat</Text>
            <Text style={styles.chiffreValeur}>{euros(total.brut, 0)}</Text>
          </View>
          <View style={styles.chiffre}>
            <Text style={styles.chiffreLabel}>Valeur actuelle</Text>
            <Text style={styles.chiffreValeur}>{euros(total.net, 0)}</Text>
          </View>
        </View>
        <View style={styles.regles}>
          <Text style={styles.reglesTitre}>
            La dépréciation a été calculée selon les règles suivantes, au {jour} :
          </Text>
          {reglesDepreciation(DOCUMENTS[data.doc].types[0]).map((r, i) => (
            <Text key={i} style={styles.regle}>{i + 1}) {r}</Text>
          ))}
        </View>
      </View>
      {data.lignes.length === 0 ? <Text style={styles.vide}>Aucune ligne en stock.</Text> : premiere.map(bloc)}
    </MalterreDocument>
  )
}
