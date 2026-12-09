// The rolls of a Simone Pérèle order line's « Étiquettes » tab (LIVA #1200).
// Since LIVA #1449 every figure comes from the roll itself
// (apps/api/src/lib/etiquettes-sp.ts `mesuresEtiquette`): brut = its métrage,
// tare = its defects, net = brut − its bonification, poids by rule of three,
// laize = its lot's laize utile (#1448). The laize is typed here only for a
// lot that has none, saved as you type.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, Loader2, Truck } from 'lucide-react'
import { PopoverSelect } from '@/components/ui/popover-select'
import { apiFetch } from '@/lib/api'
import { fmtNum } from '@/lib/format'
import { cn } from '@/lib/utils'

/** What a roll's label prints (API `MesuresEtiquette`). */
export interface MesuresEtiquette {
  brut: number
  net: number
  tare: number
  bonificationMl: number
  laizeCm: number | null
  /** The laize is the lot's laize utile (Suivi lots, #1448): not typed here. */
  laizeLot: boolean
  poids: number
  /** MATEL measured the roll by hand (before #1449). */
  matel: boolean
}
export interface MesureRoll {
  id: number
  numero: string
  lot: string
  metrage: number
  poids: number
  expedie: boolean
  mesures: MesuresEtiquette
}
export interface CodeSp {
  IDcode_sp: number
  coloris: string
  code_ean_13: string
  article_client: string
  article_fournisseur: string
  libelle_article: string
  num_bain: string
  ean13: string | null
}
/** What the API hands the tab. */
export interface EtiquettesPayload {
  coloris: string
  rolls: MesureRoll[]
  codes: CodeSp[]
  sousTraitant: { id: number; nom: string } | null
  commandeClient: string
  bain: string
  IDcode_sp: number
}

const toText = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v).replace('.', ','))
const toNum = (s: string): number | null => {
  const t = s.trim().replace(',', '.')
  if (t === '') return null
  const v = Number(t)
  return Number.isFinite(v) && v >= 0 ? v : null
}

/** Same rule as the API's missingMesures(): what keeps a roll off the labels. */
function rollProblems(m: MesuresEtiquette, laize: string): string[] {
  const out: string[] = []
  if (!(m.brut > 0)) out.push('métrage')
  if (!(toNum(laize) ?? 0)) out.push('laize')
  if (!(m.poids > 0)) out.push('poids')
  return out
}

// ── Draft + auto-save ──────────────────────────────────────

/** The batch fields and the typed laizes, hydrated once from a FRESH payload
 *  and saved 700 ms after the last keystroke. Opening saves nothing. */
export function useEtiquettesDraft({ data, ready, putUrl }: {
  data: EtiquettesPayload | undefined
  /** False while a refetch is in flight: never hydrate from a cached copy. */
  ready: boolean
  putUrl: string
}) {
  const [codeId, setCodeId] = useState(0)
  const [commandeClient, setCommandeClient] = useState('')
  const [bain, setBain] = useState('')
  /** Per roll, the laize as typed. */
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [hydrated, setHydrated] = useState(false)
  /** Per roll, the laize the server holds — what a save compares against. */
  const baseRef = useRef<Record<number, string>>({})

  useEffect(() => {
    if (!data || !ready || hydrated) return
    setCodeId(data.IDcode_sp)
    setCommandeClient(data.commandeClient)
    setBain(data.bain)
    const base: Record<number, string> = {}
    for (const r of data.rolls) base[r.id] = toText(r.mesures.laizeCm)
    baseRef.current = { ...base }
    setDrafts(base)
    setHydrated(true)
  }, [data, ready, hydrated])

  const stateJson = useMemo(() => JSON.stringify({ commandeClient, bain, codeId, drafts }), [commandeClient, bain, codeId, drafts])
  const latest = useRef({ commandeClient, bain, codeId, drafts })
  latest.current = { commandeClient, bain, codeId, drafts }

  const [saveState, setSaveState] = useState<'idle' | 'pending' | 'saving' | 'saved' | 'error'>('idle')
  const lastSavedRef = useRef<string | null>(null)
  const initialJsonRef = useRef<string | null>(null)
  const pendingRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** The body of a save: the batch fields + the rolls that differ from the server. */
  const body = () => {
    const s = latest.current
    const changed = Object.entries(s.drafts).filter(([id, d]) => {
      const b = baseRef.current[Number(id)]
      return b === undefined || b !== d
    })
    return {
      sent: changed,
      json: JSON.stringify({
        commandeClient: s.commandeClient, bain: s.bain, IDcode_sp: s.codeId,
        rolls: changed.map(([id, d]) => ({ id: Number(id), laizeCm: toNum(d) })),
      }),
    }
  }

  const save = async (json: string) => {
    if (json === lastSavedRef.current) return
    setSaveState('saving')
    const { sent, json: payload } = body()
    try {
      await apiFetch(putUrl, { method: 'PUT', body: payload })
      for (const [id, d] of sent) baseRef.current[Number(id)] = d
      lastSavedRef.current = json
      if (pendingRef.current === json) pendingRef.current = null
      setSaveState('saved')
    } catch {
      setSaveState('error')
      throw new Error('save_failed')
    }
  }

  useEffect(() => {
    if (!hydrated) return
    if (initialJsonRef.current === null) { initialJsonRef.current = stateJson; return }
    if (stateJson === lastSavedRef.current) return
    if (lastSavedRef.current === null && stateJson === initialJsonRef.current) return
    pendingRef.current = stateJson
    setSaveState('pending')
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => { save(stateJson).catch(() => {}) }, 700)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateJson, hydrated])

  // Leaving (tab, line, dialog) flushes what is still waiting.
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    const json = pendingRef.current
    if (json && json !== lastSavedRef.current) {
      apiFetch(putUrl, { method: 'PUT', body: body().json }).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [putUrl])

  const flush = async () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    await save(stateJson)
  }

  const setLaize = (id: number, v: string) => setDrafts((prev) => ({ ...prev, [id]: v }))

  return { codeId, setCodeId, commandeClient, setCommandeClient, bain, setBain, drafts, setLaize, hydrated, saveState, flush }
}

// ── Selection (§44 Shift+click) ────────────────────────────

export function useRollSelection(rolls: MesureRoll[]) {
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const lastSelRef = useRef<number | null>(null)
  const toggle = (id: number, shiftKey: boolean) => {
    const ids = rolls.map((r) => r.id)
    const anchor = lastSelRef.current
    if (shiftKey && anchor !== null && anchor !== id) {
      const a = ids.indexOf(anchor); const b = ids.indexOf(id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelected((prev) => {
          const next = new Set(prev)
          const deselect = prev.has(id)
          for (let i = lo; i <= hi; i++) { if (deselect) next.delete(ids[i]); else next.add(ids[i]) }
          return next
        })
        return
      }
    }
    setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
    lastSelRef.current = id
  }
  const selectedIds = rolls.filter((r) => selected.has(r.id)).map((r) => r.id)
  const allSelected = rolls.length > 0 && selectedIds.length === rolls.length
  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(rolls.map((r) => r.id)))
    lastSelRef.current = allSelected ? null : rolls[rolls.length - 1]?.id ?? null
  }
  /** Rolls still in stock — the default batch. */
  const selectUnshipped = () => setSelected(new Set(rolls.filter((r) => !r.expedie).map((r) => r.id)))
  return { selected, selectedIds, allSelected, toggle, toggleAll, selectUnshipped }
}

// ── Batch fields ───────────────────────────────────────────

const fieldCls = 'w-full h-9 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'

export function BatchFields({ codes, coloris, codeId, onCodeId, commandeClient, onCommandeClient, bain, onBain, commandeHint }: {
  codes: CodeSp[]
  coloris: string
  codeId: number
  onCodeId: (id: number) => void
  commandeClient: string
  onCommandeClient: (v: string) => void
  bain: string
  onBain: (v: string) => void
  commandeHint?: string
}) {
  const code = codes.find((c) => c.IDcode_sp === codeId) ?? null
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="space-y-1 col-span-full">
          <label className="text-xs font-medium text-muted-foreground">Coloris Simone Pérèle</label>
          <PopoverSelect
            options={codes.map((c) => ({ id: c.IDcode_sp, primary: c.coloris, secondary: c.ean13 ? undefined : 'EAN à corriger' }))}
            value={codeId}
            onChange={onCodeId}
            emptyLabel="— choisir —"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">N° de commande SP</label>
          <input value={commandeClient} onChange={(e) => onCommandeClient(e.target.value)} title={commandeHint} className={fieldCls} />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">N° de bain de teinture</label>
          <input value={bain} onChange={(e) => onBain(e.target.value)} className={fieldCls} />
        </div>
      </div>
      {code && (
        code.ean13 ? (
          <p className="text-[11px] text-muted-foreground truncate">
            {code.article_client} · EAN <span className="tabular-nums">{code.ean13}</span> · {code.libelle_article}
          </p>
        ) : (
          <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
            <span>
              Le code EAN de ce coloris est incomplet (<span className="tabular-nums">{code.code_ean_13 || 'vide'}</span>) : les étiquettes
              ne s'impriment pas. Corrigez-le dans Clients › Gestion › Étiquettes.
            </span>
          </div>
        )
      )}
      {!code && codeId === 0 && (
        <p className="text-[11px] text-muted-foreground italic">Aucun code ne correspond au coloris ({coloris || '—'}) : choisissez-le.</p>
      )}
    </div>
  )
}

// ── Roll grid ──────────────────────────────────────────────

const inputCls = 'h-7 w-full px-1.5 text-sm text-right tabular-nums rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'

function SelectBox({ checked, title, onClick }: { checked: boolean; title: string; onClick: (e: React.MouseEvent) => void }) {
  // A button, not a native checkbox: preventDefault on a controlled
  // checkbox's click makes the browser revert the tick after React sets it,
  // so rolls could not be checked (LIVA #1207).
  return (
    <button type="button" role="checkbox" aria-checked={checked} title={title} onClick={onClick}
      className={cn(
        'h-4 w-4 rounded border inline-flex items-center justify-center align-middle transition-colors cursor-pointer',
        checked ? 'bg-accent border-accent text-accent-foreground' : 'border-input bg-background hover:border-accent/60',
      )}>
      {checked && <Check className="h-3 w-3" strokeWidth={3} />}
    </button>
  )
}

const num = (v: number, d: number) => (v > 0 ? fmtNum(v, d) : '—')

export function MesuresTable({ rolls, drafts, setLaize, selection }: {
  rolls: MesureRoll[]
  drafts: Record<number, string>
  setLaize: (id: number, v: string) => void
  selection: ReturnType<typeof useRollSelection>
}) {
  const th = 'px-1.5 py-2 text-right font-semibold'
  return (
    <div className="rounded-lg border bg-card shadow-sm overflow-x-auto">
      <table className="w-full text-sm min-w-[500px]">
        <thead className="bg-zinc-200/60 border-b border-border/60">
          <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
            <th className="w-8 px-2 py-2">
              <SelectBox checked={selection.allSelected} title={selection.allSelected ? 'Tout décocher' : 'Tout cocher'} onClick={selection.toggleAll} />
            </th>
            <th className="px-2 py-2 text-left font-semibold">Pièce</th>
            <th className={th} title="Métrage du rouleau (BL de l'ennoblisseur)">Brut <span className="normal-case font-normal">(m)</span></th>
            <th className={th} title="Nombre de défauts, lus sur le BL de l'ennoblisseur (corrigeables à la réception)">Tare</th>
            <th className={th} title="10 cm par défaut ou coupe, la longueur d'un défaut long (charte France Tissu Maille)">Bonif. <span className="normal-case font-normal">(m)</span></th>
            <th className={th} title="Brut moins la bonification">Net <span className="normal-case font-normal">(m)</span></th>
            <th className={th} title="Poids × net ÷ brut">Poids <span className="normal-case font-normal">(kg)</span></th>
            <th className={cn(th, 'w-[64px]')} title="Laize nette entre lisières encollées, en cm">Laize <span className="normal-case font-normal">(cm)</span></th>
            <th className="w-7" />
          </tr>
        </thead>
        <tbody>
          {rolls.map((r) => {
            const m = r.mesures
            const laize = m.laizeLot ? toText(m.laizeCm) : drafts[r.id] ?? ''
            const problems = rollProblems(m, laize)
            const isSel = selection.selected.has(r.id)
            return (
              <tr key={r.id} className={cn('border-b border-border/40 last:border-b-0', isSel ? 'bg-accent/[0.06]' : '')}>
                <td className="px-2 py-1 text-center select-none">
                  <SelectBox checked={isSel} title={isSel ? 'Retirer de la sélection' : 'Sélectionner'} onClick={(e) => selection.toggle(r.id, e.shiftKey)} />
                </td>
                <td className="px-2 py-1 whitespace-nowrap leading-tight">
                  <span className="font-medium tabular-nums">{r.numero}</span>
                  {r.expedie && <span title="Expédié"><Truck className="inline h-3 w-3 ml-1.5 text-muted-foreground" /></span>}
                  <div className="text-[10px] text-muted-foreground">{r.lot || '—'}{m.matel && <span title="Mesuré à la main par l'ennoblisseur (tableau de métrage)"> · mesures ennoblisseur</span>}</div>
                </td>
                <td className="px-1.5 py-1 text-right tabular-nums">{num(m.brut, 1)}</td>
                <td className="px-1.5 py-1 text-right tabular-nums">{m.tare}</td>
                <td className="px-1.5 py-1 text-right tabular-nums">{m.bonificationMl > 0 ? fmtNum(m.bonificationMl, 2) : '0'}</td>
                <td className="px-1.5 py-1 text-right tabular-nums font-medium">{num(m.net, 1)}</td>
                <td className="px-1.5 py-1 text-right tabular-nums">{num(m.poids, 2)}</td>
                <td className="px-1 py-1">
                  {m.laizeLot ? (
                    <div className="px-1.5 text-right tabular-nums" title="Laize utile du lot (Qualité › Suivi lots)">{fmtNum(Number(m.laizeCm), 1)}</div>
                  ) : <input value={laize} inputMode="decimal" title="Laize nette entre lisières encollées, en cm"
                    onChange={(e) => setLaize(r.id, e.target.value)}
                    className={cn(inputCls, laize.trim() !== '' && toNum(laize) === null && 'border-destructive')} />}
                </td>
                <td className="px-1 text-center">
                  {problems.length === 0
                    ? <span title="Étiquette prête"><Check className="h-4 w-4 text-green-600 inline" /></span>
                    : <span title={`Manque : ${problems.join(', ')}`}><AlertCircle className="h-4 w-4 text-muted-foreground inline" /></span>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** Save state, for a footer. */
export function SaveStatus({ count, saveState }: {
  count: number
  saveState: 'idle' | 'pending' | 'saving' | 'saved' | 'error'
}) {
  return (
    <span className="text-muted-foreground">
      {count} coché{count > 1 ? 's' : ''}
      {' · '}
      {saveState === 'saving' || saveState === 'pending' ? 'Enregistrement…'
        : saveState === 'error' ? <span className="text-destructive">Échec de l'enregistrement</span>
        : <span title="La saisie est enregistrée automatiquement">Enregistré</span>}
    </span>
  )
}

/** Loading / error placeholder, shared by both screens. */
export function LoadState({ error }: { error?: boolean }): ReactNode {
  if (error) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-destructive py-8">
        <AlertCircle className="h-6 w-6 mb-2" /><p className="text-sm">Erreur de chargement</p>
      </div>
    )
  }
  return <div className="flex-1 flex items-center justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>
}
