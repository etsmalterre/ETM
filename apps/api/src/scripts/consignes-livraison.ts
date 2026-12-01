// One-off (2026-12-01, Vincent): the delivery instructions hidden in client addresses move to
// adresse.consigne_livraison (migration 0096).
//
// Until then a carrier's instruction lived where it could: in the name or an address line (so printed on
// every BL, confirmation and invoice as if it were the address), or in the internal `commentaire` (never
// printed at all). The consigne is now its own field, edited in Clients › Gestion › Adresses and printed
// ONLY on the demande d'enlèvement and its mail (lib/consigne-livraison.ts) — never on the BL (decision
// Vincent 2026-12-01).
//
// The table below is written BY HAND, one entry per address, from the values read in production on
// 2026-12-01 (`avant`). No regex is applied in bulk. Each entry gives the consigne and the fields that
// change: the instruction leaves the name / address lines (the lines below move up, no blank line between
// two filled ones) and the commentaire (the contacts stay). Plan: ~/.claude/plans/consignes-livraison.md.
//
//   node --import tsx src/scripts/consignes-livraison.ts            # before / after, writes nothing
//   node --import tsx src/scripts/consignes-livraison.ts --write    # one transaction
//
// With --write an address is skipped (and reported) when its consigne is already filled, or when any of
// its fields differs from `avant` (someone edited it since the reading). Idempotent.
import '../load-env.js'
import { mpsPg, closeMpsPg } from '../lib/mps-pg.js'

const CHAMPS = ['nom', 'adresse1', 'adresse2', 'adresse3', 'commentaire'] as const
type Champ = (typeof CHAMPS)[number]
type Valeurs = Record<Champ, string | null>

interface Reprise {
  id: number
  client: string
  avant: Valeurs
  /** Only the fields that change. */
  apres: Partial<Valeurs>
  consigne: string
}

const reprises: Reprise[] = [
  // ── Case A: the instruction sits in the name or an address line (printed today) ──
  {
    id: 104, client: 'SIGVARIS',
    avant: { nom: 'SIGVARIS', adresse1: 'Livraisons uniquement le matin de 7h30 à 12h30', adresse2: 'ZI SUD D ANDREZIEUX ', adresse3: 'RUE B THIMONNIER', commentaire: null },
    apres: { adresse1: 'ZI SUD D ANDREZIEUX ', adresse2: 'RUE B THIMONNIER', adresse3: null },
    consigne: 'Livraisons uniquement le matin de 7h30 à 12h30',
  },
  {
    id: 97, client: 'SIMONE PERELE',
    avant: { nom: 'SOCOLOIR ORLEANS', adresse1: 'ZAC DES FOULONS-1 RUE DES FOULONS', adresse2: 'CS 21902', adresse3: 'Réception uniquement le matin de 8h15 à 14h00', commentaire: 'Réception uniquement le matin de 8h15 à 14h00' },
    apres: { adresse3: null, commentaire: null },
    consigne: 'Réception uniquement le matin de 8h15 à 14h00',
  },
  {
    id: 1686, client: 'Q2i-Kododo',
    avant: { nom: 'THIEFFRY FRERES', adresse1: 'PAS DE SEMI REMORQUE - CAMION AVEC HAYON', adresse2: 'FERME ENTRE 12H00 ET 14H00 - 03.20.81.58.38', adresse3: '84 BOULEVARD MONTESQUIEU', commentaire: null },
    apres: { adresse1: '84 BOULEVARD MONTESQUIEU', adresse2: null, adresse3: null },
    consigne: 'Pas de semi-remorque, camion avec hayon. Fermé de 12h00 à 14h00. Tél 03.20.81.58.38',
  },
  {
    id: 113, client: 'VT PLASTICS',
    avant: { nom: 'VT PLASTICS - PAS DE LIVRAISON LE VENDREDI', adresse1: '9-13 ROUTE DU BASSIN N°5 ', adresse2: 'CE330', adresse3: 'Livraison sur rendez-vous au 06 42 55 92 85 ou 01 47 92 45 82', commentaire: 'LIVRAISONS\r\nDu lundi au jeudi : 8h00-11h45 / 13h30-15h00\r\nVendredi : pas de réception' },
    apres: { nom: 'VT PLASTICS', adresse3: null, commentaire: null },
    consigne: 'Livraison sur rendez-vous : 06 42 55 92 85 ou 01 47 92 45 82. Du lundi au jeudi 8h00–11h45 / 13h30–15h00. Pas de réception le vendredi',
  },
  {
    id: 452, client: 'SAS LA FABRIQUE',
    avant: { nom: 'SAS LA FABRIQUE - PORTEUR AVEC HAYON', adresse1: '8 rue Diderot', adresse2: "Appeler le 06.74.72.08.31 avant d'arriver", adresse3: null, commentaire: null },
    apres: { nom: 'SAS LA FABRIQUE', adresse2: null },
    consigne: "Porteur avec hayon. Appeler le 06.74.72.08.31 avant d'arriver",
  },
  {
    id: 1395, client: 'Gant Maille',
    avant: { nom: 'GANT MAILLE - LIVRER AVEC UN PORTEUR AVEC HAYON', adresse1: '26 rue René Caudron', adresse2: null, adresse3: null, commentaire: null },
    apres: { nom: 'GANT MAILLE' },
    consigne: 'Livrer avec un porteur avec hayon',
  },
  {
    id: 1433, client: 'Le slip Francais',
    avant: { nom: 'BONNE NOUVELLE', adresse1: '127 RUE CHARLES TILLON', adresse2: 'Contacter Antoine 1h avant livraison : 06 59 66 55 44', adresse3: '', commentaire: 'Bruno/Myriam\t\r\nbruno@bonne-nouvelle.paris 06.22.60.04.94\r\nnoemie : 07.67.22.80.68' },
    apres: { adresse2: null, adresse3: null },
    consigne: 'Contacter Antoine 1h avant livraison : 06 59 66 55 44',
  },
  {
    id: 1531, client: 'Le slip Francais',
    avant: { nom: 'HI PEACH', adresse1: '127 RUE CHARLES TILLON', adresse2: 'Contacter Antoine 1h avant livraison : 06 59 66 55 44', adresse3: '', commentaire: '' },
    apres: { adresse2: null, adresse3: null },
    consigne: 'Contacter Antoine 1h avant livraison : 06 59 66 55 44',
  },
  {
    id: 1669, client: 'Le slip Francais',
    avant: { nom: 'FIER(T)', adresse1: '127 rue Charles Tillon', adresse2: 'Contacter Antoine 1h avant livraison : 06 59 66 55 44', adresse3: '', commentaire: '' },
    apres: { adresse2: null, adresse3: null },
    consigne: 'Contacter Antoine 1h avant livraison : 06 59 66 55 44',
  },
  {
    id: 1460, client: 'Le slip Francais',
    avant: { nom: 'EZYLOG/EZYTAIL - SITE DE GRIGNY', adresse1: '9 RUE JEAN JACQUES ROUSSEAU', adresse2: 'Prise de rendez-vous avant livraison : sylvana.ruffine@ezytail.com', adresse3: 'Tél. : 01.89.40.09.00', commentaire: null },
    apres: { adresse2: null, adresse3: null },
    consigne: 'Prise de rendez-vous avant livraison : sylvana.ruffine@ezytail.com – 01.89.40.09.00',
  },
  {
    id: 1705, client: 'Le slip Francais',
    avant: { nom: 'LOGTEX', adresse1: '1 rue des lacs (entrée sud)', adresse2: 'Prendre RDV au 06.75.65.02.51 - M. Dorel', adresse3: null, commentaire: null },
    apres: { adresse2: null },
    consigne: 'Prendre RDV au 06.75.65.02.51 (M. Dorel)',
  },
  {
    id: 1501, client: 'Unicycle',
    avant: { nom: 'MONTAIGU GABRIEL', adresse1: '11 CHEMIN DE JOVIT', adresse2: 'SVP Appeler avant de livrer au : 0660205480', adresse3: null, commentaire: null },
    apres: { adresse2: null },
    consigne: 'Appeler avant de livrer : 06 60 20 54 80',
  },
  {
    id: 797, client: 'JVS TEXTILE',
    avant: { nom: 'JVS TEXTILES', adresse1: '41 bis Quai Vauban', adresse2: 'en centre ville livraison avant 11h', adresse3: null, commentaire: null },
    apres: { adresse2: null },
    consigne: 'En centre-ville : livraison avant 11h',
  },
  {
    id: 1503, client: 'Le slip Francais',
    avant: { nom: 'LE LAB PLUS (attention fermé le vendredi)', adresse1: '47 rue Ernest Renan', adresse2: 'myriam - 06.88.16.61.74 / Julie - 06.70.75.12.37', adresse3: '', commentaire: 'Myriam Mentfakh\r\n06.88.16.61.74' },
    apres: { nom: 'LE LAB PLUS', adresse2: null, adresse3: null },
    consigne: 'Fermé le vendredi. Myriam 06.88.16.61.74 / Julie 06.70.75.12.37',
  },
  {
    id: 1551, client: 'Le slip Francais',
    avant: { nom: 'ATELIERS L (attention : fermé le vendredi)', adresse1: '20 rue des entrepreneurs', adresse2: null, adresse3: null, commentaire: 'Christelle BOIS\r\n06.64.53.44.79\r\ncbois@ateliers-l.fr' },
    apres: { nom: 'ATELIERS L' },
    consigne: 'Fermé le vendredi',
  },
  {
    id: 1572, client: 'Le slip Francais',
    avant: { nom: 'Le point français (fermé le vendredi après-midi)', adresse1: '66 boulevard de la madeleine', adresse2: null, adresse3: null, commentaire: 'Hanaa Mahdad\r\ncontact@lepointfrancais.fr\r\n06.50.36.11.79\r\ndu lundi au jeudi : 8h à 16h45\r\nVendredi 8h à 12h00' },
    apres: { nom: 'Le point français', commentaire: 'Hanaa Mahdad\r\ncontact@lepointfrancais.fr\r\n06.50.36.11.79' },
    consigne: 'Du lundi au jeudi 8h–16h45, vendredi 8h–12h',
  },
  {
    id: 1161, client: 'Le teeshirt propre',
    avant: { nom: 'BAJAS INDUSTRIE - Fermé le vendredi après-mid', adresse1: '453 route de la Barbière', adresse2: null, adresse3: null, commentaire: '7h30 - 12h00\r\n13h30 - 17 h00\r\nsauf le vendredi : 7h30 - 12h00\r\n03.85.28.12.52' },
    apres: { nom: 'BAJAS INDUSTRIE', commentaire: null },
    consigne: '7h30–12h00 / 13h30–17h00, vendredi 7h30–12h00 seulement. Tél 03.85.28.12.52',
  },
  {
    id: 1481, client: 'Le slip Francais',
    avant: { nom: 'CHANTELLE', adresse1: '22 RUE ERNEST VALLE', adresse2: 'Anita Haineaux - 03.26.51.51.39', adresse3: '', commentaire: 'Anita HAINEAUX\r\nanita.haineaux@groupechantelle.com\r\n03.26.51.51.39\r\n7h30-12h00 / 13h00-17h00' },
    apres: { adresse2: null, adresse3: null, commentaire: 'Anita HAINEAUX\r\nanita.haineaux@groupechantelle.com\r\n03.26.51.51.39' },
    consigne: '7h30–12h00 / 13h00–17h00. Contact : Anita Haineaux 03.26.51.51.39',
  },
  {
    id: 1645, client: 'Ange-Lino Co, Ltd (HJM)',
    avant: { nom: 'ALIZAY - Contact : Ali - 06.11.44.20.05', adresse1: '85 PASSAGE DU CAIRE', adresse2: null, adresse3: null, commentaire: 'Contact : Ali - 06.11.44.20.05' },
    apres: { nom: 'ALIZAY', commentaire: null },
    consigne: 'Contact : Ali 06.11.44.20.05',
  },

  // ── Case B: the instruction sits only in the commentaire (never printed) ──
  {
    id: 149, client: 'ALM HALBOUT SAS',
    avant: { nom: 'DACHSER FRANCE', adresse1: 'POUR ALM HALBOUT', adresse2: 'EVELYNE MAGAND', adresse3: '12 RUE DE BAYONNE - EUROFRET', commentaire: "HORAIRES : 9h-12h/14h-17h30\r\ndemander Evelyne : 0388656457\r\nle chauffeur doit se présenter au bâtiment à droite de l entrée poids lourd" },
    apres: { commentaire: null },
    consigne: "Horaires 9h–12h / 14h–17h30. Demander Evelyne : 03 88 65 64 57. Le chauffeur doit se présenter au bâtiment à droite de l'entrée poids lourd",
  },
  {
    id: 849, client: 'Cocorico',
    avant: { nom: 'MOUMIA SARL', adresse1: '43 RUE ST AMAND', adresse2: null, adresse3: null, commentaire: "Horaires d'ouverture : 8h30 12h - 12h30 16h30\r\nTransport : Pas de PSL - Quartier pas facile d'accès\r\n" },
    apres: { commentaire: null },
    consigne: "Horaires 8h30–12h / 12h30–16h30. Pas de PSL, quartier difficile d'accès",
  },
  {
    id: 1021, client: 'Cocorico',
    avant: { nom: 'Société Anatole', adresse1: '1 avenue Louis Biériot', adresse2: 'Bâtiment:  A 25  ', adresse3: null, commentaire: 'Tel Rifat: 06 69 27 06 06\r\nTel Fabian : 06 50 00 69 74\r\nSi possible Porteur avec hayon et transpalette pour la livraison' },
    apres: { commentaire: 'Tel Rifat: 06 69 27 06 06\r\nTel Fabian : 06 50 00 69 74' },
    consigne: 'Si possible porteur avec hayon et transpalette',
  },
  {
    id: 1176, client: 'Cocorico',
    avant: { nom: 'LE LAB PLUS', adresse1: '12 CHEMIN DU MOULIN BASSET', adresse2: 'BAT 5 / ETAGE 1', adresse3: null, commentaire: "Ouvert de 9h à 18h\r\nLivraison Porteur avec Hayon\r\nATTENTION Les transporteurs ne font pas de livraison à l'étage" },
    apres: { commentaire: null },
    consigne: "Ouvert de 9h à 18h. Livraison porteur avec hayon. Les transporteurs ne livrent pas à l'étage",
  },
  {
    id: 988, client: 'JoliLab',
    avant: { nom: 'Joli Lab', adresse1: '31 rue de Cuire', adresse2: null, adresse3: null, commentaire: "ATTENTION RUE A SENS UNIQUE, Quartier difficile d'accès donc livraison VL 20m3" },
    apres: { commentaire: null },
    consigne: "Rue à sens unique, quartier difficile d'accès : livraison en VL 20 m³",
  },
  {
    id: 519, client: 'KotKot La Fabrique',
    avant: { nom: 'Société Arc-en-ciel ', adresse1: '6 bis rue du Collège', adresse2: null, adresse3: null, commentaire: 'sonner à la Porte + garage Bleu électrique' },
    apres: { commentaire: null },
    consigne: 'Sonner à la porte + garage bleu électrique',
  },
  {
    id: 92, client: 'C2TEC',
    avant: { nom: 'C2TEC Contrecollages', adresse1: '4 Allée du Développement (accès par la rue Salvador Allende)', adresse2: 'ZI Molina- La Chazotte', adresse3: null, commentaire: 'Ferme à 15h le vendredi' },
    apres: { adresse1: '4 Allée du Développement', commentaire: null },
    consigne: 'Accès par la rue Salvador Allende. Fermé à 15h le vendredi',
  },
  {
    id: 858, client: 'AGAPE',
    avant: { nom: 'C2TEC Contrecollages', adresse1: '4 Allée du Développement (accès par la rue Salvador Allende)', adresse2: 'ZI Molina- La Chazotte', adresse3: null, commentaire: null },
    apres: { adresse1: '4 Allée du Développement' },
    consigne: 'Accès par la rue Salvador Allende',
  },
  {
    id: 404, client: 'TONTON ET FILS',
    avant: { nom: 'EUROCOUPE LOT 14', adresse1: '43-45 RUE CHARLES DELESCLUZE', adresse2: null, adresse3: null, commentaire: 'DEMANDER JAMES AU 06 66 67 46 50' },
    apres: { commentaire: null },
    consigne: 'Demander James au 06 66 67 46 50',
  },
  {
    // Decision Vincent 2026-12-01: open Monday to Friday, « Magasin fermé le lundi » is dropped.
    id: 117, client: 'EMPREINTE',
    avant: { nom: 'EMPREINTE', adresse1: "5 RUE DE L'EAU BLANCHE", adresse2: 'ZI DE KERGONAN', adresse3: 'BATIMENT 1', commentaire: 'ouvert du lundi au vendredi de 7h45-12h30 et de 13h00-16h30\r\nMagasin fermé le lundi' },
    apres: { commentaire: null },
    consigne: 'Ouvert du lundi au vendredi, 7h45–12h30 / 13h00–16h30',
  },
  {
    id: 336, client: 'ICC',
    avant: { nom: 'ICC PROD SRL', adresse1: 'Strada Ioan Slavici Nr 1', adresse2: 'Suceava', adresse3: '', commentaire: "Nos horaires d'ouverture sont les suivants :\r\nDu lundi au jeudi de 7h45 à 12h00 et de 13h00 à 16h00\r\nLe vendredi de 7h45 à 12h00 - fermé l'après-midi." },
    apres: { commentaire: null },
    consigne: 'Du lundi au jeudi 7h45–12h00 / 13h00–16h00, vendredi 7h45–12h00',
  },
  {
    id: 338, client: 'ITHAC',
    avant: { nom: 'ITHAC', adresse1: '180 RUE CLEMENT ADER', adresse2: null, adresse3: null, commentaire: 'Horaires de livraison : 8h-16h30 du lundi au jeudi et de 8h-12h le vendredi' },
    apres: { commentaire: null },
    consigne: 'Livraison 8h–16h30 du lundi au jeudi, 8h–12h le vendredi',
  },
  {
    id: 496, client: 'La minette Lingerie',
    avant: { nom: 'SARL TCMV', adresse1: 'La minette Lingerie', adresse2: 'Mr CATTIAUX Teddy et Melle VICAUD Maëlla', adresse3: '25-27 avenue St Symphorien', commentaire: 'Livraison de 10h00 à 16h00' },
    apres: { commentaire: null },
    consigne: 'Livraison de 10h00 à 16h00',
  },
  {
    id: 1071, client: 'Sobo Concept',
    avant: { nom: 'APF Entreprise Alsace', adresse1: '1 route de Cor de chasse', adresse2: '03 90 40 07 32', adresse3: null, commentaire: 'Du lundi au vendredi 7h15 11h30 \r\nDu lundi au jeudi 12h30 à 15h30' },
    apres: { commentaire: null },
    consigne: 'Du lundi au vendredi 7h15–11h30, du lundi au jeudi 12h30–15h30',
  },
  {
    id: 356, client: 'TAD',
    avant: { nom: 'TAD', adresse1: 'ZI DES GUERINS', adresse2: 'BP 18', adresse3: null, commentaire: 'Horaires du magasin\r\n\r\ndu lundi au vendredi de 8h15 à 11h45 de 14h00 à 17h00' },
    apres: { commentaire: null },
    consigne: 'Du lundi au vendredi 8h15–11h45 / 14h00–17h00',
  },
  {
    id: 1700, client: 'Tricot Couture Service',
    avant: { nom: 'Tricot Couture service', adresse1: ' 17 Rue de Bavière', adresse2: null, adresse3: null, commentaire: 'Horaires de livraison :\r\n9h - 12h30 / 13h30 - 17h30 (14h30 en cas de canicule)' },
    apres: { commentaire: null },
    consigne: '9h–12h30 / 13h30–17h30 (14h30 en cas de canicule)',
  },
  {
    id: 1283, client: 'UPTRADE',
    avant: { nom: 'DSI', adresse1: '50 avenue de Gros BOis', adresse2: null, adresse3: null, commentaire: 'Du lundi au vendredi de 8h10 à 12h30\r\n Lala Depinois - herilalaina.depinois@dsi-ap.com - 06 75 73 98 89' },
    apres: { commentaire: 'Lala Depinois - herilalaina.depinois@dsi-ap.com - 06 75 73 98 89' },
    consigne: 'Du lundi au vendredi 8h10–12h30',
  },
  // Alizay: the contact becomes the carrier's consigne and leaves the commentaire (Vincent 2026-12-01).
  {
    id: 1623, client: 'Borali SAS',
    avant: { nom: 'B&S ', adresse1: '85 Passage du Caire', adresse2: null, adresse3: null, commentaire: 'Ali: 06 11 44 20 05' },
    apres: { commentaire: null },
    consigne: 'Contact : Ali 06 11 44 20 05',
  },
  {
    id: 1661, client: 'SAS LVJO',
    avant: { nom: 'ALIZAY', adresse1: '85 passage du Caire', adresse2: null, adresse3: null, commentaire: 'Contact / Ali 06 11 44 20 05' },
    apres: { commentaire: null },
    consigne: 'Contact : Ali 06 11 44 20 05',
  },
  {
    id: 1663, client: 'Douze Point Dix',
    avant: { nom: 'ALIZAY', adresse1: '85 passage du Caire', adresse2: null, adresse3: null, commentaire: 'Contact / Ali 06 11 44 20 05' },
    apres: { commentaire: null },
    consigne: 'Contact : Ali 06 11 44 20 05',
  },
]

// ── Self-checks of the table ──
{
  const ids = new Set<number>()
  for (const r of reprises) {
    if (ids.has(r.id)) throw new Error(`adresse ${r.id} en double dans la table`)
    ids.add(r.id)
    if (!r.consigne.trim()) throw new Error(`adresse ${r.id} : consigne vide`)
    const apres = { ...r.avant, ...r.apres }
    const lignes = [apres.adresse1, apres.adresse2, apres.adresse3].map((v) => (v ?? '').trim() !== '')
    if (lignes.some((plein, i) => !plein && lignes.slice(i + 1).some(Boolean))) {
      throw new Error(`adresse ${r.id} : ligne vide entre deux lignes remplies`)
    }
  }
}

const write = process.argv.includes('--write')
const sql = mpsPg()
console.log(write ? 'MODE ÉCRITURE' : 'Simulation (ajouter --write pour appliquer)')

const montre = (v: string | null) => (v === null ? '∅' : JSON.stringify(v))

type Ligne = Valeurs & { idadresse: number; consigne_livraison: string | null }

async function lire(tx: typeof sql, ids: number[], verrou: boolean): Promise<Map<number, Ligne>> {
  const rows = verrou
    ? await tx<Ligne[]>`
        SELECT idadresse, nom::text AS nom, adresse1::text AS adresse1, adresse2::text AS adresse2,
               adresse3::text AS adresse3, commentaire::text AS commentaire, consigne_livraison
          FROM adresse WHERE idadresse = ANY(${ids as any}::bigint[]) FOR UPDATE`
    : await tx<Ligne[]>`
        SELECT idadresse, nom::text AS nom, adresse1::text AS adresse1, adresse2::text AS adresse2,
               adresse3::text AS adresse3, commentaire::text AS commentaire, consigne_livraison
          FROM adresse WHERE idadresse = ANY(${ids as any}::bigint[])`
  return new Map(rows.map((r) => [Number(r.idadresse), r]))
}

/** Why this address must be left alone, or null when it can be written. */
function obstacle(r: Reprise, cur: Ligne | undefined): string | null {
  if (!cur) return 'adresse introuvable'
  if ((cur.consigne_livraison ?? '').trim() !== '') return `consigne déjà remplie : ${montre(cur.consigne_livraison)}`
  const modifies = CHAMPS.filter((c) => cur[c] !== r.avant[c])
  if (modifies.length) {
    return 'modifiée depuis la relecture : ' + modifies.map((c) => `${c} ${montre(r.avant[c])} → ${montre(cur[c])}`).join(', ')
  }
  return null
}

function afficher(r: Reprise, cur: Ligne | undefined, obs: string | null) {
  console.log(`\n── Adresse ${r.id} · ${r.client}${obs ? `  ⚠ IGNORÉE : ${obs}` : ''}`)
  for (const c of CHAMPS) {
    if (c in r.apres) console.log(`   ${c.padEnd(11)} ${montre(r.avant[c])}\n   ${''.padEnd(11)} → ${montre(r.apres[c] ?? null)}`)
    else console.log(`   ${c.padEnd(11)} ${montre(r.avant[c])}  (inchangé)`)
  }
  console.log(`   consigne    → ${montre(r.consigne)}`)
  void cur
}

const ids = reprises.map((r) => r.id)
let ecrites = 0
const ignorees: string[] = []

if (!write) {
  const courant = await lire(sql, ids, false)
  for (const r of reprises) {
    const obs = obstacle(r, courant.get(r.id))
    if (obs) ignorees.push(`${r.id} (${obs})`)
    afficher(r, courant.get(r.id), obs)
  }
} else {
  await sql.begin(async (t) => {
    const tx = t as unknown as typeof sql
    const courant = await lire(tx, ids, true)
    for (const r of reprises) {
      const obs = obstacle(r, courant.get(r.id))
      afficher(r, courant.get(r.id), obs)
      if (obs) { ignorees.push(`${r.id} (${obs})`); continue }
      const v = { ...r.avant, ...r.apres }
      await tx`
        UPDATE adresse
           SET nom = ${v.nom}, adresse1 = ${v.adresse1}, adresse2 = ${v.adresse2}, adresse3 = ${v.adresse3},
               commentaire = ${v.commentaire}, consigne_livraison = ${r.consigne}
         WHERE idadresse = ${r.id}`
      ecrites++
    }
  })
}

console.log(`\n${reprises.length} adresses dans la table.`)
if (write) console.log(`${ecrites} écrite${ecrites > 1 ? 's' : ''}.`)
else console.log(`${reprises.length - ignorees.length} seraient écrites.`)
if (ignorees.length) console.log(`Ignorées (${ignorees.length}) :\n  ` + ignorees.join('\n  '))
await closeMpsPg()
