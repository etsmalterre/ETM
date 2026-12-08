// TRM Production › Bilan bonnetiers: one bonnetier's sheet for the individual
// interview (Vincent 2026-12-08), on the Malterre document frame; all of them
// in one document when the screen prints the whole team, each starting on a
// new sheet. Two parts, as Vincent asked:
//   1. « Le bilan de X »: the screen's card on paper — the overall part
//      leading, its four tasks in their colours under it, then the time
//      clock in blue (blue is the time clock's alone);
//   2. « Évolution mois par mois »: one small curve per measure over the
//      period, its rule as a dashed line, short months (August) greyed.
// Each figure against its rule (100 % of his part, 20 min of pause, every
// day on time). No team average and no set objective: a bonnetier is read
// against the rules, not against the others. No red, no amber: these are
// measures, not actions due.
//
// Rules of the figures: lib/bilan-bonnetiers-trm.ts. Colours: the screen's
// (TRM ProductionBilanBonnetiers.tsx, COULEUR_*), keep them in step.

import React from 'react'
import { View, Text, StyleSheet, Svg, Polyline, Line, Rect, Circle } from '@react-pdf/renderer'
import { MalterreDocument, CalendarIcon } from './MalterreDocument.js'
import { colors, companyTrm, sizes } from './theme.js'
import {
  LIBELLES_INDICATEUR,
  TACHES,
  type BilanBonnetier,
  type Indicateur,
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


type Tache = (typeof TACHES)[number]
const COULEUR_POINTEUSE = '#3B7DC9'
const COULEUR_TRAVAIL = '#71717A'
const COULEUR_TACHE: Record<Tache, string> = { fins: '#17915B', nettoyages: '#7C3AED', defauts: '#D6478F', visitages: '#8B5A2B' }
const couleurDe = (i: Indicateur) =>
  i === 'pauses' || i === 'ponctualite' ? COULEUR_POINTEUSE : i === 'travail' ? COULEUR_TRAVAIL : COULEUR_TACHE[i as Tache]
const libelle = (i: Indicateur) => (i === 'pauses' ? 'Pause moyenne' : LIBELLES_INDICATEUR[i])

/** The curves, in the card's order. */
const COURBES: readonly Indicateur[] = ['travail', ...TACHES, 'pauses', 'ponctualite']

const s = StyleSheet.create({
  periodeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
  periodeIconBox: { width: 12, height: 12, alignItems: 'center', justifyContent: 'center' },
  periodeLabel: { fontSize: sizes.fontMd, fontWeight: 900, color: colors.text },
  sousTitre: { fontSize: sizes.fontSm, color: colors.muted, marginBottom: 10 },
  sectionTitle: { fontSize: sizes.fontSm, fontWeight: 900, color: colors.primary, letterSpacing: 0.6, marginBottom: 6 },
  sectionGap: { marginTop: 16 },
  groupe: { fontSize: sizes.fontXs, fontWeight: 900, color: colors.muted, letterSpacing: 0.6, marginBottom: 4, marginTop: 8 },
  carte: { borderWidth: 0.75, borderColor: colors.border, borderStyle: 'solid', borderRadius: 5, padding: 8, backgroundColor: colors.white },
  carteTravail: { borderColor: colors.gold, backgroundColor: colors.bgCream, padding: 10 },
  ligne: { flexDirection: 'row', gap: 6, marginTop: 6 },
  enTete: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  nom: { fontSize: sizes.fontMd, fontWeight: 700, color: colors.text },
  petitNom: { fontSize: sizes.fontSm, color: colors.muted },
  grand: { fontSize: 22, fontWeight: 900, color: colors.text, lineHeight: 1 },
  moyen: { fontSize: 13, fontWeight: 900, color: colors.text, lineHeight: 1.1, marginTop: 2 },
  ecart: { fontSize: sizes.fontSm, fontWeight: 400, color: colors.muted },
  detail: { fontSize: sizes.fontXs, color: colors.muted, marginTop: 3, lineHeight: 1.2 },
  // A bar: the result on its scale, a dark tick at its rule that overhangs it.
  barre: { backgroundColor: colors.bgMuted, borderRadius: 3, position: 'relative', marginTop: 5 },
  repere: { position: 'absolute', width: 1.2, backgroundColor: colors.text },
  // The curves, two by row.
  grille: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  graphe: { width: '49%', marginBottom: 8, borderWidth: 0.75, borderColor: colors.border, borderStyle: 'solid', borderRadius: 5, paddingVertical: 6, paddingHorizontal: 8 },
  grapheTitre: { flexDirection: 'row', alignItems: 'center', marginBottom: 3 },
  grapheNom: { fontSize: sizes.fontSm, fontWeight: 700, color: colors.text },
  axe: { fontSize: 6, color: colors.subtle },
  mention: { marginTop: 6, fontSize: sizes.fontXs, color: colors.muted, lineHeight: 1.3 },
})

/** The result on a scale (0-150 % for a share, 0-100 % for a rate, 15-25 min
 *  for the pause), a dark tick at its rule. */
function Barre({ valeur, lo, hi, repere, couleur, h = 5 }: { valeur: number | null; lo: number; hi: number; repere: number; couleur: string; h?: number }) {
  const x = (v: number) => `${((Math.min(Math.max(v, lo), hi) - lo) / (hi - lo)) * 100}%`
  return (
    <View style={[s.barre, { height: h, borderRadius: h / 2 }]}>
      {valeur !== null && <View style={{ position: 'absolute', left: 0, top: 0, height: h, width: x(valeur), backgroundColor: couleur, borderRadius: h / 2 }} />}
      <View style={[s.repere, { left: x(repere), top: -2, height: h + 4 }]} />
    </View>
  )
}

/** One measure's tile: name, figure, gap to its rule, bar, the count behind it. */
function Tuile({ b, i, large }: { b: BilanBonnetier; i: Indicateur; large?: boolean }) {
  const pause = i === 'pauses'
  const v = b.indicateurs[i]
  const valeur = pause ? minutes(b.pauses.moyenneMin) : pct(v)
  const e = pause ? ecartMin(b.pauses.moyenneMin) : ecart(v, 100)
  const barre = pause
    ? <Barre valeur={b.pauses.moyenneMin} lo={15} hi={25} repere={20} couleur={couleurDe(i)} />
    : <Barre valeur={v} lo={0} hi={i === 'ponctualite' ? 100 : 150} repere={100} couleur={couleurDe(i)} h={large ? 9 : 5} />
  if (large) {
    return (
      <View style={[s.carte, s.carteTravail]} wrap={false}>
        <View style={s.enTete}>
          <Text style={s.nom}>{libelle(i)}</Text>
          <Text style={s.grand}><Text style={s.ecart}>{e}   </Text>{valeur}</Text>
        </View>
        {barre}
        <Text style={s.detail}>{detail(b, i)}</Text>
      </View>
    )
  }
  return (
    <View style={[s.carte, { flex: 1 }]} wrap={false}>
      <Text style={s.petitNom}><Text style={{ color: couleurDe(i) }}>●  </Text>{libelle(i)}</Text>
      <Text style={s.moyen}>{valeur}<Text style={s.ecart}>   {e}</Text></Text>
      {barre}
      <Text style={s.detail}>{detail(b, i)}</Text>
    </View>
  )
}

const LARGEUR_GRAPHE = 236
const HAUTEUR_GRAPHE = 78
const GAUCHE = 24
const BAS = 12

/** One measure month by month: his line in its colour, the rule dashed,
 *  a short month (fewer than 10 worked days: August) shaded grey. */
function Graphe({ b, i, bilan }: { b: BilanBonnetier; i: Indicateur; bilan: ReponseBilan }) {
  const pause = i === 'pauses'
  const regle = pause ? 20 : 100
  const vals = bilan.mois.map((m) => {
    const x = m.bonnetiers.find((y) => y.id === b.id)
    return pause ? (x?.pauseMin ?? null) : (x?.indicateurs[i] ?? null)
  })
  const nums = [...vals.filter((v): v is number => v !== null), regle]
  const pasY = pause ? 2 : 20
  const lo = Math.floor(Math.min(...nums) / pasY) * pasY
  const hi = Math.max(lo + pasY, Math.ceil(Math.max(...nums) / pasY) * pasY)
  const n = vals.length
  const w = LARGEUR_GRAPHE - GAUCHE, h = HAUTEUR_GRAPHE - BAS
  const x = (k: number) => GAUCHE + (n <= 1 ? w / 2 : (k / (n - 1)) * w)
  const y = (v: number) => 4 + (h - 8) * (1 - (v - lo) / (hi - lo))
  const pas = n <= 1 ? w : w / (n - 1)
  // A gap in the data breaks the line.
  const traits: string[] = []
  let cur: string[] = []
  vals.forEach((v, k) => {
    if (v === null) { if (cur.length) traits.push(cur.join(' ')); cur = [] } else cur.push(`${x(k)},${y(v)}`)
  })
  if (cur.length) traits.push(cur.join(' '))
  const etiquette = (v: number) => (pause ? `${v} min` : `${v} %`)
  const ticks = [lo, regle, hi].filter((t, k, a) => a.indexOf(t) === k)
  const valeur = pause ? minutes(b.pauses.moyenneMin) : pct(b.indicateurs[i])
  return (
    <View style={s.graphe} wrap={false}>
      <View style={[s.grapheTitre, { justifyContent: 'space-between' }]}>
        <Text style={s.grapheNom}><Text style={{ color: couleurDe(i) }}>●  </Text>{libelle(i)}</Text>
        <Text style={s.grapheNom}>{valeur}</Text>
      </View>
      <View style={{ position: 'relative', width: LARGEUR_GRAPHE, height: HAUTEUR_GRAPHE }}>
        <Svg width={LARGEUR_GRAPHE} height={HAUTEUR_GRAPHE}>
          {bilan.mois.map((m, k) => m.court && (
            <Rect key={m.mois} x={Math.max(GAUCHE, x(k) - pas / 2)} y={0} width={Math.min(GAUCHE + w, x(k) + pas / 2) - Math.max(GAUCHE, x(k) - pas / 2)} height={h} fill="#ECECEE" />
          ))}
          {ticks.map((t) => (
            <Line key={t} x1={GAUCHE} x2={GAUCHE + w} y1={y(t)} y2={y(t)} stroke={t === regle ? '#9CA3AF' : '#EEEEEE'} strokeWidth={t === regle ? 0.8 : 0.5} strokeDasharray={t === regle ? '3 2' : undefined} />
          ))}
          {traits.map((pts, k) => <Polyline key={k} points={pts} fill="none" stroke={couleurDe(i)} strokeWidth={1.6} />)}
          {vals.map((v, k) => v !== null && <Circle key={k} cx={x(k)} cy={y(v)} r={1.8} fill={couleurDe(i)} />)}
        </Svg>
        {ticks.map((t) => (
          <Text key={t} style={[s.axe, { position: 'absolute', left: 0, width: GAUCHE - 3, textAlign: 'right', top: y(t) - 3.5 }]}>{etiquette(t)}</Text>
        ))}
        {bilan.mois.map((m, k) => (
          <Text key={m.mois} style={[s.axe, { position: 'absolute', top: h + 2, left: x(k) - 15, width: 30, textAlign: 'center' }]}>{MOIS[+m.mois.slice(5, 7) - 1]}</Text>
        ))}
      </View>
    </View>
  )
}

function Fiche({ b, bilan }: { b: BilanBonnetier; bilan: ReponseBilan }) {
  const courts = bilan.mois.filter((m) => m.court)
  return (
    <>
      <View style={s.periodeRow}>
        <View style={s.periodeIconBox}>
          <CalendarIcon size={11} />
        </View>
        <Text style={s.periodeLabel}>
          Le bilan de {b.prenom} {b.nom} · du {dateCourte(bilan.du)} au {dateCourte(bilan.au)}
        </Text>
      </View>
      <Text style={s.sousTitre}>
        {b.jours} jours pointés · {heures(b.presenceMin)} de présence, pauses déduites · chaque mesure face à sa règle : 100 % = sa part, une pause de 20 min, tous les jours à l’heure
      </Text>

      <Text style={s.groupe}>PRODUCTION</Text>
      <Tuile b={b} i="travail" large />
      <View style={s.ligne} wrap={false}>
        {TACHES.map((t) => <Tuile key={t} b={b} i={t} />)}
      </View>

      <Text style={s.groupe}>POINTEUSE</Text>
      <View style={[s.ligne, { marginTop: 0 }]} wrap={false}>
        <Tuile b={b} i="pauses" />
        <Tuile b={b} i="ponctualite" />
      </View>

      {bilan.mois.length > 1 && (
        <>
          <Text style={[s.sectionTitle, s.sectionGap]} minPresenceAhead={120}>ÉVOLUTION MOIS PAR MOIS</Text>
          <View style={s.grille}>
            {COURBES.map((i) => <Graphe key={i} b={b} i={i} bilan={bilan} />)}
          </View>
          {courts.length > 0 && (
            <Text style={s.mention}>
              En gris : {courts.map((m) => `${moisCourt(m.mois)} (${m.joursAtelier} jour${m.joursAtelier > 1 ? 's' : ''} travaillé${m.joursAtelier > 1 ? 's' : ''})`).join(', ')}, mois trop court pour être jugé : chiffres à lire avec prudence. Pointillés : la règle.
            </Text>
          )}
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
