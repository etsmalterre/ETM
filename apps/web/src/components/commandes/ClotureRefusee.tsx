import { AlertCircle, CheckCircle2, Loader2, PackageX, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { RollTable, type RollTableColumn } from '@/components/stock/RollTable'
import { EtatPill } from '@/lib/etat-stock-fini'
import { fmtNum } from '@/lib/format'

// A client order is not closed while pieces in stock are still reserved to it (LIVA #1433, API
// lib/cloture-commande-client.ts). The API refuses « Clôturer » with the pieces; this dialog shows
// them and offers the one way through that needs no other screen: release them, then close. What it
// sends back is the list it showed, so a piece reserved in between refuses again with the new list.

/** A piece in stock still reserved to a line of the order (API `PieceReservee`). */
export interface PieceReservee {
  forme: 'fini' | 'ecru'
  id: number
  numero: string
  lot: string
  article: string
  poids: number
  metrage: number
  lieu: string
  etat: string | null
  en_teinture: boolean
}

/** The API's 409 on « Clôturer ». */
export interface RefusCloture {
  error: 'pieces_en_stock_reservees'
  message: string
  pieces: PieceReservee[]
}

export const estRefusCloture = (corps: unknown): corps is RefusCloture =>
  !!corps && typeof corps === 'object' && (corps as { error?: unknown }).error === 'pieces_en_stock_reservees'
  && Array.isArray((corps as { pieces?: unknown }).pieces)

/** What « Libérer et clôturer » sends back: the pieces the dialog showed. */
export const piecesALiberer = (refus: RefusCloture) => ({
  fini: refus.pieces.filter((p) => p.forme === 'fini').map((p) => p.id),
  ecru: refus.pieces.filter((p) => p.forme === 'ecru').map((p) => p.id),
})

const ARTICLE: RollTableColumn<PieceReservee> = { key: 'article', header: 'Article', cell: (p) => p.article }
const LIEU: RollTableColumn<PieceReservee> = { key: 'lieu', header: 'Lieu', cell: (p) => p.lieu }

export function ClotureRefuseeDialog({ refus, numero, client, isPending, error, onCancel, onConfirm }: {
  /** null = closed. */
  refus: RefusCloture | null
  numero: string | number | null | undefined
  client: string | null | undefined
  isPending: boolean
  /** Why « Libérer et clôturer » itself failed. */
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const pieces = refus?.pieces ?? []
  const fini = pieces.filter((p) => p.forme === 'fini')
  const ecru = pieces.filter((p) => p.forme === 'ecru')
  const ml = fini.reduce((s, p) => s + (Number(p.metrage) || 0), 0)
  const kg = ecru.reduce((s, p) => s + (Number(p.poids) || 0), 0)
  const total = [
    fini.length > 0 && `${fini.length} fini${fini.length > 1 ? 's' : ''} · ${fmtNum(ml, 1)} Ml`,
    ecru.length > 0 && `${ecru.length} tombé${ecru.length > 1 ? 's' : ''} de métier · ${fmtNum(kg, 1)} kg`,
  ].filter(Boolean).join('  ·  ')

  return (
    <Dialog open={refus !== null} onOpenChange={(o) => { if (!o && !isPending) onCancel() }}>
      <DialogContent className="max-w-3xl p-0 border-0 bg-primary overflow-hidden max-h-[90dvh] flex flex-col">
        <div className="flex-shrink-0 flex items-center gap-2.5 border-b-2 border-gold bg-primary px-4 py-2.5 rounded-t-lg">
          <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center shadow-sm bg-gold text-gold-foreground">
            <CheckCircle2 className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground">Clôturer la commande N° {numero ?? ''}</h2>
            {!!client && <p className="text-xs text-white/70 truncate">{client}</p>}
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 text-white/80 hover:bg-white/15 hover:text-white" title="Fermer" onClick={onCancel} disabled={isPending}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto bg-zinc-100 p-4 space-y-3 scrollbar-transparent">
          <div className="rounded-lg border-l-4 border-l-destructive/60 border border-border/60 bg-card p-3 shadow-sm flex items-start gap-3">
            <div className="h-10 w-10 rounded-md flex items-center justify-center flex-shrink-0 bg-destructive/10">
              <PackageX className="h-5 w-5 text-destructive/70" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-red-600">{refus?.message}</p>
              <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">{total}</p>
            </div>
          </div>

          {fini.length > 0 && (
            <RollTable<PieceReservee>
              rolls={fini}
              kind="fini"
              leadingColumns={[ARTICLE]}
              columns={[LIEU]}
              etat={(p) => <EtatPill libelle={p.etat} />}
            />
          )}
          {ecru.length > 0 && (
            <RollTable<PieceReservee>
              rolls={ecru}
              kind="ecru"
              leadingColumns={[ARTICLE]}
              columns={[LIEU]}
              numeroExtra={(p) => p.en_teinture
                ? <span title="Sur une commande d'ennoblissement : libérée, elle sera teinte pour le stock" className="cursor-help rounded-full border border-sky-500/25 bg-sky-500/10 px-1.5 py-0 text-[10px] font-medium text-sky-700">en teinture</span>
                : null}
            />
          )}
        </div>

        <div className="flex-shrink-0 flex items-center gap-3 border-t border-border/60 bg-zinc-200 px-4 py-3 rounded-b-lg">
          {!!error && (
            <div className="flex items-center gap-2 text-sm text-destructive min-w-0">
              <AlertCircle className="h-4 w-4 flex-shrink-0" /><span className="truncate" title={error}>{error}</span>
            </div>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button variant="outline" onClick={onCancel} disabled={isPending}>Annuler</Button>
            <Button onClick={onConfirm} disabled={isPending || pieces.length === 0}
              title="Les pièces retournent au stock libre, puis la commande est clôturée">
              {isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />}
              Libérer et clôturer
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
