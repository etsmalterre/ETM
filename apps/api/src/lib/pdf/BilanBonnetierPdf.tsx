// TRM Production › Bilan bonnetiers: one bonnetier's sheet for the individual
// interview (Vincent 2026-12-08), on the Malterre document frame; all of them
// in one document when the screen prints the whole team, each starting on a
// new sheet. Two parts, as Vincent asked:
//   1. « Le bilan de X »: the screen's card on paper — the overall part
//      leading, its four tasks in their colours under it, then the time
//      clock in blue (blue is the time clock's alone);
//   2. « Évolution mois par mois »: one small curve per measure over the
//      period, its rule as a dashed line, short months (August) greyed.
// A day-hours salarié (Nicolas, Mickaël, Olivier) gets his punctuality only:
// FicheJournee.
// Each figure against its rule (100 % of his part, 20 min of pause, every
// day on time). No team average and no set objective: a bonnetier is read
// against the rules, not against the others. No red, no amber: these are
// measures, not actions due.
//
// Rules of the figures: lib/bilan-bonnetiers-trm.ts. Colours: the screen's
// (TRM ProductionBilanBonnetiers.tsx, COULEUR_*), keep them in step.

import React from 'react'
import { View, Text, StyleSheet, Svg, Polyline, Line, Rect, Circle } from '@react-pdf/renderer'
import { MalterreDocument } from './MalterreDocument.js'
import { colors, companyTrm, sizes } from './theme.js'
import {
  LIBELLES_INDICATEUR,
  TACHES,
  type BilanBonnetier,
  type Indicateur,
} from '../bilan-bonnetiers-trm.js'
import type { JourneeBilan, ReponseBilan } from '../bilan-bonnetiers-trm-charge.js'

export interface BilanBonnetierPdfData {
  bilan: ReponseBilan
  /** The bonnetiers to print, one page each; a day-hours salarié's id
   *  (`bilan.journee`) prints his punctuality sheet. */
  ids: number[]
  /** Long-form print date, e.g. « 8 Décembre 2026 ». */
  printedDate: string
}

const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.']
const dateCourte = (j: string) => `${j.slice(8, 10)}/${j.slice(5, 7)}/${j.slice(0, 4)}`
const moisCourt = (m: string) => `${MOIS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v)} %`)
const nombre = (v: number) => String(Math.round(v * 10) / 10).replace('.', ',')
const minutes = (v: number | null) => (v === null ? '—' : `${nombre(v)} min`)

type Tache = (typeof TACHES)[number]
const COULEUR_POINTEUSE = '#3B7DC9'
const COULEUR_TRAVAIL = '#71717A'
const COULEUR_TACHE: Record<Tache, string> = { fins: '#17915B', nettoyages: '#7C3AED', defauts: '#D6478F', visitages: '#8B5A2B' }
const couleurDe = (i: Indicateur) =>
  i === 'pauses' || i === 'ponctualite' ? COULEUR_POINTEUSE : i === 'travail' ? COULEUR_TRAVAIL : COULEUR_TACHE[i as Tache]
const libelle = (i: Indicateur) => (i === 'pauses' ? 'Pause moyenne' : LIBELLES_INDICATEUR[i])

const s = StyleSheet.create({
  // A part's title: one line, big, a gold rule under it; the period on its
  // right. Every title sets its own lineHeight: the frame's body one is
  // tall and opened gaps between a title and what it heads (Vincent 2026-12-08).
  partie: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', borderBottomWidth: 1.2, borderBottomColor: colors.gold, borderBottomStyle: 'solid', paddingBottom: 4, marginBottom: 8 },
  partieGap: { marginTop: 18 },
  partieTitre: { fontSize: 15, fontWeight: 900, color: colors.text, lineHeight: 1.15 },
  partieSuite: { fontSize: sizes.fontBase, color: colors.muted, lineHeight: 1.15, paddingBottom: 1 },
  // The reading note: the frame's callout, cream with a gold left edge.
  intro: { backgroundColor: colors.bgCream, borderLeftWidth: 3, borderLeftColor: colors.gold, borderLeftStyle: 'solid', borderRadius: 3, paddingVertical: 8, paddingHorizontal: 10, marginBottom: 6 },
  introTitre: { fontSize: sizes.fontBase, fontWeight: 900, color: colors.primary, lineHeight: 1.2, marginBottom: 3 },
  introTexte: { fontSize: sizes.fontSm, color: colors.text, lineHeight: 1.45 },
  introFort: { fontWeight: 700 },
  groupe: { fontSize: sizes.fontSm, fontWeight: 900, color: colors.primary, letterSpacing: 0.8, lineHeight: 1.15, marginTop: 6, marginBottom: 4 },
  carte: { borderWidth: 0.75, borderColor: colors.border, borderStyle: 'solid', borderRadius: 5, padding: 8, backgroundColor: colors.white },
  carteTravail: { borderColor: colors.gold, backgroundColor: colors.bgCream, padding: 10 },
  ligne: { flexDirection: 'row', gap: 6, marginTop: 6 },
  enTete: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  nom: { fontSize: sizes.fontMd, fontWeight: 700, color: colors.text },
  petitNom: { fontSize: sizes.fontSm, color: colors.muted },
  grand: { fontSize: 22, fontWeight: 900, color: colors.text, lineHeight: 1 },
  moyen: { fontSize: 13, fontWeight: 900, color: colors.text, lineHeight: 1.1, marginTop: 2 },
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
  const barre = pause
    ? <Barre valeur={b.pauses.moyenneMin} lo={15} hi={25} repere={20} couleur={couleurDe(i)} />
    : <Barre valeur={v} lo={0} hi={i === 'ponctualite' ? 100 : 150} repere={100} couleur={couleurDe(i)} h={large ? 9 : 5} />
  if (large) {
    return (
      <View style={[s.carte, s.carteTravail]} wrap={false}>
        <View style={s.enTete}>
          <Text style={s.nom}>{libelle(i)}</Text>
          <Text style={s.grand}>{valeur}</Text>
        </View>
        {barre}
      </View>
    )
  }
  return (
    <View style={[s.carte, { flex: 1 }]} wrap={false}>
      <Text style={s.petitNom}><Text style={{ color: couleurDe(i) }}>●  </Text>{libelle(i)}</Text>
      <Text style={s.moyen}>{valeur}</Text>
      {barre}
    </View>
  )
}

const GAUCHE = 24
const BAS = 12

/** One measure month by month: his line in its colour, the rule dashed,
 *  a short month (fewer than 10 worked days: August) shaded grey. */
function Graphe({ b, i, bilan, large }: { b: BilanBonnetier; i: Indicateur; bilan: ReponseBilan; large?: boolean }) {
  const pause = i === 'pauses'
  const vals = bilan.mois.map((m) => {
    const x = m.bonnetiers.find((y) => y.id === b.id)
    return pause ? (x?.pauseMin ?? null) : (x?.indicateurs[i] ?? null)
  })
  const valeur = pause ? minutes(b.pauses.moyenneMin) : pct(b.indicateurs[i])
  return <GrapheMois i={i} bilan={bilan} vals={vals} valeur={valeur} large={large} />
}

/** The curve itself: `vals` one per month of `bilan.mois`, `valeur` the period's figure. */
function GrapheMois({ i, bilan, vals, valeur, large }: { i: Indicateur; bilan: ReponseBilan; vals: (number | null)[]; valeur: string; large?: boolean }) {
  const LARGEUR_GRAPHE = large ? 495 : 236
  const HAUTEUR_GRAPHE = large ? 130 : 78
  const pause = i === 'pauses'
  const regle = pause ? 20 : 100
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
  return (
    <View style={[s.graphe, large ? { width: '100%' } : {}]} wrap={false}>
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

function MentionCourts({ bilan }: { bilan: ReponseBilan }) {
  const courts = bilan.mois.filter((m) => m.court)
  if (!courts.length) return null
  return (
    <Text style={s.mention}>
      En gris : {courts.map((m) => `${moisCourt(m.mois)} (${m.joursAtelier} jour${m.joursAtelier > 1 ? 's' : ''} travaillé${m.joursAtelier > 1 ? 's' : ''})`).join(', ')}, mois trop court pour être jugé : chiffres à lire avec prudence. Pointillés : la règle.
    </Text>
  )
}

/** A day-hours salarié (Nicolas, Mickaël, Olivier; Vincent 2026-12-08): his
 *  days on time only, against his fixed schedule, and their curve month by
 *  month. No task share, no pause (they have the lunch break, checked by the
 *  morning report). */
function FicheJournee({ j, bilan }: { j: JourneeBilan; bilan: ReponseBilan }) {
  const vals = bilan.mois.map((m) => m.journee.find((x) => x.id === j.id)?.ponctualite ?? null)
  return (
    <>
      <View style={s.partie}>
        <Text style={s.partieTitre}>Le bilan de {j.prenom} {j.nom}</Text>
        <Text style={s.partieSuite}>du {dateCourte(bilan.du)} au {dateCourte(bilan.au)}</Text>
      </View>
      <View style={s.intro} wrap={false}>
        <Text style={s.introTitre}>Comment lire ce bilan</Text>
        <Text style={s.introTexte}>
          Les jours à l’heure, jugés contre son horaire de journée ({j.horaire}) avec la règle du rapport de pointage du
          matin : pas plus de 5 min de retard à l’arrivée, pas de départ plus de 5 min avant la fin. Une demi-journée
          ou un jour couvert par une absence déclarée n’est pas jugé.{' '}
          <Text style={s.introFort}>Un écart de quelques points ne dit rien ; c’est la tendance sur plusieurs mois qui compte.</Text>
        </Text>
      </View>
      <Text style={s.groupe}>POINTEUSE</Text>
      <View style={[s.carte, s.carteTravail]} wrap={false}>
        <View style={s.enTete}>
          <Text style={s.nom}>{libelle('ponctualite')}</Text>
          <Text style={s.grand}>{pct(j.aLHeure)}</Text>
        </View>
        <Barre valeur={j.aLHeure} lo={0} hi={100} repere={100} couleur={COULEUR_POINTEUSE} h={9} />
      </View>
      {bilan.mois.length > 1 && (
        <>
          <View style={[s.partie, s.partieGap]} minPresenceAhead={200}>
            <Text style={s.partieTitre}>Évolution mois par mois</Text>
          </View>
          <GrapheMois i="ponctualite" bilan={bilan} vals={vals} valeur={pct(j.aLHeure)} large />
          <MentionCourts bilan={bilan} />
        </>
      )}
    </>
  )
}

function Fiche({ b, bilan }: { b: BilanBonnetier; bilan: ReponseBilan }) {
  return (
    <>
      <View style={s.partie}>
        <Text style={s.partieTitre}>Le bilan de {b.prenom} {b.nom}</Text>
        <Text style={s.partieSuite}>du {dateCourte(bilan.du)} au {dateCourte(bilan.au)}</Text>
      </View>
      {/* How to read it, before any figure (Vincent 2026-12-08): a trend, not a verdict. */}
      <View style={s.intro} wrap={false}>
        <Text style={s.introTitre}>Comment lire ce bilan</Text>
        <Text style={s.introTexte}>
          <Text style={s.introFort}>Ces mesures donnent une tendance générale, pas une mesure exacte.</Text> La part
          du travail ne compte que quatre tâches enregistrées : fins de pièce, nettoyages, défauts notés et pièces
          visitées. Le reste du travail d’un bonnetier, comme garnir les métiers ou nettoyer l’atelier, n’y figure pas :
          on suppose que chacun en prend sa part, ce qui n’est pas toujours le cas.{' '}
          <Text style={s.introFort}>Un écart de quelques points ne dit rien ; c’est la tendance sur plusieurs mois qui compte.</Text>{' '}
          Côté pointeuse, un jour travaillé sur d’autres horaires que ceux du planning (échange d’équipe…) ou couvert par une absence déclarée n’est pas jugé.
        </Text>
      </View>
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
          {/* The card's hierarchy again: the overall part across the page, its
              four tasks two by two under it, then the time clock apart. */}
          <View style={[s.partie, s.partieGap]} minPresenceAhead={200}>
            <Text style={s.partieTitre}>Évolution mois par mois</Text>
          </View>
          <Text style={s.groupe}>PRODUCTION</Text>
          <Graphe b={b} i="travail" bilan={bilan} large />
          {/* Two by two, each pair kept together: a page break never leaves one alone. */}
          {[TACHES.slice(0, 2), TACHES.slice(2)].map((paire) => (
            <View key={paire[0]} style={s.grille} wrap={false}>
              {paire.map((t) => <Graphe key={t} b={b} i={t} bilan={bilan} />)}
            </View>
          ))}
          <Text style={s.groupe} minPresenceAhead={120}>POINTEUSE</Text>
          <View style={s.grille} wrap={false}>
            <Graphe b={b} i="pauses" bilan={bilan} />
            <Graphe b={b} i="ponctualite" bilan={bilan} />
          </View>
          <MentionCourts bilan={bilan} />
        </>
      )}

      <Text style={s.mention}>
        Part du travail : 100 % = sa part des tâches de l’atelier, au prorata des bonnetiers pointés au moment de chaque tâche (pauses déduites).
      </Text>
    </>
  )
}

export function BilanBonnetierPdf({ data }: { data: BilanBonnetierPdfData }) {
  const { bilan, ids } = data
  const fiches = ids.flatMap((id) => {
    const b = bilan.bonnetiers.find((x) => x.id === id)
    if (b) return [{ p: b as { id: number; prenom: string; nom: string }, el: <Fiche key={id} b={b} bilan={bilan} /> }]
    const j = bilan.journee.find((x) => x.id === id)
    return j ? [{ p: j, el: <FicheJournee key={id} j={j} bilan={bilan} /> }] : []
  })
  const [premier, ...autres] = fiches
  const reference = fiches.length === 1 ? `${premier.p.prenom} ${premier.p.nom}`.trim() : `${fiches.length} bonnetiers`
  return (
    <MalterreDocument
      documentType="Bilan bonnetier"
      reference={reference}
      documentDate={data.printedDate}
      title={`Bilan bonnetier — ${reference}`}
      issuer={companyTrm}
      extraPages={autres.map((f) => f.el)}
    >
      {premier ? premier.el : <Text>Aucun bonnetier.</Text>}
    </MalterreDocument>
  )
}
