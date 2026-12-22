// « Teinture à grouper » (feature mutualisation-cmd, Vincent 2026-12-22): once a client order is
// validated, the Info tab names the OTHER clients who already bought the fabric it is about to dye, so
// that Malterre invites them by e-mail to join: a heavier pass costs less per kilo at the dyer.
//
// A fixed rule, no AI. Measured on a year of orders (dyed lines under 15 rolls): 390 lines, 152 with a
// client to propose, of which only 45 were really dyed after the order (99 were served from stock) —
// about one a week. Hence the conditions, which keep the card rare:
//   • the line is validated, of a dyed fini with its coloris, and still BEFORE the dyer (a_lancer,
//     attente_fil, tricotage), and free finished rolls do not cover it (it would be served from stock);
//   • joining costs the invited client less than dyeing alone. A line already at the dyer's best price
//     (301 kg and more) counts too: it gains nothing itself, but it is the best pass for a small buyer;
//     The card then stays until the dyeing is launched and goes by itself, with no way to dismiss it
//     (Vincent 2026-12-22). A délai too tight to wait only shortens the answer date, and the line is not held;
//   • a client is proposed when it bought the same reference AND coloris in the last 18 months, usually
//     PLUS_PETITE_TEINTURE_KG or more (a 3-metre cut changes nothing to a pass), is not under contract
//     prices, has the article in its catalogue, has none already on order, and was not written to in the
//     last DELAI_ENTRE_SOLLICITATIONS_J days.
//
// Second level (Vincent 2026-12-22), a commercial offer and no longer common sense: the clients who buy
// the same fabric in OTHER coloris only, for whom the pass is a chance to have it in this colour for less.
// Shown apart, with its own mail. Its extra conditions:
//   • the coloris is a shared one (`colorisPartage`): a colour developed for one client, or that one client
//     alone has ever bought, is never offered to another. Measured on a year: two thirds of the cards
//     would have done so (Le slip français's colours to other brands);
//   • the dyeing costs the client BAISSE_MIN_AUTRE_COLORIS % less at least;
//   • it has no contract price on the reference, whatever the coloris, and no open order of it: the offer
//     would compete with what it has just ordered.
// Measured on a year, orders really dyed afterwards: 34 with the same coloris alone, 52 with this level.
//
// ⚠️ What the invited client reads never says that another client is ordering, nor who (some would guess):
// « nous préparons une teinture ». One mail per client, never two clients in one mail.
// ⚠️ The mail's example price (`exemplePrix`) gives back the DYEING saving only, on the client's own price for
// its usual quantity; the price of the line stays typed by hand. The grid's own bands also lower Malterre's MARGIN (50 % at
// one roll, 27 % at ten), about two thirds of the discount, so a grouped price is NOT the grid's price at
// the total weight.

import { mpsPg } from './mps-pg.js'
import { calcTarifRefFini } from './pricing-fini-tarif.js'
import { calcLignePriceClient } from './pricing-ligne-client.js'
import { pickTrancheIndex } from './roll-geometry.js'
import { kgTranche, prixTranche } from './tranche-poids.js'

export const HISTORIQUE_MOIS = 18
export const DELAI_ENTRE_SOLLICITATIONS_J = 60
/** kg of the client's usual order under which joining a dyeing brings nothing (half a roll) */
export const PLUS_PETITE_TEINTURE_KG = 10
/** working days left to answer: proposed, at least, at most */
export const REPONSE_PROPOSEE_J = 5
export const REPONSE_MIN_J = 3
export const REPONSE_MAX_J = 20

/** % off the dyer's price under which the fabric in another coloris is no opportunity */
export const BAISSE_MIN_AUTRE_COLORIS = 10

export interface BandeTeinture { quantite_mini: number; quantite_maxi: number; prix: number }

/** The first heavier band that costs less: from which weight, and how much is missing. Null when the
 *  dyer's price no longer falls. */
export function prochainPalier(bandes: readonly BandeTeinture[], kg: number): { a_partir_de: number; manque: number } | null {
  const prix = prixTranche(bandes, kg)
  if (!(prix > 0)) return null
  const suivante = bandes
    .filter((b) => Number(b.quantite_mini) > kgTranche(kg) && Number(b.prix) > 0 && Number(b.prix) < prix)
    .sort((a, b) => Number(a.quantite_mini) - Number(b.quantite_mini))[0]
  if (!suivante) return null
  const mini = Number(suivante.quantite_mini)
  return { a_partir_de: mini, manque: Math.ceil(mini - kg) }
}

/** What the dyer's price per kilo loses, in %, when `ajout` kg join `kg`. */
export function baisseTeinture(bandes: readonly BandeTeinture[], kg: number, ajout: number): number {
  const seul = prixTranche(bandes, kg)
  const groupe = prixTranche(bandes, kg + ajout)
  if (!(seul > 0) || !(groupe > 0) || groupe >= seul) return 0
  return Math.round((1 - groupe / seul) * 100)
}

export interface Achat {
  idclient: number
  idcolori: number
  idcommande: number
  /** YYYYMMDD */
  date: string
  quantite: number
  /** ligne_commande_client.unite: 3 = Ml, else kg */
  unite: number
}

export interface Candidat {
  idclient: number
  /** coloris of its last order */
  idcolori: number
  /** orders of the article over HISTORIQUE_MOIS */
  achats: number
  /** YYYYMMDD of the last one */
  dernier: string
  /** its usual quantity (median per order and coloris), in the unit of its last order */
  quantite: number
  unite: number
  kg: number
  /** % off the dyer's price per kilo for this client, against dyeing its quantity alone */
  baisse: number
  /** % off for the line it joins (0 when its band does not move) */
  baisse_ligne: number
}

function mediane(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

/** One entry per client: regulars (2 orders and more) first, then the latest buyer. Pure. */
export function candidatsDe(achats: readonly Achat[], p: { rendement: number; kgLigne: number; bandes: readonly BandeTeinture[] }): Candidat[] {
  const kgDe = (q: number, unite: number) => (unite === 3 ? (p.rendement > 0 ? q / p.rendement : 0) : q)
  const parClient = new Map<number, Achat[]>()
  for (const a of achats) parClient.set(a.idclient, [...(parClient.get(a.idclient) ?? []), a])
  const out: Candidat[] = []
  for (const [idclient, xs] of parClient) {
    // Several lines of one order in one coloris are one dyeing; two coloris are two.
    const parTeinture = new Map<string, number>()
    for (const a of xs) {
      const cle = `${a.idcommande}-${a.idcolori}`
      parTeinture.set(cle, (parTeinture.get(cle) ?? 0) + kgDe(a.quantite, a.unite))
    }
    const kg = mediane([...parTeinture.values()])
    if (kg < PLUS_PETITE_TEINTURE_KG) continue
    const dernier = xs.reduce((m, a) => (a.date > m.date ? a : m))
    out.push({
      idclient, idcolori: dernier.idcolori, achats: new Set(xs.map((a) => a.idcommande)).size, dernier: dernier.date, unite: dernier.unite, kg,
      quantite: Math.round(dernier.unite === 3 ? kg * p.rendement : kg),
      baisse: baisseTeinture(p.bandes, kg, p.kgLigne),
      baisse_ligne: baisseTeinture(p.bandes, p.kgLigne, kg),
    })
  }
  return out.filter((c) => c.baisse > 0).sort((a, b) => Number(b.achats >= 2) - Number(a.achats >= 2) || b.dernier.localeCompare(a.dernier))
}

/** The two levels of a line: who bought this coloris, then who bought the fabric in other coloris only.
 *  `partage` false (the colour belongs to one client) leaves the second one empty. Pure. */
export function deuxNiveaux(
  achats: readonly Achat[], idcolori: number, partage: boolean, p: { rendement: number; kgLigne: number; bandes: readonly BandeTeinture[] },
): { memeColoris: Candidat[]; autreColoris: Candidat[] } {
  const memes = achats.filter((a) => a.idcolori === idcolori)
  const connus = new Set(memes.map((a) => a.idclient))
  return {
    memeColoris: candidatsDe(memes, p),
    autreColoris: partage
      ? candidatsDe(achats.filter((a) => !connus.has(a.idclient)), p).filter((c) => c.baisse >= BAISSE_MIN_AUTRE_COLORIS)
      : [],
  }
}

const dateFr = (ymd: string) => `${ymd.slice(6, 8)}/${ymd.slice(4, 6)}/${ymd.slice(0, 4)}`

export interface ExemplePrix { quantite: number; unite: number; normal: number; groupe: number }

/** The normal unit price less what the dyeing costs less in the heavier pass, Malterre's margin in euros
 *  untouched. `teinteKg` = the dyeing the normal price holds (€/kg, dyer's uplift included), at `kg`.
 *  Null when the gain is under 2 %: nothing to show. Pure. */
export function prixGroupe(p: { normal: number; teinteKg: number; kg: number; kgLigne: number; bandes: readonly BandeTeinture[]; unite: number; rendement: number }): number | null {
  const seul = prixTranche(p.bandes, p.kg)
  const groupe = prixTranche(p.bandes, p.kg + p.kgLigne)
  if (!(seul > 0) || !(groupe > 0) || !(p.normal > 0)) return null
  const gainKg = p.teinteKg * (1 - groupe / seul)
  // Rounded up to the cent: never promise more than the saving.
  const prix = Math.ceil((p.normal - (p.unite === 3 ? gainKg / p.rendement : gainKg)) * 100 - 1e-6) / 100
  return prix > 0 && prix <= p.normal * 0.98 ? prix : null
}

/** The struck-through price must be one the client recognises: false when it last paid the article clearly
 *  less (5 %) for no more than about that quantity (a larger order is cheaper by the grid). Measured
 *  2026-12-22: 41 of 106 dyed lines were sold more than 5 % under the computed price. Pure. */
export function prixReconnu(normal: number, quantite: number, dernier: { quantite: number; prix: number } | null): boolean {
  return !dernier || dernier.quantite > quantite * 1.25 || dernier.prix >= normal * 0.95
}

const prixFr = (n: number) => n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const qteFr = (n: number) => n.toLocaleString('fr-FR').replace(/\s/g, ' ')

/** « au lieu de » carries the comparison alone: the text part of a mail has no strikethrough. */
const ligneExemple = (e: ExemplePrix) =>
  `Par exemple, pour ${qteFr(e.quantite)} ${e.unite === 3 ? 'mètres' : 'kg'} : **${prixFr(e.groupe)} € HT le ${e.unite === 3 ? 'mètre' : 'kilo'}** au lieu de ~~${prixFr(e.normal)} €~~.\n\n`

/** The invitation, edited in the dialog before it leaves. Never another client, never « another order ». */
export function mailInvitation(p: { article: string; dernier: string; reponseLe: string; exemple?: ExemplePrix | null }): { subject: string; body: string } {
  return {
    subject: `Teinture de ${p.article} - ETS Malterre`,
    body:
      `Bonjour,\n\n` +
      `Nous préparons une teinture de ${p.article}, un article que vous nous avez déjà commandé (dernière commande le ${dateFr(p.dernier)}).\n\n` +
      `Si vous en avez besoin prochainement, vous pouvez y joindre votre commande : teindre une plus grande quantité en une seule fois coûte moins cher, et nous vous en ferions bénéficier sur votre prix.\n\n` +
      (p.exemple ? ligneExemple(p.exemple) : '') +
      `**Il nous suffit de connaître la quantité souhaitée avant le ${dateFr(p.reponseLe)}.** ${p.exemple ? 'Nous vous confirmerons le prix et le délai.' : 'Nous vous répondrons avec un prix et un délai.'} Passé cette date, la teinture sera lancée.\n\n` +
      `Nous restons à votre disposition pour toute information complémentaire.\n\n` +
      `Cordialement,`,
  }
}

/** The offer to a client who buys the fabric in other coloris: an opportunity on this colour. It never says
 *  « rejoignez notre teinture », nor speaks of its usual purchases, nor of another client. */
export function mailOccasion(p: { article: string; reponseLe: string; exemple?: ExemplePrix | null }): { subject: string; body: string } {
  return {
    subject: `Une occasion sur ${p.article} - ETS Malterre`,
    body:
      `Bonjour,\n\n` +
      `Nous avons une occasion à vous proposer : ${p.article}, à prix réduit. Cette matière passe bientôt en teinture dans cette couleur, et la teindre en plus grande quantité coûte moins cher : nous vous en ferions bénéficier.\n\n` +
      (p.exemple ? ligneExemple(p.exemple) : '') +
      `**Si cette couleur vous tente, il nous suffit de connaître la quantité souhaitée avant le ${dateFr(p.reponseLe)}.** ${p.exemple ? 'Nous vous confirmerons le prix et le délai.' : 'Nous vous répondrons avec un prix et un délai.'} Passé cette date, la teinture sera lancée.\n\n` +
      `Nous restons à votre disposition pour toute information complémentaire.\n\n` +
      `Cordialement,`,
  }
}

// ── Facts (I/O) ─────────────────────────────────────────────

export interface ArticleTeint { idref: number; idcolori: number; rendement: number; bandes: BandeTeinture[] }

/** The dyed fini × coloris with the bands of its dye, on the company's own copy of MATEL's tariff (sst 0,
 *  the one the sale grid reads). Null for a wash-only fini, an archived one, a coloris without a dye. */
export async function articleTeint(idref: number, idcolori: number): Promise<ArticleTeint | null> {
  const sql = mpsPg()
  const [f] = await sql<{ rendement: number | null; idteinture: number | null }[]>`
    SELECT f.rendement::float8 AS rendement, c.idteinture
      FROM ref_fini f JOIN ref_fini_colori c ON c.idref_fini = f.idref_fini
     WHERE f.idref_fini = ${idref} AND c.idref_fini_colori = ${idcolori}
       AND COALESCE(f.avec_teinture, 0) <> 0 AND COALESCE(f.archive, 0) = 0`
  if (!f || !(Number(f.rendement) > 0) || !(Number(f.idteinture) > 0)) return null
  const bandes = await sql<BandeTeinture[]>`
    SELECT quantite_mini, quantite_maxi, prix::float8 AS prix FROM tranche_tarif_ennoblissement
     WHERE idsous_traitant = 0 AND idteinture = ${Number(f.idteinture)}`
  return { idref, idcolori, rendement: Number(f.rendement), bandes: [...bandes] }
}

/** Orders of the reference, every coloris, by the other ETM clients over HISTORIQUE_MOIS (active clients, no donation). */
export async function achatsArticle(idref: number, saufClient: number): Promise<Achat[]> {
  const rows = await mpsPg()<{ idclient: number; idcolori: number; idcommande: number; d: string; q: number; u: number }[]>`
    SELECT c.idclient, l.idcolori, c.idcommande_client AS idcommande, to_char(c.date_commande, 'YYYYMMDD') AS d,
           l.quantite::float8 AS q, l.unite AS u
      FROM ligne_commande_client l
      JOIN commande_client c ON c.idcommande_client = l.idcommande_client
      JOIN client k ON k.idclient = c.idclient
     WHERE l.type = 2 AND l.idreference = ${idref} AND l.idcolori > 0 AND l.quantite > 0
       AND c.idsociete = 1 AND c.idclient <> ${saufClient} AND COALESCE(c.donation, 0) = 0
       AND c.date_commande >= current_date - make_interval(months => ${HISTORIQUE_MOIS})
       AND COALESCE(k.archive, 0) = 0 AND COALESCE(k.bloque, 0) = 0 AND COALESCE(k.client_interne, 0) = 0`
  return rows.map((r) => ({ idclient: Number(r.idclient), idcolori: Number(r.idcolori), idcommande: Number(r.idcommande), date: r.d, quantite: Number(r.q), unite: Number(r.u) }))
}

/** The coloris may be offered to any client: one of the Malterre range (« 0806 Noir Malterre »), or bought
 *  by two clients at least and never developed for one of them (an étude coloris). */
export async function colorisPartage(idcolori: number): Promise<boolean> {
  const [r] = await mpsPg()<{ malterre: boolean; etude: boolean; acheteurs: number }[]>`
    SELECT COALESCE(r.reference, '') ILIKE '%malterre%' AS malterre,
           EXISTS (SELECT 1 FROM etude_col e WHERE e.idref_fini_colori = r.idref_fini_colori AND e.idclient > 0) AS etude,
           (SELECT count(DISTINCT c.idclient)::int FROM ligne_commande_client l
              JOIN commande_client c ON c.idcommande_client = l.idcommande_client
             WHERE l.type = 2 AND l.idreference = r.idref_fini AND l.idcolori = r.idref_fini_colori AND c.idsociete = 1) AS acheteurs
      FROM ref_fini_colori r WHERE r.idref_fini_colori = ${idcolori}`
  return !!r && (r.malterre || (!r.etude && r.acheteurs >= 2))
}

export interface TarifReference { contrat: boolean; coefficient: boolean }

/** How each client buys the reference, all its coloris together; a client that no longer has it in its
 *  catalogue is absent. (`resolveLigneTarifMode` reads one coloris, which these clients do not have.) */
export async function tarifsReference(idref: number, clients: readonly number[]): Promise<Map<number, TarifReference>> {
  if (clients.length === 0) return new Map()
  const rows = await mpsPg().unsafe<{ idclient: number; contrat: boolean; coefficient: boolean }[]>(
    `SELECT d.idclient, bool_or(COALESCE(r.contrat, 0) = 1) AS contrat,
            bool_or(EXISTS (SELECT 1 FROM tranche_tarifaire t WHERE t.idref_client_colori = r.idref_client_colori
                              AND COALESCE(t.idcontrat_tarif, 0) = 0 AND t.coefficient > 0)) AS coefficient
       FROM designation_client d JOIN ref_client_colori r ON r.iddesignation_client = d.iddesignation_client
      WHERE d.idref_fini = $1 AND d.idclient = ANY($2::bigint[])
        AND COALESCE(d.archive, 0) = 0 AND COALESCE(r.archive, 0) = 0
      GROUP BY d.idclient`, [idref, clients as any])
  return new Map(rows.map((r) => [Number(r.idclient), { contrat: r.contrat, coefficient: r.coefficient }]))
}

export interface LigneOuverte { id: number; idclient: number; idcolori: number; quantite: number; unite: number }

/** The reference's lines, every coloris, on those clients' open orders: the caller drops the clients still waiting for one. */
export async function lignesOuvertes(idref: number, clients: readonly number[]): Promise<LigneOuverte[]> {
  if (clients.length === 0) return []
  const rows = await mpsPg().unsafe<{ id: number; idclient: number; idcolori: number; q: number; u: number }[]>(
    `SELECT l.idligne_commande_client AS id, c.idclient, l.idcolori, l.quantite::float8 AS q, l.unite AS u
       FROM ligne_commande_client l JOIN commande_client c ON c.idcommande_client = l.idcommande_client
      WHERE l.type = 2 AND l.idreference = $1 AND c.idsociete = 1
        AND COALESCE(c.est_soldee, 0) = 0 AND c.idclient = ANY($2::bigint[])`, [idref, clients as any])
  return rows.map((r) => ({ id: Number(r.id), idclient: Number(r.idclient), idcolori: Number(r.idcolori), quantite: Number(r.q), unite: Number(r.u) }))
}

/** Free first-choice validated finished rolls of the article: what the line could be served from. */
export async function finiLibre(idref: number, idcolori: number): Promise<{ metrage: number; poids: number }> {
  const [r] = await mpsPg()<{ m: number; p: number }[]>`
    SELECT COALESCE(sum(metrage), 0)::float8 AS m, COALESCE(sum(poids), 0)::float8 AS p FROM stock_fini
     WHERE idref_fini = ${idref} AND idcoloris = ${idcolori} AND idetat_stock_fini = 3
       AND COALESCE(idligne_expedition, 0) = 0 AND COALESCE(idligne_commande_client, 0) = 0
       AND COALESCE(idcommande_donation, 0) = 0 AND COALESCE(don, 0) = 0 AND COALESCE(second_choix, 0) = 0`
  return { metrage: Number(r?.m) || 0, poids: Number(r?.p) || 0 }
}

/** The mail's example: what the client pays today for its usual quantity (its own tarif), and in the pass.
 *  Null (no example in the mail) under contract, or when it really pays less than the computed price.
 *  `autreColoris`: it never bought this one, so its last price of the fabric is read in any coloris. */
export async function exemplePrix(p: { idclient: number; idref: number; idcolori: number; quantite: number; unite: number; kgLigne: number; autreColoris: boolean }): Promise<ExemplePrix | null> {
  const [art, tarif, prix, [dernier]] = await Promise.all([
    articleTeint(p.idref, p.idcolori),
    calcTarifRefFini(p.idref, p.idcolori),
    calcLignePriceClient({ type: 2, IDreference: p.idref, IDcolori: p.idcolori, quantite: p.quantite, unite: p.unite, IDclient: p.idclient }),
    mpsPg()<{ quantite: number; prix: number }[]>`
      SELECT l.quantite::float8 AS quantite, l.prix::float8 AS prix
        FROM ligne_commande_client l JOIN commande_client c ON c.idcommande_client = l.idcommande_client
       WHERE c.idclient = ${p.idclient} AND c.idsociete = 1 AND COALESCE(c.donation, 0) = 0
         AND l.type = 2 AND l.idreference = ${p.idref} AND (${p.autreColoris} OR l.idcolori = ${p.idcolori}) AND l.unite = ${p.unite} AND l.prix > 0
         AND l.quantite <= ${p.quantite * 1.25}
       ORDER BY c.date_commande DESC, l.idligne_commande_client DESC LIMIT 1`,
  ])
  const tranche = tarif.tranches[pickTrancheIndex(prix.nRolls)]
  if (!art || !tranche || prix.prix == null || prix.blocked || prix.tarif_mode === 'contrat') return null
  if (!prixReconnu(prix.prix, p.quantite, dernier ?? null)) return null
  const groupe = prixGroupe({
    normal: prix.prix, teinteKg: tranche.moTeinte, kg: tranche.poids_ref, kgLigne: p.kgLigne, bandes: art.bandes, unite: p.unite, rendement: art.rendement,
  })
  return groupe == null ? null : { quantite: p.quantite, unite: p.unite, normal: prix.prix, groupe }
}

// ── What was done (teinture_groupee, append-only) ───────────

export interface Invitation {
  idligne: number
  idclient: number
  /** ISO */
  le: string
  par: string | null
  /** YYYYMMDD */
  reponse_le: string
  /** an order of the article the client passed since (its N°): it answered yes */
  commande: number | null
}

export async function invitationsLignes(ligneIds: readonly number[]): Promise<Invitation[]> {
  if (ligneIds.length === 0) return []
  const rows = await mpsPg().unsafe<{ idligne: number; idclient: number; le: Date; par: string | null; r: string; commande: number | null }[]>(
    `SELECT t.idligne_commande_client AS idligne, t.idclient, t.le, t.par, to_char(t.reponse_le, 'YYYYMMDD') AS r,
            (SELECT max(c.numero) FROM commande_client c JOIN ligne_commande_client l ON l.idcommande_client = c.idcommande_client
              WHERE c.idclient = t.idclient AND c.idsociete = 1 AND c.date_commande >= t.le::date
                AND l.type = 2 AND l.idreference = o.idreference AND l.idcolori = o.idcolori) AS commande
       FROM teinture_groupee t JOIN ligne_commande_client o ON o.idligne_commande_client = t.idligne_commande_client
      WHERE t.idligne_commande_client = ANY($1::bigint[]) ORDER BY t.le, t.id`, [ligneIds as any])
  return rows.map((r) => ({
    idligne: Number(r.idligne), idclient: Number(r.idclient), le: new Date(r.le).toISOString(), par: r.par,
    reponse_le: r.r, commande: r.commande == null ? null : Number(r.commande),
  }))
}

/** Clients written to in the last DELAI_ENTRE_SOLLICITATIONS_J days, whatever the line. */
export async function clientsSollicites(clients: readonly number[]): Promise<Set<number>> {
  if (clients.length === 0) return new Set()
  const rows = await mpsPg().unsafe<{ idclient: number }[]>(
    `SELECT DISTINCT idclient FROM teinture_groupee
      WHERE idclient = ANY($1::bigint[]) AND le > now() - make_interval(days => $2)`,
    [clients as any, DELAI_ENTRE_SOLLICITATIONS_J])
  return new Set(rows.map((r) => Number(r.idclient)))
}

export async function noterInvitation(p: { ligneId: number; idclient: number; reponseLe: string; adresses: string[]; parId: number; par: string | null }): Promise<void> {
  await mpsPg()`
    INSERT INTO teinture_groupee (idligne_commande_client, idclient, reponse_le, adresses, par_id, par)
    VALUES (${p.ligneId}, ${p.idclient}, to_date(${p.reponseLe}, 'YYYYMMDD'), ${p.adresses.join(', ')}, ${p.parId}, ${p.par})`
}
