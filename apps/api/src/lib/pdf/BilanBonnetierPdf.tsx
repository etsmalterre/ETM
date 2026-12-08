// TRM Production › Bilan bonnetiers: one bonnetier's sheet for the individual
// interview (Vincent 2026-12-08), one page each, all of them in one document
// when the screen prints the whole team. Each figure against its rule (100 %
// of his part, 20 min of pause, every day on time), in two sections,
// production then time clock; then month by month. No team average and no
// set objective: a bonnetier's bilan is read against the rules, not against
// the others (Vincent 2026-12-08). Neutral colours only: these are measures,
// not alerts (no red, no amber: nothing here is an action due now).
//
// Rules of the figures: lib/bilan-bonnetiers-trm.ts.

import React from 'react'
import { View, Text, StyleSheet } from '@react-pdf/renderer'
import { MalterreDocument, CalendarIcon } from './MalterreDocument.js'
import { colors, companyTrm, sizes } from './theme.js'
import {
  INDICATEURS,
  GROUPES_INDICATEURS,
  LIBELLES_INDICATEUR,
  TACHES,
  type BilanBonnetier,
  type Indicateur,
  type Indicateurs,
} from '../bilan-bonnetiers-trm.js'
import type { ReponseBilan } from '../bilan-bonnetiers-trm-charge.js'

export interface BilanBonnetierPdfData {
  bilan: ReponseBilan
  /** The bonnetiers to print, one page each. */
  ids: number[]
  /** Long-form print date, e.g. « 8 Décembre 2026 ». */
  printedDate: string
}

const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.']
const dateCourte = (j: string) => `${j.slice(8, 10)}/${j.slice(5, 7)}/${j.slice(0, 4)}`
const moisCourt = (m: string) => `${MOIS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v)} %`)
const ecart = (v: number | null, o: number | null) => {
  if (v === null || o === null) return ''
  const d = Math.round(v - o)
  return d === 0 ? 'atteint' : `${d > 0 ? '+' : ''}${d} pts`
}
const signe = (d: number) => (d > 0 ? '+' : d < 0 ? '−' : '')
/** A pause gap to 20 min, to the tenth: « −1,2 min ». */
const ecartMin = (v: number | null) => (v === null ? '' : `${signe(v - 20)}${nombre(Math.abs(v - 20))} min`)
const nombre = (v: number) => String(Math.round(v * 10) / 10).replace('.', ',')
const minutes = (v: number | null) => (v === null ? '—' : `${nombre(v)} min`)
const heures = (min: number) => `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, '0')}`

const COURT_TACHE: Record<(typeof TACHES)[number], string> = { fins: 'Fins', nettoyages: 'Nett.', defauts: 'Déf.', visitages: 'Vis.' }

/** What each percentage counts, in words, for the detail column. */
function detail(b: BilanBonnetier, i: Indicateur): string {
  switch (i) {
    case 'travail':
      return TACHES.map((t) => `${COURT_TACHE[t]} ${b.taches[t].part === null ? '—' : Math.round(b.taches[t].part!)}`).join(' · ')
    case 'pauses':
      return `${b.pauses.jours - b.pauses.auDela} jours sur ${b.pauses.jours} à 20 min ou moins`
    case 'ponctualite':
      return `${b.ponctualite.aLHeure} sur ${b.ponctualite.joursJuges} jours jugés`
    default:
      return `${b.taches[i].fait} pour ${nombre(b.taches[i].du)} dues`
  }
}


/** The month table's columns, in short words (the long ones wrap). */
const COLONNES_MOIS = [
  ['travail', 'Travail'],
  ['fins', 'Fins'],
  ['nettoyages', 'Nettoyages'],
  ['defauts', 'Défauts'],
  ['pauses', 'Pause moy.'],
  ['ponctualite', 'À l’heure'],
] as const

const s = StyleSheet.create({
  periodeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  periodeIconBox: { width: 12, height: 12, alignItems: 'center', justifyContent: 'center' },
  periodeLabel: { fontSize: sizes.fontMd, fontWeight: 900, color: colors.text },
  sousTitre: { fontSize: sizes.fontSm, color: colors.muted, marginBottom: 12 },
  sectionTitle: { fontSize: sizes.fontSm, fontWeight: 900, color: colors.primary, letterSpacing: 0.6, marginBottom: 5 },
  sectionGap: { marginTop: 14 },
  table: { borderWidth: 0.75, borderColor: colors.borderStrong, borderStyle: 'solid', borderRadius: 4, overflow: 'hidden' },
  headRow: { flexDirection: 'row', backgroundColor: colors.bgMuted, borderBottomWidth: 0.75, borderBottomColor: colors.borderStrong, borderBottomStyle: 'solid' },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 0.5, borderBottomColor: colors.border, borderBottomStyle: 'solid' },
  rowAlt: { backgroundColor: '#FAFAFA' },
  headCell: { paddingVertical: 4, paddingHorizontal: 6, fontSize: sizes.fontSm, fontWeight: 900, color: colors.primary, lineHeight: 1.15 },
  cell: { paddingVertical: 4, paddingHorizontal: 6, fontSize: sizes.fontBase, color: colors.text, lineHeight: 1.15 },
  strong: { fontWeight: 700 },
  muted: { color: colors.muted },
  right: { textAlign: 'right' },
  colLibelle: { flex: 2 },
  colPct: { flex: 0.9 },
  colBarre: { flex: 1.5 },
  colDetail: { flex: 3 },
  // The bar: the result against 0-150 %, a tick at the objective, a lighter tick at 100.
  barre: { height: 6, backgroundColor: colors.bgMuted, borderRadius: 3, position: 'relative', marginHorizontal: 6 },
  barreValeur: { position: 'absolute', left: 0, top: 0, height: 6, backgroundColor: '#3B7DC9', borderRadius: 3 },
  repere: { position: 'absolute', top: -2, width: 1.2, height: 10, backgroundColor: colors.text },
  repereCent: { position: 'absolute', top: 0, width: 0.75, height: 6, backgroundColor: colors.subtle },
  kv: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  kvCase: { width: '23.5%', borderWidth: 0.75, borderColor: colors.border, borderStyle: 'solid', borderRadius: 4, paddingVertical: 4, paddingHorizontal: 6 },
  kvLabel: { fontSize: sizes.fontSm, color: colors.muted, marginBottom: 1, lineHeight: 1.15 },
  kvValeur: { fontSize: sizes.fontMd, fontWeight: 900, color: colors.text, lineHeight: 1.2 },
  groupe: { paddingTop: 5, paddingBottom: 2, paddingHorizontal: 6, borderBottomWidth: 0.5, borderBottomColor: colors.border, borderBottomStyle: 'solid' },
  groupeTexte: { fontSize: sizes.fontSm, fontWeight: 900, color: colors.muted, lineHeight: 1.15 },
  mention: { marginTop: 12, fontSize: sizes.fontSm, color: colors.muted, lineHeight: 1.3 },
})

/** The result on a scale (0-150 % for a share, 0-100 % for a rate, 15-25 min
 *  for the pause), a light tick at its rule. */
function Barre({ valeur, lo, hi, repere }: { valeur: number | null; lo: number; hi: number; repere: number }) {
  const x = (v: number) => `${((Math.min(Math.max(v, lo), hi) - lo) / (hi - lo)) * 100}%`
  return (
    <View style={[s.colBarre, s.barre]}>
      {valeur !== null && <View style={[s.barreValeur, { width: x(valeur) }]} />}
      <View style={[s.repereCent, { left: x(repere) }]} />
    </View>
  )
}

function Fiche({ b, bilan }: { b: BilanBonnetier; bilan: ReponseBilan }) {
  const mois = bilan.mois.map((m) => {
    const x = m.bonnetiers.find((y) => y.id === b.id)
    return { mois: m.mois, i: x?.indicateurs ?? null, pauseMin: x?.pauseMin ?? null }
  })
  return (
    <>
      <View style={s.periodeRow}>
        <View style={s.periodeIconBox}>
          <CalendarIcon size={11} />
        </View>
        <Text style={s.periodeLabel}>
          {b.prenom} {b.nom} · du {dateCourte(bilan.du)} au {dateCourte(bilan.au)}
        </Text>
      </View>
      <Text style={s.sousTitre}>
        {b.jours} jours pointés · {heures(b.presenceMin)} de présence, pauses déduites
      </Text>

      <Text style={s.sectionTitle}>INDICATEURS</Text>
      <View style={s.table}>
        <View style={s.headRow}>
          <Text style={[s.headCell, s.colLibelle]}>Indicateur</Text>
          <Text style={[s.headCell, s.colPct, s.right]}>Résultat</Text>
          <Text style={[s.headCell, s.colPct, s.right]}>Règle</Text>
          <Text style={[s.headCell, s.colPct, s.right]}>Écart</Text>
          <Text style={[s.headCell, s.colBarre]}> </Text>
          <Text style={[s.headCell, s.colDetail]}>Détail</Text>
        </View>
        {GROUPES_INDICATEURS.map((g) => (
          <View key={g.libelle} wrap={false}>
            <View style={s.groupe}>
              <Text style={s.groupeTexte}>{g.libelle.toUpperCase()}</Text>
            </View>
            {g.indicateurs.map((i, k) => {
              const v = b.indicateurs[i]
              const pause = i === 'pauses'
              const part = i !== 'ponctualite' && !pause
              return (
                <View key={i} style={k % 2 ? [s.row, s.rowAlt] : s.row} wrap={false}>
                  <Text style={[s.cell, s.strong, s.colLibelle]}>{pause ? 'Pause moyenne' : LIBELLES_INDICATEUR[i]}</Text>
                  {/* The pause in minutes against 20; every other figure in % against 100. */}
                  <Text style={[s.cell, s.strong, s.colPct, s.right]}>{pause ? minutes(b.pauses.moyenneMin) : pct(v)}</Text>
                  <Text style={[s.cell, s.colPct, s.right]}>{pause ? '20 min' : '100 %'}</Text>
                  <Text style={[s.cell, s.colPct, s.right]}>{pause ? ecartMin(b.pauses.moyenneMin) : ecart(v, 100)}</Text>
                  {pause
                    ? <Barre valeur={b.pauses.moyenneMin} lo={15} hi={25} repere={20} />
                    : <Barre valeur={v} lo={0} hi={part ? 150 : 100} repere={100} />}
                  <Text style={[s.cell, s.muted, s.colDetail]}>{detail(b, i)}</Text>
                </View>
              )
            })}
          </View>
        ))}
      </View>

      {mois.length > 1 && (
        <>
          <Text style={[s.sectionTitle, s.sectionGap]}>MOIS PAR MOIS</Text>
          <View style={s.table}>
            <View style={s.headRow}>
              <Text style={[s.headCell, { flex: 1.2 }]}>Mois</Text>
              {COLONNES_MOIS.map(([i, l]) => (
                <Text key={i} style={[s.headCell, { flex: 1 }, s.right]}>{l}</Text>
              ))}
            </View>
            {mois.map((m, k) => (
              <View key={m.mois} style={k % 2 ? [s.row, s.rowAlt] : s.row} wrap={false}>
                <Text style={[s.cell, s.strong, { flex: 1.2 }]}>{moisCourt(m.mois)}</Text>
                {COLONNES_MOIS.map(([i]) => (
                  // Pauses in minutes, like the screen's curve: they all sit around 20.
                  <Text key={i} style={[s.cell, { flex: 1 }, s.right]}>{i === 'pauses' ? minutes(m.pauseMin) : pct(m.i?.[i] ?? null)}</Text>
                ))}
              </View>
            ))}
          </View>
        </>
      )}

      <Text style={s.mention}>
        Part du travail : 100 % = sa part des tâches de l’atelier, au prorata des bonnetiers pointés au moment de chaque tâche
        (pauses déduites) ; une fin de pièce ou une visite pèse 5, un nettoyage 3, un défaut noté 1. Pause : moyenne
        par jour, pauses pointées au bouton seulement ; une sortie entre deux pointages ne compte pas. Jours à l’heure : arrivée au plus 5 min après le planning et départ
        au plus 5 min avant ; un jour à plus d’une heure du planning n’est pas jugé.
      </Text>
    </>
  )
}

export function BilanBonnetierPdf({ data }: { data: BilanBonnetierPdfData }) {
  const { bilan, ids } = data
  const fiches = ids.map((id) => bilan.bonnetiers.find((b) => b.id === id)).filter((b): b is BilanBonnetier => !!b)
  const [premier, ...autres] = fiches
  const reference = fiches.length === 1 ? `${premier.prenom} ${premier.nom}`.trim() : `${fiches.length} bonnetiers`
  return (
    <MalterreDocument
      documentType="Bilan bonnetier"
      reference={reference}
      documentDate={data.printedDate}
      title={`Bilan bonnetier — ${reference}`}
      issuer={companyTrm}
      extraPages={autres.map((b) => <Fiche key={b.id} b={b} bilan={bilan} />)}
    >
      {premier ? <Fiche b={premier} bilan={bilan} /> : <Text>Aucun bonnetier.</Text>}
    </MalterreDocument>
  )
}
