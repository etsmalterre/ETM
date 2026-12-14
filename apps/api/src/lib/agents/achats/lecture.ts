// Agent « Achats divers »: the pure half of the reading. The prompt and the
// strict JSON schema the model fills from one mail of a merchant (order
// confirmed, shipped, out for delivery, delivered, late, cancelled), the
// normalisation of its answer, and the CODE's checks (doctrine § 0: « le
// modèle lit, le code vérifie »). No I/O here (tests: lecture.test.ts).
//
// The model only reads: the merchant, the order number, what was bought, the
// step the mail announces and its dates, each as written, with the passage
// that says the step cited word for word. It has the right not to know
// (`certain: false` + why). The code then decides:
//   rien    the mail announces no step of a purchase (an advert, a review
//           request, an invoice alone): nothing to record, no point;
//   aide    a doubt, the model's or the code's (citation not in the mail,
//           order number not in the mail, no way to tell which purchase,
//           a date out of range): Tricobot asks;
//   saisie  none: he would record it and archive the mail.

export const ACHAT_PROMPT_V1 = `Tu es Tricobot, l'assistant d'ETS Malterre. Tu lis UN mail reçu d'un marchand ou d'un transporteur au sujet d'un achat que nous avons passé (Amazon, Cdiscount, LDLC, Manutan, un site marchand…), et tu en recopies ce qu'il dit de cet achat. Une personne suivra ensuite l'achat dans ETM sans rouvrir le mail.

type : l'étape que CE mail annonce.
- "commande" : la commande est enregistrée ou confirmée (confirmation de commande, paiement accepté).
- "expedition" : le colis est expédié, remis au transporteur.
- "livraison_en_cours" : le colis est en cours de livraison aujourd'hui même, ou disponible en point relais ou en consigne. Un colis annoncé pour demain ou pour un jour à venir est encore "expedition", avec sa livraison_prevue.
- "livre" : le colis a été livré ou retiré.
- "retard" : la livraison est retardée ou sa date change, sans autre étape.
- "annulation" : la commande ou un article est annulé, ou remboursé.
- "autre" : le mail n'annonce aucune étape d'un achat (publicité, recommandation, demande d'avis, facture seule, question du vendeur, mot de passe, newsletter).

marchand : le nom du marchand chez qui la commande a été passée, court, tel qu'on le dit ("Amazon", "LDLC", "Manutan"). Pour une vente par un vendeur tiers sur une place de marché, la place de marché. Si le mail vient d'un transporteur qui ne nomme pas le marchand, "".
numero_commande : le numéro de commande tel qu'écrit dans le mail (Amazon : "404-1234567-1234567"), "" s'il n'y en a pas. Jamais le numéro de suivi du colis ni un numéro de facture.
articles : ce qui a été acheté, une entrée par article nommé dans le mail : designation (le nom du produit, raccourci à l'essentiel, 80 caractères au plus) et quantite (null si elle n'est pas écrite). Liste vide si le mail ne nomme aucun article.
montant_total : le total payé de la commande, s'il est écrit (nombre décimal avec un point), sinon null.
date_evenement : le jour de l'étape annoncée (jour de la commande, de l'expédition, de la livraison), au format AAAA-MM-JJ, null s'il n'est pas écrit. « Aujourd'hui » ou « hier » se calculent depuis la date du mail, donnée en tête.
livraison_prevue : le jour de livraison annoncé, au format AAAA-MM-JJ ; pour une fourchette, son dernier jour ; null si aucun.
transporteur : le transporteur nommé (Colissimo, Chronopost, DPD, UPS, Amazon Logistics…), "" sinon.
numero_suivi : le numéro de suivi du colis tel qu'écrit, "" sinon.
citation : le passage du mail qui annonce l'étape, recopié mot pour mot, une phrase au plus. "" pour "autre".

Le droit de ne pas savoir : si tu n'es pas sûr de l'étape, du marchand ou de la commande concernée (mail ambigu, plusieurs commandes, texte tronqué), mets certain à false et dis pourquoi dans doute, en une phrase courte adressée à la personne en la tutoyant. Sinon certain à true et doute "".
Ne devine rien : une valeur qui n'est pas écrite reste vide ou null. Réponds uniquement avec le JSON, "raison" d'abord : une phrase courte qui dit ce que tu as compris du mail.`

export const TYPES_MAIL = ['commande', 'expedition', 'livraison_en_cours', 'livre', 'retard', 'annulation', 'autre'] as const
export type TypeMail = (typeof TYPES_MAIL)[number]

const texteOuNull = { type: ['string', 'null'] } as const

export const ACHAT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    raison: { type: 'string' },
    type: { type: 'string', enum: TYPES_MAIL },
    marchand: { type: 'string' },
    numero_commande: { type: 'string' },
    articles: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { designation: { type: 'string' }, quantite: { type: ['number', 'null'] } },
        required: ['designation', 'quantite'],
      },
    },
    montant_total: { type: ['number', 'null'] },
    date_evenement: texteOuNull,
    livraison_prevue: texteOuNull,
    transporteur: { type: 'string' },
    numero_suivi: { type: 'string' },
    citation: { type: 'string' },
    certain: { type: 'boolean' },
    doute: { type: 'string' },
  },
  required: [
    'raison', 'type', 'marchand', 'numero_commande', 'articles', 'montant_total', 'date_evenement', 'livraison_prevue',
    'transporteur', 'numero_suivi', 'citation', 'certain', 'doute',
  ],
} as const

/** What Tricobot read in one mail, normalised. Stored on the run and on the point. */
export interface LectureAchat {
  raison: string
  type: TypeMail
  marchand: string
  numeroCommande: string
  articles: Array<{ designation: string; quantite: number | null }>
  montant: number | null
  /** 'YYYY-MM-DD', null when not written or unreadable. */
  dateEvenement: string | null
  livraisonPrevue: string | null
  transporteur: string
  suivi: string
  citation: string
  certain: boolean
  doute: string
}

const texte = (v: unknown, max = 200): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** 'YYYY-MM-DD' of a real calendar day, else null. */
export function jourValide(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? m[0] : null
}

const nombre = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The model's answer in the stored shape; anything malformed reads as empty. Pure. */
export function normaliserLecture(data: unknown): LectureAchat {
  const d = (data ?? {}) as Record<string, unknown>
  const type = TYPES_MAIL.includes(d.type as TypeMail) ? (d.type as TypeMail) : 'autre'
  const articles = (Array.isArray(d.articles) ? d.articles : [])
    .map((a) => {
      const x = (a ?? {}) as Record<string, unknown>
      const q = nombre(x.quantite)
      return { designation: texte(x.designation, 120), quantite: q !== null && q > 0 ? q : null }
    })
    .filter((a) => a.designation)
    .slice(0, 30)
  const montant = nombre(d.montant_total)
  return {
    raison: texte(d.raison, 400),
    type,
    marchand: texte(d.marchand, 80),
    numeroCommande: texte(d.numero_commande, 80),
    articles,
    montant: montant !== null && montant >= 0 ? Math.round(montant * 100) / 100 : null,
    dateEvenement: jourValide(d.date_evenement),
    livraisonPrevue: jourValide(d.livraison_prevue),
    transporteur: texte(d.transporteur, 80),
    suivi: texte(d.numero_suivi, 80),
    citation: texte(d.citation, 400),
    certain: d.certain !== false,
    doute: texte(d.doute, 400),
  }
}

// ── The code's checks ────────────────────────────────────

/** Letters and digits only, lowercase, accents folded: how a passage is looked up in the mail. */
export const aplati = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '')

/** A delivery promised further than this is not believed without a person. */
const LIVRAISON_MAX_JOURS = 180
/** A step dated further back than this before the mail is not believed either. */
const EVENEMENT_MAX_JOURS = 60

const joursEntre = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000)

export type DecisionAchat = 'saisie' | 'aide' | 'rien'

export interface Verdict {
  decision: DecisionAchat
  /** Why he asks, one sentence each, said to the person (« tu »). Empty for a saisie. */
  doutes: string[]
}

/** What the code makes of a reading (doctrine § 0). `corps`: the mail's subject
 *  and text as the model read them; `jourMail`: the day Gmail received it
 *  ('YYYY-MM-DD'). Whether the purchase is known is checked apart
 *  (`doutesRapprochement`), since it needs the stored purchases. Pure. */
export function verifier(l: LectureAchat, corps: string, jourMail: string): Verdict {
  if (l.type === 'autre') return { decision: 'rien', doutes: [] }
  const doutes: string[] = []
  const plat = aplati(corps)
  if (!l.certain) doutes.push(l.doute || 'Je ne suis pas sûr de ce que ce mail annonce.')
  if (!l.citation || !plat.includes(aplati(l.citation))) doutes.push('Je ne retrouve pas dans le mail la phrase sur laquelle je m’appuie.')
  if (l.numeroCommande && !plat.includes(aplati(l.numeroCommande))) doutes.push(`Je ne retrouve pas le numéro de commande « ${l.numeroCommande} » dans le mail.`)
  if (l.suivi && !plat.includes(aplati(l.suivi))) doutes.push(`Je ne retrouve pas le numéro de suivi « ${l.suivi} » dans le mail.`)
  if (l.dateEvenement) {
    const ecart = joursEntre(l.dateEvenement, jourMail)
    if (ecart < -1) doutes.push(`La date que je lis (${jourFr(l.dateEvenement)}) est après celle du mail.`)
    else if (ecart > EVENEMENT_MAX_JOURS) doutes.push(`La date que je lis (${jourFr(l.dateEvenement)}) est bien avant celle du mail.`)
  }
  if (l.livraisonPrevue) {
    const dans = joursEntre(jourMail, l.livraisonPrevue)
    if (dans > LIVRAISON_MAX_JOURS) doutes.push(`La livraison annoncée (${jourFr(l.livraisonPrevue)}) est très lointaine.`)
    else if (dans < -EVENEMENT_MAX_JOURS) doutes.push(`La livraison annoncée (${jourFr(l.livraisonPrevue)}) est bien avant le mail.`)
  }
  return { decision: doutes.length ? 'aide' : 'saisie', doutes }
}

// ── Wording (what Tricobot says, in Gmail and in ETM) ────

/** '2026-12-13' → '13/12/2026'. */
export const jourFr = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

/** What was bought, in a few words: the articles, else the order, else the merchant's parcel. */
export function designationDe(l: Pick<LectureAchat, 'articles' | 'numeroCommande' | 'marchand'>): string {
  if (l.articles.length) {
    const noms = l.articles.map((a) => (a.quantite && a.quantite > 1 ? `${a.quantite} × ${a.designation}` : a.designation))
    const tete = noms.slice(0, 2).join(', ')
    return noms.length > 2 ? `${tete} et ${noms.length - 2} autre${noms.length > 3 ? 's' : ''}` : tete
  }
  return ''
}

const ETAPE_DITE: Record<Exclude<TypeMail, 'autre'>, string> = {
  commande: 'commandé',
  expedition: 'expédié',
  livraison_en_cours: 'en cours de livraison',
  livre: 'livré',
  retard: 'en retard',
  annulation: 'annulé',
}

/** The steps that happened on the mail's day when the mail gives no date (« votre colis a été expédié »). */
const DATEE_PAR_LE_MAIL: ReadonlySet<TypeMail> = new Set(['commande', 'expedition', 'livre', 'annulation'])

/** What was bought, as a title: the articles the mail names, else the purchase already
 *  followed, else the order or the merchant. Pure. */
export function objetLecture(l: LectureAchat, designationConnue = ''): string {
  return designationDe(l) || designationConnue || (l.numeroCommande ? `Commande ${l.numeroCommande}` : l.marchand ? `Achat ${l.marchand}` : 'Achat')
}

/** The ONE piece of information he took from the mail, as he says it over the mail in Gmail
 *  (Vincent 2026-12-14: « faut faire simple, faut juste dire l'information que Tricobot a
 *  extrait de cet email »): « Livraison prévue le 26/11/2026 », « Livré le 14/12/2026 ». No
 *  merchant, no order number, no amount: the mail is right behind him. '' for a mail that
 *  announces nothing. `jourMail`: as in `phraseLecture`. Pure. */
export function informationLecture(l: LectureAchat, jourMail: string | null = null): string {
  if (l.type === 'autre') return ''
  const jour = l.dateEvenement ?? (DATEE_PAR_LE_MAIL.has(l.type) ? jourMail : null)
  const le = jour ? ` le ${jourFr(jour)}` : ''
  const prevue = l.livraisonPrevue ? `prévue le ${jourFr(l.livraisonPrevue)}` : ''
  switch (l.type) {
    case 'commande': return prevue ? `Livraison ${prevue}` : `Commande passée${le}`
    case 'expedition': return prevue ? `Expédié, livraison ${prevue}` : `Expédié${le}`
    case 'livraison_en_cours': return prevue ? `En cours de livraison, ${prevue}` : 'En cours de livraison'
    case 'livre': return `Livré${le}`
    case 'retard': return prevue ? `Livraison retardée, ${prevue}` : 'Livraison retardée'
    case 'annulation': return `Commande annulée${le}`
  }
}

/** « Switch POE : expédié le 13/12/2026 », the one line Tricobot says of a mail.
 *  `jourMail` ('YYYY-MM-DD'): the day the mail came, said when it dates the step itself. Pure. */
export function phraseLecture(l: LectureAchat, designationConnue = '', jourMail: string | null = null): string {
  if (l.type === 'autre') return 'Ce mail n’annonce aucune étape d’un achat.'
  const quoi = objetLecture(l, designationConnue)
  const etape = ETAPE_DITE[l.type]
  const jour = l.dateEvenement ?? (DATEE_PAR_LE_MAIL.has(l.type) ? jourMail : null)
  const le = jour ? ` le ${jourFr(jour)}` : ''
  let phrase = `${quoi} : ${etape}${le}`
  if (l.livraisonPrevue && l.type !== 'livre' && l.type !== 'annulation') phrase += `, livraison prévue le ${jourFr(l.livraisonPrevue)}`
  return phrase
}
