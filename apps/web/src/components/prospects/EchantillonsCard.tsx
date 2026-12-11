// « Échantillons » of a prospect request: the samples sent to the prospect,
// each envoi a list of finished references (with an optional coloris and a
// free precision) plus a free « À joindre aussi ». An envoi waits in Expe
// « À faire partir » until a transport carries it; from then on it is
// read-only here and its shipping facts come back from Expe.
// API: /prospects/:id/echantillons (routes/prospects.ts, lib/expe-echantillons.ts).

import { useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Package, Plus, Pencil, Trash2, Loader2, AlertCircle, X, Truck, Paperclip, ChevronDown, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { PopoverSelect, SearchableCombobox } from '@/components/ui/popover-select'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { cn } from '@/lib/utils'
import { apiFetch } from '@/lib/api'

// ── Types ──────────────────────────────────────────────

interface LigneEchantillon {
  id: number
  idref_fini: number
  reference: string
  designation: string
  /** 0 = no coloris asked. */
  idref_fini_colori: number
  coloris: string
  precision: string
}

interface EnvoiEchantillons {
  id: number
  idprospect: number
  /** 'YYYY-MM-DD HH:MM:SS' */
  cree_le: string
  cree_par: string
  a_joindre: string
  lignes: LigneEchantillon[]
  /** The Expe transport carrying it; null = waiting in Expe « À faire partir ». */
  idenvoi: number | null
  idtransporteur: number
  transporteur: string
  numero_suivi: string
  /** 'YYYY-MM-DD' */
  parti_le: string | null
  livre_le: string | null
}

/** Row of GET /references-fini (FinisReferences' list, same cache key). */
interface RefFiniRow {
  IDref_fini: number
  reference: string
  designation: string
}

/** The part of GET /references-fini/:id read here. */
interface RefFiniColoris {
  IDref_fini: number
  /** 'dye': ids are ref_fini_colori; 'wash': colori_ecru, not storable here. */
  coloris_mode: 'dye' | 'wash'
  coloris: { id: number; reference: string | null }[]
}

interface LigneForm {
  key: number
  idref_fini: number
  idref_fini_colori: number
  precision: string
}

// ── Helpers ────────────────────────────────────────────

/** Password managers stay off these fields (ETM's inputs carry the stamps from their first render). */
const NO_AUTOFILL = { autoComplete: 'off', 'data-form-type': 'other', 'data-lpignore': 'true', 'data-1p-ignore': 'true' } as const

const inputClass = 'w-full h-9 px-2.5 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring'

/** 'YYYY-MM-DD…' to 'jj/mm/aaaa'. */
function fmtJour(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}

/** The API's French reason of a 4xx, else a generic line. */
function messageErreur(err: unknown): string {
  const body = (err as { body?: { message?: unknown } } | null)?.body
  if (body && typeof body.message === 'string' && body.message.trim()) return body.message
  return 'Une erreur est survenue, réessayez.'
}

let nextKey = 1
function ligneVide(): LigneForm {
  return { key: nextKey++, idref_fini: 0, idref_fini_colori: 0, precision: '' }
}

// ── Card ───────────────────────────────────────────────

export function EchantillonsCard({
  idprospect, canEdit, isEditing,
}: {
  idprospect: number
  canEdit: boolean
  /** The page's edit mode: the card's gestures wait until it is left. */
  isEditing: boolean
}) {
  const queryClient = useQueryClient()
  const { data, isLoading, error } = useQuery<{ envois: EnvoiEchantillons[] }>({
    queryKey: ['prospect-echantillons', idprospect],
    queryFn: () => apiFetch(`/prospects/${idprospect}/echantillons`),
  })
  const envois = data?.envois ?? []

  // undefined = closed, null = new envoi, else the envoi edited.
  const [edite, setEdite] = useState<EnvoiEchantillons | null | undefined>(undefined)
  const [aSupprimer, setASupprimer] = useState<EnvoiEchantillons | null>(null)

  const invalider = () => {
    queryClient.invalidateQueries({ queryKey: ['prospect-echantillons', idprospect] })
    // The API may have written the prospect's carrier / tracking fields.
    queryClient.invalidateQueries({ queryKey: ['prospect', idprospect] })
    queryClient.invalidateQueries({ queryKey: ['prospects'] })
  }

  const deleteMut = useMutation({
    mutationFn: (eid: number) => apiFetch(`/prospects/${idprospect}/echantillons/${eid}`, { method: 'DELETE' }),
    onSuccess: () => { invalider(); setASupprimer(null) },
  })

  const peutEcrire = canEdit && !isEditing

  return (
    <div className="rounded-xl border bg-card shadow-sm p-4">
      <div className="flex items-center gap-2 mb-3">
        <Package className="h-4 w-4 text-accent" />
        <h3 className="text-sm font-semibold">Échantillons</h3>
        {peutEcrire && (
          <Button variant="outline" size="sm" className="ml-auto h-7" onClick={() => setEdite(null)}>
            <Plus className="h-3.5 w-3.5 mr-1" />Envoyer des échantillons
          </Button>
        )}
      </div>

      {isLoading && <div className="flex items-center justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-accent" /></div>}
      {!!error && (
        <div className="flex items-center gap-1.5 py-2 text-xs text-destructive"><AlertCircle className="h-3.5 w-3.5" /><span>Erreur de chargement</span></div>
      )}
      {!isLoading && !error && envois.length === 0 && (
        <p className="text-sm text-muted-foreground italic">Aucun envoi d'échantillons</p>
      )}

      {envois.length > 0 && (
        <div className="space-y-2">
          {envois.map((e) => (
            <EnvoiItem
              key={e.id}
              envoi={e}
              peutEcrire={peutEcrire}
              onModifier={() => setEdite(e)}
              onSupprimer={() => { deleteMut.reset(); setASupprimer(e) }}
            />
          ))}
        </div>
      )}

      {edite !== undefined && (
        <EnvoiEchantillonsDialog
          idprospect={idprospect}
          envoi={edite}
          onClose={() => setEdite(undefined)}
          onSaved={() => { invalider(); setEdite(undefined) }}
        />
      )}

      <ConfirmDialog
        open={aSupprimer !== null}
        title="Supprimer l'envoi d'échantillons"
        description="L'envoi quitte « À faire partir » d'Expe. Cette action est irréversible."
        confirmLabel="Supprimer"
        isPending={deleteMut.isPending}
        error={deleteMut.error ? messageErreur(deleteMut.error) : null}
        onCancel={() => setASupprimer(null)}
        onConfirm={() => { if (aSupprimer) deleteMut.mutate(aSupprimer.id) }}
      />
    </div>
  )
}

function EnvoiItem({
  envoi, peutEcrire, onModifier, onSupprimer,
}: {
  envoi: EnvoiEchantillons
  peutEcrire: boolean
  onModifier: () => void
  onSupprimer: () => void
}) {
  const libre = envoi.idenvoi === null
  const livre = !!envoi.livre_le
  // Only the envoi still to ship stays open: the ones gone are history.
  const [ouvert, setOuvert] = useState(libre)

  const jour = fmtJour(envoi.cree_le)
  const heure = /[ T](\d{2}):(\d{2})/.exec(envoi.cree_le)
  const auteur = envoi.cree_par.trim()
  const sousTitre = [heure ? `${heure[1]}:${heure[2]}` : '', auteur].filter(Boolean).join(' · ')
  const parti = [
    envoi.parti_le ? `Parti le ${fmtJour(envoi.parti_le)}` : '',
    envoi.transporteur.trim(),
    envoi.numero_suivi.trim() ? `N° ${envoi.numero_suivi.trim()}` : '',
  ].filter(Boolean).join(' · ')

  const avecColoris = envoi.lignes.some((l) => l.coloris.trim())
  const avecPrecision = envoi.lignes.some((l) => l.precision.trim())
  const nb = envoi.lignes.length

  const Icone = livre ? CheckCircle2 : libre ? Package : Truck
  const ton = livre
    ? { edge: 'border-l-green-500/60', box: 'bg-green-500/10', icon: 'text-green-600' }
    : libre
      ? { edge: 'border-l-primary/50', box: 'bg-primary/10', icon: 'text-primary' }
      : { edge: 'border-l-border', box: 'bg-muted', icon: 'text-muted-foreground' }

  return (
    <div className={cn('group rounded-lg border-l-4 border border-border/60 bg-zinc-100/80', ton.edge)}>
      {/* Header: the envoi's identity, its Expe state, its gestures. A click folds it. */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={ouvert}
        onClick={() => setOuvert((o) => !o)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOuvert((o) => !o) } }}
        className="flex items-center gap-2.5 p-3 cursor-pointer select-none"
      >
        <div className={cn('h-8 w-8 rounded-md flex items-center justify-center flex-shrink-0', ton.box)}>
          <Icone className={cn('h-4 w-4', ton.icon)} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold truncate">
            Envoi du {jour}
            <span className="ml-2 font-normal text-muted-foreground">
              {nb} référence{nb > 1 ? 's' : ''}
            </span>
          </p>
          <p className="text-[11px] text-muted-foreground truncate">{sousTitre}</p>
        </div>
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium flex-shrink-0',
            livre
              ? 'border-green-200 bg-green-50 text-green-700'
              : libre
                ? 'border-primary/20 bg-primary/10 text-primary'
                : 'border-zinc-200 bg-white text-zinc-700',
          )}
        >
          <Truck className="h-2.5 w-2.5" />
          {livre ? `Livré le ${fmtJour(envoi.livre_le)}` : libre ? 'À faire partir (Expe)' : `Transport N° ${envoi.idenvoi}`}
        </span>
        {libre && peutEcrire && (
          <div className="flex items-center gap-0.5 flex-shrink-0">
            <Button
              variant="ghost" size="icon" className="h-7 w-7" title="Modifier"
              onClick={(e) => { e.stopPropagation(); onModifier() }}
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost" size="icon" className="h-7 w-7 text-destructive hover:text-destructive" title="Supprimer"
              onClick={(e) => { e.stopPropagation(); onSupprimer() }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
        <ChevronDown className={cn('h-4 w-4 text-muted-foreground flex-shrink-0 transition-transform', ouvert && 'rotate-180')} />
      </div>

      {ouvert && (
        <div className="px-3 pb-3 space-y-2">
          {nb > 0 && (
            <div className="rounded-md border border-border/60 bg-card overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-zinc-200/60 border-b border-border/60">
                  <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-1.5 text-left font-semibold w-24">Réf.</th>
                    <th className="px-3 py-1.5 text-left font-semibold">Désignation</th>
                    {avecColoris && <th className="px-3 py-1.5 text-left font-semibold">Coloris</th>}
                    {avecPrecision && <th className="px-3 py-1.5 text-left font-semibold">Précision</th>}
                  </tr>
                </thead>
                <tbody>
                  {envoi.lignes.map((l) => (
                    <tr key={l.id} className="border-b border-border/40 last:border-b-0 align-baseline">
                      <td className="px-3 py-1.5 font-semibold tabular-nums whitespace-nowrap">{l.reference}</td>
                      <td className="px-3 py-1.5 text-muted-foreground">{l.designation.trim() || '—'}</td>
                      {avecColoris && <td className="px-3 py-1.5">{l.coloris.trim() || <span className="text-muted-foreground">—</span>}</td>}
                      {avecPrecision && <td className="px-3 py-1.5 text-muted-foreground italic">{l.precision.trim()}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {envoi.a_joindre.trim() && (
            <div className="flex items-start gap-1.5">
              <Paperclip className="h-3.5 w-3.5 text-muted-foreground/60 flex-shrink-0 mt-0.5" />
              <p className="text-xs text-muted-foreground whitespace-pre-line">
                <span className="font-medium text-foreground">À joindre aussi : </span>{envoi.a_joindre.trim()}
              </p>
            </div>
          )}

          {!libre && (
            <div className="space-y-0.5 text-[11px] text-muted-foreground">
              {parti && <p>{parti}</p>}
              {peutEcrire && <p className="italic">Dans le transport N° {envoi.idenvoi} d'Expe : défaites-le dans Expe pour modifier l'envoi.</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Dialog: compose / edit an envoi ─────────────────────

function EnvoiEchantillonsDialog({
  idprospect, envoi, onClose, onSaved,
}: {
  idprospect: number
  /** null = a new envoi. */
  envoi: EnvoiEchantillons | null
  onClose: () => void
  onSaved: () => void
}) {
  const [lignes, setLignes] = useState<LigneForm[]>(() =>
    envoi && envoi.lignes.length > 0
      ? envoi.lignes.map((l) => ({ key: nextKey++, idref_fini: l.idref_fini, idref_fini_colori: l.idref_fini_colori, precision: l.precision }))
      : [ligneVide()],
  )
  const [aJoindre, setAJoindre] = useState(envoi?.a_joindre ?? '')

  const { data: refs, isLoading: refsLoading } = useQuery<RefFiniRow[]>({
    queryKey: ['refs-fini', false],
    queryFn: () => apiFetch('/references-fini?archived=0'),
    staleTime: 5 * 60_000,
  })

  const saveMut = useMutation({
    mutationFn: () => {
      const body = {
        lignes: lignes
          .filter((l) => l.idref_fini > 0)
          .map((l) => ({ idref_fini: l.idref_fini, idref_fini_colori: l.idref_fini_colori, precision: l.precision.trim() })),
        a_joindre: aJoindre.trim(),
      }
      return envoi
        ? apiFetch(`/prospects/${idprospect}/echantillons/${envoi.id}`, { method: 'PUT', body: JSON.stringify(body) })
        : apiFetch(`/prospects/${idprospect}/echantillons`, { method: 'POST', body: JSON.stringify(body) })
    },
    onSuccess: onSaved,
  })

  const maj = (key: number, patch: Partial<LigneForm>) =>
    setLignes((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  const vide = lignes.every((l) => l.idref_fini === 0) && !aJoindre.trim()

  // A line added lands at the bottom of a list that may scroll: bring it into view.
  const listeRef = useRef<HTMLDivElement>(null)
  const nbLignes = useRef(lignes.length)
  useEffect(() => {
    if (lignes.length > nbLignes.current) {
      const el = listeRef.current
      if (el) el.scrollTop = el.scrollHeight
    }
    nbLignes.current = lignes.length
  }, [lignes.length])

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      {/* Capped to the screen: only the lines scroll, the title and the buttons stay (#1463). */}
      <DialogContent className="max-w-3xl max-h-[90dvh] flex flex-col" onClose={onClose}>
        <DialogHeader className="flex-shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Package className="h-5 w-5 text-accent" />
            {envoi ? "Modifier l'envoi d'échantillons" : 'Envoyer des échantillons'}
          </DialogTitle>
        </DialogHeader>

        <div className="mt-4 flex-shrink-0 grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_28px] gap-2 px-1 text-xs font-medium text-muted-foreground">
          <span>Référence</span><span>Coloris</span><span>Précision</span><span />
        </div>

        {/* px-1 keeps the focus rings clear of the scroll clip. */}
        <div ref={listeRef} className="mt-2 flex-1 min-h-0 overflow-y-auto scrollbar-transparent px-1 pb-1 space-y-4">
          <div className="space-y-2">
            {lignes.map((l) => (
              <div key={l.key} className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_28px] gap-2 items-center">
                <SearchableCombobox<RefFiniRow>
                  options={refs ?? []}
                  value={l.idref_fini}
                  onChange={(id) => maj(l.key, { idref_fini: id, idref_fini_colori: 0 })}
                  getId={(r) => r.IDref_fini}
                  getPrimary={(r) => r.reference}
                  getSecondary={(r) => r.designation}
                  loading={refsLoading}
                  placeholder="Rechercher une référence"
                />
                <ColorisSelect
                  idref_fini={l.idref_fini}
                  value={l.idref_fini_colori}
                  onChange={(id) => maj(l.key, { idref_fini_colori: id })}
                />
                <input
                  value={l.precision}
                  onChange={(e) => maj(l.key, { precision: e.target.value })}
                  placeholder="Que B, si possible en blanc…"
                  className={inputClass}
                  {...NO_AUTOFILL}
                />
                <Button
                  variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  title="Retirer la ligne"
                  disabled={lignes.length === 1 && l.idref_fini === 0 && !l.precision}
                  onClick={() => setLignes((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [ligneVide()]))}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setLignes((ls) => [...ls, ligneVide()])}
              className="w-full text-muted-foreground hover:text-accent hover:bg-accent/5 border border-dashed border-border/60 hover:border-accent/40"
            >
              <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter une référence
            </Button>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">À joindre aussi</label>
            <textarea
              value={aJoindre}
              onChange={(e) => setAJoindre(e.target.value)}
              rows={3}
              placeholder="Cols, bande, fiche tarif…"
              className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
              {...NO_AUTOFILL}
            />
          </div>
        </div>

        {saveMut.isError && (
          <div className="mt-3 flex-shrink-0 flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5" /><span>{messageErreur(saveMut.error)}</span>
          </div>
        )}

        <DialogFooter className="mt-4 flex-shrink-0">
          <Button variant="outline" onClick={onClose}>Annuler</Button>
          <Button onClick={() => saveMut.mutate()} disabled={vide || saveMut.isPending}>
            {saveMut.isPending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The coloris of a finished reference, read from its detail. Only the dyed
 *  ones (ref_fini_colori) can be named: a washed ref's coloris are colori_ecru
 *  rows, which an envoi does not store. */
function ColorisSelect({
  idref_fini, value, onChange,
}: {
  idref_fini: number
  value: number
  onChange: (id: number) => void
}) {
  const { data, isLoading } = useQuery<RefFiniColoris>({
    queryKey: ['ref-fini', idref_fini],
    queryFn: () => apiFetch(`/references-fini/${idref_fini}`),
    enabled: idref_fini > 0,
    staleTime: 5 * 60_000,
  })
  const options = data?.coloris_mode === 'dye'
    ? data.coloris.map((c) => ({ id: c.id, primary: c.reference ?? `#${c.id}` }))
    : []
  const disabledTitle = idref_fini === 0
    ? "Choisissez d'abord une référence"
    : isLoading ? 'Chargement des coloris' : 'Aucun coloris teint pour cette référence'

  return (
    <div className={cn(idref_fini === 0 && 'opacity-60')}>
      <PopoverSelect
        options={options}
        value={value}
        onChange={onChange}
        emptyLabel="Sans coloris"
        disabled={options.length === 0}
        disabledTitle={disabledTitle}
      />
    </div>
  )
}
