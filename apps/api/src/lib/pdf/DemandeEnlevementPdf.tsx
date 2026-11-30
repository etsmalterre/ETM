// PDF of a « Demande d'enlèvement » for a transfer transport (Expe, repo expe,
// lib/expe-transferts.ts): the pickup request e-mailed to the carrier for the
// racks of rolls the factory sends to a sous-traitant.
//
// It replaces the Word sheet typed by hand for every truck (Vincent
// 2026-11-30). Same content, read on the sheets sent in 2026-11: the weight,
// the racks and their floor places, where and when to pick up, where to
// deliver, and the request to confirm both dates by return. The sibling for an
// avis d'expédition is DemandeTransportPdf (counted in rolls, for a client).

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
  /** What the carrier loads, in kg: the rolls and the racks. */
  poidsBrut: number
  nbRacks: number
  placesSol: number
  nbRouleaux: number
  /** The bons de transfert the racks carry. */
  bons: number[]
  enlevement: EnlevementAdresse
  /** When the pickup place receives trucks, '' when unknown. */
  horaires: string
  /** 'dd/mm/yyyy', '' when no day is asked. */
  enlevementSouhaite: string
  livraison: EnlevementAdresse | null
}

function addressLines(a: EnlevementAdresse | null): string[] {
  if (!a) return ['-']
  const lines = [a.adresse1, a.adresse2, a.adresse3, [a.cp, a.ville].filter(Boolean).join(' - '), a.pays]
    .map((l) => (l ?? '').trim())
    .filter(Boolean)
  return lines.length > 0 ? lines : ['-']
}

const kg = (n: number) => Math.round(n).toLocaleString('fr-FR').replace(/ | /g, ' ')

const styles = StyleSheet.create({
  heading: { fontSize: sizes.fontLg, color: colors.primary, fontWeight: 900, letterSpacing: 1, textAlign: 'center', marginBottom: 4 },
  headingRule: { alignSelf: 'center', width: 220, height: 2, backgroundColor: colors.gold, marginBottom: 18 },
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
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  payloadLabel: { fontSize: sizes.fontBase, color: colors.muted, fontWeight: 700, lineHeight: 1.25, marginBottom: 3 },
  payloadValue: { fontSize: sizes.fontLg, color: colors.primary, fontWeight: 900, lineHeight: 1.3, textAlign: 'center' },
  recap: { fontSize: sizes.fontBase, color: colors.muted, textAlign: 'center', lineHeight: 1.35, marginBottom: 16 },
  cardsRow: { flexDirection: 'row', gap: 14, alignItems: 'stretch', marginBottom: 14 },
  cardsSlot: { flex: 1, flexDirection: 'column' },
  fillRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginBottom: 8 },
  fillLabel: { fontSize: sizes.fontBase, color: colors.text, fontWeight: 700, lineHeight: 1.25 },
  fillValue: { fontSize: sizes.fontBase, color: colors.primary, fontWeight: 900, lineHeight: 1.25 },
  fillRule: { flexGrow: 1, borderBottomWidth: 0.75, borderBottomColor: colors.borderStrong, borderBottomStyle: 'dashed', height: 10 },
  callout: {
    marginTop: 6,
    padding: 12,
    backgroundColor: colors.bgTotal,
    borderWidth: 0.75,
    borderColor: colors.borderStrong,
    borderStyle: 'solid',
    borderLeftWidth: 2,
    borderLeftColor: colors.primary,
    borderLeftStyle: 'solid',
    borderRadius: 6,
  },
  calloutText: { fontSize: sizes.fontBase, color: colors.text, fontWeight: 700, lineHeight: 1.45, marginBottom: 10 },
  closing: { marginTop: 18, fontSize: sizes.fontBase, color: colors.text, lineHeight: 1.5 },
  signature: { marginTop: 10, fontSize: sizes.fontBase, color: colors.text, fontWeight: 900, lineHeight: 1.25 },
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
  const racks = data.nbRacks > 1 ? `${data.nbRacks} racks gerbés` : '1 rack'
  const places = `${data.placesSol} place${data.placesSol > 1 ? 's' : ''} au sol`
  const bons = data.bons.map((n) => `N°${n}`).join(', ')

  return (
    <MalterreDocument
      documentType="Demande d'enlèvement"
      reference={`N°${data.numero}`}
      documentDate={data.dateLong}
      topLeftAddress={destinataire}
      topRightInfo={{ title: 'Informations', items: infoItems }}
      title={`Demande d'enlèvement ${data.numero}`}
    >
      <Text style={styles.heading}>DEMANDE D'ENLÈVEMENT MESSAGERIE</Text>
      <View style={styles.headingRule} />

      <View style={styles.payloadBox}>
        <Text style={styles.payloadLabel}>MERCI D'ENLEVER +/-</Text>
        <Text style={styles.payloadValue}>{kg(data.poidsBrut)} kg, en {racks}, soit {places}</Text>
      </View>
      <Text style={styles.recap}>
        {data.nbRouleaux} rouleau{data.nbRouleaux > 1 ? 'x' : ''} de tissu · {data.bons.length > 1 ? 'Bordereaux de livraison' : 'Bordereau de livraison'} {bons}
      </Text>

      <View style={styles.cardsRow}>
        <View style={styles.cardsSlot}><AddressCard data={enlevementCard} stretch /></View>
        <View style={styles.cardsSlot}><AddressCard data={livraisonCard} stretch /></View>
      </View>

      <FillRow label="Date d'enlèvement souhaitée :" value={data.enlevementSouhaite} />
      <FillRow label="Date de livraison demandée :" value="dès que possible" />

      <View style={styles.callout}>
        <Text style={styles.calloutText}>
          AFIN DE NOUS ASSURER DE LA BONNE PRISE EN COMPTE DE CETTE DEMANDE, MERCI DE NOUS LA
          CONFIRMER PAR RETOUR AVEC LA DATE D'ENLÈVEMENT PRÉVUE ET LA DATE DE LIVRAISON ESTIMÉE.
        </Text>
        <FillRow label="Enlèvement prévu le :" />
        <FillRow label="Livraison estimée le :" />
      </View>

      <Text style={styles.closing}>
        Avec mes remerciements.{'\n'}
        Sincères salutations.
      </Text>
      <Text style={styles.signature}>{data.expediteur}</Text>
    </MalterreDocument>
  )
}
