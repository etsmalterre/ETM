// PDF of a « Demande d'enlèvement » for a transport (Expe, repo expe,
// lib/expe-transport.ts): the pickup request e-mailed to the carrier for the
// racks a transport carries (avis, bons de transfert).
//
// It replaces the Word sheet typed by hand for every truck (Vincent
// 2026-11-30). Same content, read on the sheets sent in 2026-11: the weight,
// the racks and their floor places, where and when to pick up, where to
// deliver, and the request to confirm both dates by return. The sibling for an
// single avis in ETM is DemandeTransportPdf (counted in rolls, no racks).
//
// Variant « cotation » (Vincent 2026-12-01, lib/expe-cotation.ts): the same
// sheet asks a carrier its price and délai before one is chosen. It may leave
// before the racks are counted: the weight of the goods then stands alone.

import React from 'react'
import { View, Text, StyleSheet } from '@react-pdf/renderer'
import { MalterreDocument, AddressCard, type AddressBlockData, type MetadataCardData } from './MalterreDocument.js'
import { colors, company, sizes } from './theme.js'

export interface EnlevementAdresse {
  nom: string | null
  adresse1: string | null
  adresse2: string | null
  adresse3: string | null
  cp: string | null
  ville: string | null
  pays: string | null
}

export interface DemandeEnlevementPdfData {
  /** The transport's number (its envoi). */
  numero: number
  /** Long-form French date of the request, e.g. « 30 novembre 2026 ». */
  dateLong: string
  /** Sender line, e.g. « Laetitia Tellier - Ets Malterre ». */
  expediteur: string
  transporteurNom: string | null
  /** « enlevement » (default): the order to the carrier kept. « cotation »:
   *  its price and délai asked. */
  variante?: 'enlevement' | 'cotation'
  /** What the carrier loads, in kg: the rolls and the racks (the goods alone
   *  while the racks are not counted, cotation only). */
  poidsBrut: number
  /** null: not counted yet (cotation only). */
  nbRacks: number | null
  placesSol: number | null
  /** « 84 rouleaux · 2 cartons ». */
  contenu: string
  /** The documents the racks carry, e.g. « Avis N°12500 · Bordereaux N°4515, N°4516 ». */
  documents: string
  enlevement: EnlevementAdresse
  /** When the pickup place receives trucks, '' when unknown. */
  horaires: string
  /** 'dd/mm/yyyy', '' when no day is asked. */
  enlevementSouhaite: string
  livraison: EnlevementAdresse | null
  /** What the carrier must do at the delivery address (adresse.consigne_livraison):
   *  appointment, hours, tail lift… '' or absent when none. */
  consigneLivraison?: string
}

function addressLines(a: EnlevementAdresse | null): string[] {
  if (!a) return ['-']
  const lines = [a.adresse1, a.adresse2, a.adresse3, [a.cp, a.ville].filter(Boolean).join(' - '), a.pays]
    .map((l) => (l ?? '').trim())
    .filter(Boolean)
  return lines.length > 0 ? lines : ['-']
}

const kg = (n: number) => Math.round(n).toLocaleString('fr-FR').replace(/ | /g, ' ')

const CONSIGNE_FOND = '#FFF1D6'
const CONSIGNE_LIBELLE = '#B26A00'

const styles = StyleSheet.create({
  heading: { fontSize: sizes.fontLg, color: colors.primary, fontWeight: 900, letterSpacing: 1, textAlign: 'center', marginBottom: 3 },
  headingRule: { alignSelf: 'center', width: 220, height: 2, backgroundColor: colors.gold, marginBottom: 10 },
  payloadBox: {
    alignItems: 'center',
    backgroundColor: colors.bgCream,
    borderWidth: 0.75,
    borderColor: colors.borderStrong,
    borderStyle: 'solid',
    borderLeftWidth: 2,
    borderLeftColor: colors.gold,
    borderLeftStyle: 'solid',
    borderRadius: 6,
    paddingVertical: 7,
    paddingHorizontal: 12,
    marginBottom: 5,
  },
  payloadLabel: { fontSize: sizes.fontBase, color: colors.muted, fontWeight: 700, lineHeight: 1.25, marginBottom: 2 },
  payloadValue: { fontSize: sizes.fontLg, color: colors.primary, fontWeight: 900, lineHeight: 1.3, textAlign: 'center' },
  recap: { fontSize: sizes.fontBase, color: colors.muted, textAlign: 'center', lineHeight: 1.35, marginBottom: 10 },
  cardsRow: { flexDirection: 'row', gap: 14, alignItems: 'stretch', marginBottom: 10 },
  cardsSlot: { flex: 1, flexDirection: 'column' },
  fillRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginBottom: 5 },
  fillLabel: { fontSize: sizes.fontBase, color: colors.text, fontWeight: 700, lineHeight: 1.25 },
  fillValue: { fontSize: sizes.fontBase, color: colors.primary, fontWeight: 900, lineHeight: 1.25 },
  fillRule: { flexGrow: 1, borderBottomWidth: 0.75, borderBottomColor: colors.borderStrong, borderBottomStyle: 'dashed', height: 10 },
  callout: {
    marginTop: 4,
    paddingVertical: 9,
    paddingHorizontal: 12,
    backgroundColor: colors.bgTotal,
    borderWidth: 0.75,
    borderColor: colors.borderStrong,
    borderStyle: 'solid',
    borderLeftWidth: 2,
    borderLeftColor: colors.primary,
    borderLeftStyle: 'solid',
    borderRadius: 6,
  },
  calloutText: { fontSize: sizes.fontBase, color: colors.text, fontWeight: 700, lineHeight: 1.4, marginBottom: 6 },
  // The carrier's instruction must catch the eye (Vincent 2026-12-01): gold
  // frame, thick gold edge, warm tint, dark orange label. No glyph: the PDF
  // font may not have one.
  consigne: {
    marginBottom: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    backgroundColor: CONSIGNE_FOND,
    borderWidth: 1.5,
    borderColor: colors.gold,
    borderStyle: 'solid',
    borderLeftWidth: 5,
    borderLeftColor: colors.gold,
    borderLeftStyle: 'solid',
    borderRadius: 6,
  },
  consigneLabel: { fontSize: sizes.fontLg, color: CONSIGNE_LIBELLE, fontWeight: 900, letterSpacing: 1, lineHeight: 1.2, marginBottom: 5 },
  consigneText: { fontSize: sizes.fontMd, color: colors.text, fontWeight: 700, lineHeight: 1.4 },
  closing: { marginTop: 10, fontSize: sizes.fontBase, color: colors.text, lineHeight: 1.5 },
  signature: { marginTop: 6, fontSize: sizes.fontBase, color: colors.text, fontWeight: 900, lineHeight: 1.25 },
})

/** Label + either a filled value or a dashed rule to write on. */
function FillRow({ label, value }: { label: string; value?: string | null }) {
  return (
    <View style={styles.fillRow}>
      <Text style={styles.fillLabel}>{label}</Text>
      {value ? <Text style={styles.fillValue}>{value}</Text> : <View style={styles.fillRule} />}
    </View>
  )
}

export function DemandeEnlevementPdf({ data }: { data: DemandeEnlevementPdfData }) {
  const destinataire: AddressBlockData = {
    title: 'Destinataire',
    name: data.transporteurNom || '',
    lines: data.transporteurNom ? [] : ['Transporteur à préciser'],
    icon: 'truck',
  }
  const infoItems: MetadataCardData['items'] = [
    { icon: 'user', label: 'Expéditeur', value: data.expediteur || company.tradeName },
    { icon: 'calendar', label: 'Date', value: data.dateLong },
    { icon: 'card', label: 'Facturation', value: 'Nous' },
  ]
  const enlevementCard: AddressBlockData = {
    title: 'Enlèvement chez',
    name: data.enlevement.nom || company.legalName,
    lines: [...addressLines(data.enlevement), ...(data.horaires ? [data.horaires] : [])],
    icon: 'factory',
  }
  const livraisonCard: AddressBlockData = {
    title: 'Pour livraison chez',
    name: data.livraison?.nom || '-',
    lines: addressLines(data.livraison),
    icon: 'truck',
  }
  const consigne = (data.consigneLivraison ?? '').trim()
  const cotation = data.variante === 'cotation'
  const nom = cotation ? 'Demande de cotation' : "Demande d'enlèvement"
  const charge = data.nbRacks && data.placesSol
    ? `${kg(data.poidsBrut)} kg, en ${data.nbRacks > 1 ? `${data.nbRacks} racks gerbés` : '1 rack'}, soit ${data.placesSol} place${data.placesSol > 1 ? 's' : ''} au sol`
    : data.nbRacks === 0
      ? `${kg(data.poidsBrut)} kg, sans rack (${data.contenu})`
      : `${kg(data.poidsBrut)} kg de marchandises, racks à préciser`

  return (
    <MalterreDocument
      documentType={nom}
      reference={`N°${data.numero}`}
      documentDate={data.dateLong}
      topLeftAddress={destinataire}
      topRightInfo={{ title: 'Informations', items: infoItems }}
      title={`${nom} ${data.numero}`}
    >
      <Text style={styles.heading}>{cotation ? 'DEMANDE DE COTATION ET DE DÉLAI' : "DEMANDE D'ENLÈVEMENT MESSAGERIE"}</Text>
      <View style={styles.headingRule} />

      <View style={styles.payloadBox}>
        <Text style={styles.payloadLabel}>{cotation ? 'À ENLEVER +/-' : "MERCI D'ENLEVER +/-"}</Text>
        <Text style={styles.payloadValue}>{charge}</Text>
      </View>
      <Text style={styles.recap}>
        {data.contenu} · {data.documents}
      </Text>

      {/* Right after the quantity: the carrier reads what, then how. */}
      {consigne ? (
        <View style={styles.consigne} wrap={false}>
          <Text style={styles.consigneLabel}>CONSIGNE DE LIVRAISON</Text>
          <Text style={styles.consigneText}>{consigne}</Text>
        </View>
      ) : null}

      <View style={styles.cardsRow}>
        <View style={styles.cardsSlot}><AddressCard data={enlevementCard} stretch /></View>
        <View style={styles.cardsSlot}><AddressCard data={livraisonCard} stretch /></View>
      </View>


      <FillRow label="Date d'enlèvement souhaitée :" value={data.enlevementSouhaite} />
      <FillRow label="Date de livraison demandée :" value="dès que possible" />

      {cotation ? (
        <View style={styles.callout}>
          <Text style={styles.calloutText}>
            MERCI DE NOUS INDIQUER PAR RETOUR VOTRE PRIX ET VOS DATES D'ENLÈVEMENT ET DE LIVRAISON.
            CE N'EST PAS ENCORE UNE COMMANDE : NOUS VOUS CONFIRMERONS L'ENLÈVEMENT.
          </Text>
          <FillRow label="Prix HT :" />
          <FillRow label="Enlèvement possible le :" />
          <FillRow label="Livraison estimée le :" />
        </View>
      ) : (
        <View style={styles.callout}>
          <Text style={styles.calloutText}>
            AFIN DE NOUS ASSURER DE LA BONNE PRISE EN COMPTE DE CETTE DEMANDE, MERCI DE NOUS LA
            CONFIRMER PAR RETOUR AVEC LA DATE D'ENLÈVEMENT PRÉVUE ET LA DATE DE LIVRAISON ESTIMÉE.
          </Text>
          <FillRow label="Enlèvement prévu le :" />
          <FillRow label="Livraison estimée le :" />
        </View>
      )}

      {/* The closing and the signature never split across pages. */}
      <View wrap={false}>
        <Text style={styles.closing}>
          Avec mes remerciements.{'\n'}
          Sincères salutations.
        </Text>
        <Text style={styles.signature}>{data.expediteur}</Text>
      </View>
    </MalterreDocument>
  )
}
