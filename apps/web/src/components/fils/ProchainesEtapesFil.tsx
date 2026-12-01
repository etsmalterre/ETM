// Fils › Commandes « Prochaines étapes » (Vincent 2026-12-01): where a yarn order stands while
// its yarn is awaited, drawn like Sous-traitants › Commandes' card — the délai owed by the
// supplier (working days since the bon against the 3 it gets), then the delivery (one segment
// per working day from the demand to the earliest date). Facts and colours are the API's
// (lib/delai-fil.ts), never recomputed here; the relances are mails of the header's mail button.
import { FileWarning, Hourglass, Truck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatHfsqlDate } from '@/lib/dates'

export interface QuestionDelaiFil {
  demandeLe: string
  joursDepuis: number
  joursAccordes: number
  relance: string
  aRelancer: boolean
  derniereRelance: string | null
  lignes: number
}

export interface LivraisonFil {
  date: string
  joursTotal: number
  joursEcoules: number
  joursRestants: number
  depassee: boolean
  relanceeAujourdhui: boolean
  derniereRelance: string | null
  lignes: number
}

export interface EtapeCommandeFil {
  delai: QuestionDelaiFil | null
  livraison: LivraisonFil | null
  lignesPressees: number
}

/** What « Attente doc » asks of the supplier (API lib/documents-fil.ts). */
export interface DocumentsFil {
  certificats: number
  facture: boolean
  factureAJoindre: boolean
  joursDepuisReception: number
  aDemanderDes: string
  derniereDemande: string | null
  relance: string
  aDemander: boolean
  joursDepuisDemande: number | null
  joursAccordes: number
}

/** Red only (Vincent 2026-12-01). */
type Niveau = 'rouge' | null

const date = (iso: string) => formatHfsqlDate(iso.replace(/-/g, ''))
const pl = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`
const TEINTE: Record<Exclude<Niveau, null>, { barre: string; chiffre: string; texte: string }> = {
  rouge: { barre: 'bg-red-500', chiffre: 'text-red-600', texte: 'text-red-700 font-medium' },
}

/** The step's title row: icon tile, title + subtitle, the figure on the right. */
function Entete({ icon, titre, sousTitre, chiffre, legende, niveau }: {
  icon: React.ReactNode; titre: string; sousTitre: string; chiffre?: string; legende?: string; niveau: Niveau
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="h-10 w-10 flex-shrink-0 rounded-lg flex items-center justify-center bg-zinc-100">{icon}</div>
      <div className="min-w-0 flex-1">
        <p className="text-base font-semibold leading-snug">{titre}</p>
        <p className="text-xs text-muted-foreground">{sousTitre}</p>
      </div>
      {chiffre && (
        <div className="flex-shrink-0 text-right">
          <p className={cn('text-2xl font-bold tabular-nums leading-none', niveau ? TEINTE[niveau].chiffre : 'text-foreground')}>{chiffre}</p>
          {legende && <p className="text-[11px] text-muted-foreground mt-0.5">{legende}</p>}
        </div>
      )}
    </div>
  )
}

/** One segment per working day; the days behind us coloured (sky, or the alert's colour). */
function Segments({ total, ecoules, niveau, titre }: { total: number; ecoules: number; niveau: Niveau; titre: [string, string] }) {
  if (total <= 0) return null
  return (
    <div className={cn('mt-3 flex', total > 40 ? 'gap-px' : total > 15 ? 'gap-0.5' : 'gap-1')}>
      {Array.from({ length: total }, (_, i) => (
        <div
          key={i}
          title={i < ecoules ? titre[0] : titre[1]}
          className={cn('h-2 flex-1 rounded-full', i < ecoules ? (niveau ? TEINTE[niveau].barre : 'bg-sky-500') : 'bg-zinc-200')}
        />
      ))}
    </div>
  )
}

function AttenteDelai({ q, multi }: { q: QuestionDelaiFil; multi: boolean }) {
  const niveau: Niveau = q.aRelancer ? 'rouge' : null
  const retard = q.joursDepuis - q.joursAccordes
  return (
    <div>
      <Entete
        icon={<Hourglass className="h-5 w-5 text-amber-600" />}
        titre="Attente délai"
        sousTitre={`Demandé le ${date(q.demandeLe)}${multi ? ` · ${pl(q.lignes, 'ligne', 'lignes')} sans date` : ''}`}
        chiffre={`${q.joursDepuis} j`} legende={`sur ${q.joursAccordes} j ouvrés`} niveau={niveau}
      />
      <Segments total={q.joursAccordes} ecoules={Math.min(q.joursDepuis, q.joursAccordes)} niveau={niveau} titre={['Chez le fournisseur', 'À venir']} />
      <p className={cn('mt-1.5 text-xs', niveau ? TEINTE[niveau].texte : 'text-muted-foreground')}>
        {q.aRelancer
          ? `Relancer le fournisseur${retard > 0 ? ` : ${retard} j de retard` : ''}`
          : `Relance le ${date(q.relance)}${q.derniereRelance ? ` · relancé le ${date(q.derniereRelance)}` : ''}`}
      </p>
    </div>
  )
}

function Livraison({ l, multi }: { l: LivraisonFil; multi: boolean }) {
  const niveau: Niveau = l.depassee && !l.relanceeAujourdhui ? 'rouge' : null
  return (
    <div>
      <Entete
        icon={<Truck className={cn('h-5 w-5', l.depassee ? 'text-red-600' : 'text-primary')} />}
        titre="Livraison attendue"
        sousTitre={`Prévue le ${date(l.date)}${multi ? ` · ${pl(l.lignes, 'ligne', 'lignes')}` : ''}`}
        chiffre={l.joursRestants >= 0 ? `J-${l.joursRestants}` : `+${-l.joursRestants} j`}
        legende={l.joursRestants >= 0 ? 'jours ouvrés' : 'de retard'}
        niveau={niveau}
      />
      <Segments total={l.joursTotal} ecoules={l.joursEcoules} niveau={niveau} titre={['Chez le fournisseur', 'À venir']} />
      <p className={cn('mt-1.5 text-xs', niveau ? TEINTE[niveau].texte : 'text-muted-foreground')}>
        {!l.depassee
          ? `Fournisseur ${l.joursEcoules} j sur ${l.joursTotal}`
          : l.relanceeAujourdhui ? 'Relancé aujourd’hui : nouvelle date attendue'
          : `Date dépassée : relancer le fournisseur pour une nouvelle date${l.derniereRelance ? ` · relancé le ${date(l.derniereRelance)}` : ''}`}
      </p>
    </div>
  )
}

/** « Attente doc »: what the supplier still owes us, and the clock of our request (10 working
 *  days between two). The invoice is ours to attach for its first 15 days (amber). */
function Documents({ d }: { d: DocumentsFil }) {
  const demande = d.certificats > 0 || d.facture
  const niveau: Niveau = d.aDemander ? 'rouge' : null
  const manque = [
    d.certificats > 0 && `certificat GOTS (${pl(d.certificats, 'lot', 'lots')})`,
    (d.facture || d.factureAJoindre) && 'facture',
  ].filter(Boolean).join(' · ')
  const attente = d.joursDepuisDemande !== null && demande
  return (
    <div>
      <Entete
        icon={<FileWarning className="h-5 w-5 text-amber-600" />}
        titre="Attente doc"
        sousTitre={`Manque : ${manque}`}
        chiffre={attente ? `${d.joursDepuisDemande} j` : undefined}
        legende={attente ? `sur ${d.joursAccordes} j ouvrés` : undefined}
        niveau={niveau}
      />
      {attente && <Segments total={d.joursAccordes} ecoules={Math.min(d.joursDepuisDemande!, d.joursAccordes)} niveau={niveau} titre={['Chez le fournisseur', 'À venir']} />}
      <div className="mt-1.5 space-y-0.5 text-xs">
        {demande && (
          <p className={niveau === 'rouge' ? TEINTE.rouge.texte : 'text-muted-foreground'}>
            {d.aDemander
              ? (d.derniereDemande ? `Relancer le fournisseur · demandé le ${date(d.derniereDemande)}` : 'Demander les documents au fournisseur')
              : d.derniereDemande ? `Demandé le ${date(d.derniereDemande)} · relance le ${date(d.relance)}` : `À demander le ${date(d.relance)}`}
          </p>
        )}
        {d.factureAJoindre && (
          <p className="text-muted-foreground">
            Facture à joindre · reçu il y a {d.joursDepuisReception} j{!demande ? `, à demander au fournisseur le ${date(d.aDemanderDes)}` : ''}
          </p>
        )}
      </div>
    </div>
  )
}

/** « Prochaines étapes » on top of the Info tab: the yarn awaited, then the documents. */
export function ProchainesEtapesFil({ etape, documents }: { etape: EtapeCommandeFil | null | undefined; documents?: DocumentsFil | null }) {
  if (documents) {
    const niveau: Niveau = documents.aDemander ? 'rouge' : null
    return (
      <section className="space-y-1.5">
        <h3 className="text-[10px] font-semibold uppercase tracking-wide text-primary/70 px-0.5">Prochaines étapes</h3>
        <div className={cn(
          'rounded-xl border bg-card shadow-sm p-4 border-l-4',
          niveau === 'rouge' ? 'border-l-red-500' : 'border-l-border',
        )}>
          <Documents d={documents} />
        </div>
      </section>
    )
  }
  if (!etape) return null
  const { delai, livraison, lignesPressees } = etape
  // A date asked through an urgency awaiting its answer: the line card carries its clock.
  const pressee = !delai && lignesPressees > 0
  if (!delai && !livraison && !pressee) return null
  const multi = !!delai && !!livraison
  const niveau: Niveau = delai?.aRelancer || (livraison?.depassee && !livraison.relanceeAujourdhui) ? 'rouge'
    : null
  return (
    <section className="space-y-1.5">
      <h3 className="text-[10px] font-semibold uppercase tracking-wide text-primary/70 px-0.5">Prochaines étapes</h3>
      <div className={cn(
        'rounded-xl border bg-card shadow-sm p-4 border-l-4',
        niveau === 'rouge' ? 'border-l-red-500' : 'border-l-border',
      )}>
        {delai && <AttenteDelai q={delai} multi={multi} />}
        {pressee && (
          <Entete
            icon={<Hourglass className="h-5 w-5 text-amber-600" />} titre="Attente délai"
            sousTitre="Délai demandé en urgence au fournisseur" niveau={null}
          />
        )}
        {livraison && (
          <div className={cn((delai || pressee) && 'mt-3 pt-3 border-t border-border/60')}>
            <Livraison l={livraison} multi={multi || livraison.lignes > 1} />
          </div>
        )}
      </div>
    </section>
  )
}
