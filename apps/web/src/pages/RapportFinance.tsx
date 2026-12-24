import { useState, useMemo, useCallback, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Search,
  Loader2,
  AlertCircle,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  FileSpreadsheet,
  Landmark,
  Lock,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PopoverSelect } from '@/components/ui/popover-select'
import { CardKV, MobileSortRow } from '@/components/stock/StockCardParts'
import { useHasPermission } from '@/contexts/PermissionsContext'
import { cn } from '@/lib/utils'
import { fmtNum } from '@/lib/format'
import { formatHfsqlDate } from '@/lib/dates'
import { apiFetch } from '@/lib/api'
// The N/N-1 traffic light is shared with the "Charges" dashboard widget so the
// two surfaces can never disagree about what counts as a dépassement.
import { depassement, estNouveau, DEPASSEMENT_ROW, PctPill } from '@/lib/depassement'
import { useSearchParams } from 'react-router-dom'
import { BUCKETS, eur, libelleOf, type Bucket, type FinanceLine, type FinancePayload } from './finance/commun'
import { CompteDetail } from './finance/CompteDetail'

// Rapports › Finance — ports the legacy WinDev "Analyse › Finance" tab.
//
// The legacy screen is a flat balance table with a Charges fixes / Charges
// variables radio, one row per compte comptable, and a N vs N-1 comparison.
// Amounts come from the accountant's weekly balance upload; see the API
// route (apps/api/src/lib/finance-common.ts) for the exact rule that turns those
// cumulative uploads into a per-year figure.
//
// SHARED WITH TRM. `compte_compta` / `upload_compta` are partitioned by
// id_societe and the two halves are the same object, so the sister app imports
// THIS file via its `@etm` alias and passes its own `basePath`; the API is the
// same router factory mounted twice. Never fork a TRM copy — improve this one.
// Everything else (permission keys, `@/` component imports) resolves per app.
//
// Layout: "Tableau" (mps_designer §27) — toolbar, split sortable table,
// responsive card list below md (§40). No drawer: a click on a compte opens
// its own full page (Vincent, 2026-12-24: « il faut abandonner l'idée d'ouvrir
// sur un panneau latéral. Quand on clique sur une rangée, il faut que ça ouvre
// toute une page de détails sur l'écran. »), `finance/CompteDetail.tsx`: the
// compte's accounting entries, and what the drawer held (nature, montants,
// description, historique). The page is this same route with `?compte=<id>`,
// so neither app's router nor its screen rights know a second screen.

// ── Sort ───────────────────────────────────────────────

type SortKey = 'numero' | 'libelle' | 'description' | 'montant' | 'montant_precedent' | 'pourcentage'

interface SortState {
  key: SortKey
  dir: 'asc' | 'desc'
}

const COLLATOR = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })
function compareRows(a: FinanceLine, b: FinanceLine, key: SortKey): number {
  const va = key === 'libelle' ? libelleOf(a) : a[key]
  const vb = key === 'libelle' ? libelleOf(b) : b[key]
  if (typeof va === 'number' && typeof vb === 'number') return va - vb
  return COLLATOR.compare(String(va ?? ''), String(vb ?? ''))
}

// ── Page ───────────────────────────────────────────────

/** Where this app's finance endpoints live: `/rapports/finance` for ETM,
 *  `/rapports-trm/finance` for TRM. The only thing that differs between the
 *  two mounts of this screen. */
interface RapportFinanceProps {
  basePath?: string
}

export function RapportFinance({ basePath = '/rapports/finance' }: RapportFinanceProps = {}) {
  // Every hook runs before the permission early-return (mps_designer §28.6 —
  // hooks after a conditional return crash production builds, React #310).
  const canView = useHasPermission('view_rapport_finance')
  const canEdit = useHasPermission('edit_compte_description')

  // The compte whose page is open, in the URL: the browser's back button
  // returns to the list, and a reload stays on the compte.
  const [searchParams, setSearchParams] = useSearchParams()
  const compteParam = Number.parseInt(searchParams.get('compte') ?? '', 10)
  const compteId = Number.isInteger(compteParam) && compteParam > 0 ? compteParam : null

  const [searchQuery, setSearchQuery] = useState('')
  const [bucket, setBucket] = useState<Bucket>('fixe')
  const [annee, setAnnee] = useState<number | null>(null)
  const [sort, setSort] = useState<SortState>({ key: 'numero', dir: 'asc' })
  // The compte last opened: marked in the list and scrolled back into view on return.
  const [dernierOuvert, setDernierOuvert] = useState<number | null>(null)
  const [exporting, setExporting] = useState(false)

  const { data, isLoading, isError, error } = useQuery<FinancePayload>({
    queryKey: ['rapport-finance', annee],
    queryFn: () => apiFetch<FinancePayload>(`${basePath}${annee != null ? `?annee=${annee}` : ''}`),
    // Read-only report: always refetch on mount so the figures are live, but
    // never on window focus — the aggregate hits the shared HFSQL bridge.
    staleTime: 0,
    refetchOnWindowFocus: false,
    enabled: canView,
  })

  const anneeAffichee = data?.annee ?? null
  const anneePrec = data?.annee_precedente ?? null

  // Column labels carry the years, so they follow the payload.
  const COLUMNS = useMemo(
    () =>
      [
        { key: 'numero' as const, label: 'Compte', width: 110 },
        { key: 'libelle' as const, label: 'Libellé', width: 250 },
        { key: 'description' as const, label: 'Description', width: 300 },
        {
          key: 'montant' as const,
          label: anneeAffichee ? `Montant ${anneeAffichee}` : 'Montant',
          width: 145,
          align: 'right' as const,
        },
        {
          key: 'montant_precedent' as const,
          label: anneePrec ? `Montant ${anneePrec}` : 'Montant N-1',
          width: 145,
          align: 'right' as const,
        },
        { key: 'pourcentage' as const, label: 'Pourcentage', width: 115, align: 'right' as const },
      ] satisfies { key: SortKey; label: string; width: number; align?: 'left' | 'right' }[],
    [anneeAffichee, anneePrec],
  )
  const TABLE_MIN_WIDTH = useMemo(() => COLUMNS.reduce((s, c) => s + c.width, 0), [COLUMNS])

  const filteredSorted = useMemo(() => {
    let out = (data?.lignes ?? []).filter((l) => (bucket === 'variable' ? l.variable === 1 : l.variable === 0))
    const terms = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (terms.length > 0) {
      out = out.filter((l) => {
        const haystacks = [String(l.numero), libelleOf(l), l.description].map((f) => f.toLowerCase())
        return terms.every((t) => haystacks.some((h) => h.includes(t)))
      })
    }
    return [...out].sort((a, b) => {
      const cmp = compareRows(a, b, sort.key)
      return sort.dir === 'asc' ? cmp : -cmp
    })
  }, [data, bucket, searchQuery, sort])

  const handleSort = useCallback((key: SortKey) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  }, [])

  const ouvrirCompte = useCallback(
    (id: number | null) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        if (id === null) next.delete('compte')
        else next.set('compte', String(id))
        return next
      })
    },
    [setSearchParams],
  )

  useEffect(() => {
    if (compteId !== null) {
      setDernierOuvert(compteId)
      return
    }
    if (dernierOuvert === null) return
    // Back on the list: the table was unmounted meanwhile, find the row again.
    // Both the table row and the phone card carry the attribute; the hidden one is a no-op.
    document
      .querySelectorAll(`[data-compte="${dernierOuvert}"]`)
      .forEach((el) => el.scrollIntoView({ block: 'center' }))
    // Only on the way in and out of a compte's page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compteId])

  // Called by the compte's page once a fixe/variable change is persisted: the
  // list follows the compte into its new bucket, so it is there on return.
  const handleCompteMoved = useCallback((variable: number) => {
    setBucket(variable === 1 ? 'variable' : 'fixe')
  }, [])

  // ── Excel export of the visible (filtered + sorted) rows.
  const handleExport = useCallback(async () => {
    if (filteredSorted.length === 0) return
    setExporting(true)
    try {
      const XLSX = await import('xlsx')
      const aoa: (string | number)[][] = [
        COLUMNS.map((c) => c.label),
        ...filteredSorted.map((l) => [
          l.numero,
          libelleOf(l),
          l.description,
          // Numbers, not formatted strings, so Excel can still sum the column.
          Math.round(l.montant * 100) / 100,
          Math.round(l.montant_precedent * 100) / 100,
          // Same rule as the on-screen column: a compte with no N-1 amount has
          // no ratio, so the cell stays empty instead of claiming 0 %.
          depassement(l.pourcentage, l.montant_precedent) ? l.pourcentage : '',
        ]),
      ]
      const ws = XLSX.utils.aoa_to_sheet(aoa)
      ws['!cols'] = COLUMNS.map((c) => ({ wch: Math.round(c.width / 8) }))
      const wb = XLSX.utils.book_new()
      const sheet = bucket === 'fixe' ? 'Charges fixes' : 'Charges variables'
      XLSX.utils.book_append_sheet(wb, ws, sheet)
      XLSX.writeFile(wb, `Finance_${sheet.replace(/ /g, '_')}_${anneeAffichee ?? ''}.xlsx`)
    } catch (err) {
      console.error('Export Excel échoué:', err)
    } finally {
      setExporting(false)
    }
  }, [filteredSorted, COLUMNS, bucket, anneeAffichee])

  // ── Totalizer over the visible rows.
  const totalMontant = filteredSorted.reduce((s, l) => s + l.montant, 0)
  const totalPrec = filteredSorted.reduce((s, l) => s + l.montant_precedent, 0)
  const totalPct = totalPrec ? Math.round((totalMontant / totalPrec) * 100) : 0

  // Looked up in the whole year, not in the filtered list: a search typed in
  // the list must not make an open compte vanish.
  const ouvert = compteId === null ? null : ((data?.lignes ?? []).find((l) => l.IDcompte_compta === compteId) ?? null)
  // « Précédent / suivant » walk the list as the user left it (bucket, search, sort).
  const rang = compteId === null ? -1 : filteredSorted.findIndex((l) => l.IDcompte_compta === compteId)
  const precedent = rang > 0 ? filteredSorted[rang - 1] : null
  const suivant = rang >= 0 && rang < filteredSorted.length - 1 ? filteredSorted[rang + 1] : null

  if (!canView) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-muted-foreground">
        <Lock className="h-12 w-12 opacity-30" />
        <p className="text-sm font-medium">Accès restreint</p>
        <p className="text-xs max-w-sm text-center">
          Ce rapport contient la balance comptable complète. Demandez la permission « Consulter le rapport
          finance » à un administrateur.
        </p>
      </div>
    )
  }

  if (compteId !== null) {
    if (ouvert) {
      return (
        <CompteDetail
          compte={ouvert}
          basePath={basePath}
          annee={anneeAffichee}
          anneePrecedente={anneePrec}
          dateArrete={data?.date_arrete ?? null}
          canEdit={canEdit}
          precedent={precedent}
          suivant={suivant}
          onAller={ouvrirCompte}
          onRetour={() => ouvrirCompte(null)}
          onCompteMoved={handleCompteMoved}
        />
      )
    }
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-muted-foreground">
        {isLoading ? (
          <Loader2 className="h-6 w-6 animate-spin text-accent" />
        ) : (
          <>
            {isError ? <AlertCircle className="h-12 w-12 opacity-30" /> : <Landmark className="h-12 w-12 opacity-30" />}
            <p className="text-sm">
              {isError
                ? (error as Error)?.message || 'Erreur de chargement'
                : `Ce compte n’est pas dans la balance ${anneeAffichee ?? ''}`.trim()}
            </p>
            <Button variant="outline" size="sm" onClick={() => ouvrirCompte(null)}>
              <ArrowLeft className="h-3.5 w-3.5 mr-1.5" />
              Retour aux comptes
            </Button>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col gap-3 min-h-0">
      {/* Toolbar */}
      <div className="flex-shrink-0 flex flex-wrap items-center gap-3">
        <div className="relative order-1 flex-1 min-w-0">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Rechercher (compte, libellé, description…)"
            className="h-9 w-full pl-8 pr-3 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>

        {/* Below sm this wrapper forces its own full-width row; at sm+ it
            dissolves so the controls rejoin the toolbar flex (§40.5). */}
        <div className="order-4 w-full flex items-center gap-3 sm:contents">
          <div className="flex flex-wrap gap-1 sm:order-2 flex-shrink-0">
            {BUCKETS.map((b) => (
              <button
                key={b.key}
                type="button"
                onClick={() => setBucket(b.key)}
                className={cn(
                  'px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap',
                  bucket === b.key
                    ? 'bg-accent text-accent-foreground shadow-sm font-medium'
                    : 'text-muted-foreground hover:bg-accent/10',
                )}
              >
                {b.label}
              </button>
            ))}
          </div>

          <div className="w-28 flex-shrink-0 sm:order-2">
            <PopoverSelect
              hideEmpty
              options={(data?.annees ?? []).map((y) => ({ id: y, primary: String(y) }))}
              value={anneeAffichee ?? 0}
              onChange={(y) => setAnnee(y)}
            />
          </div>
        </div>

        <Button
          size="sm"
          onClick={handleExport}
          disabled={exporting || filteredSorted.length === 0}
          className="order-2 sm:order-3 flex-shrink-0"
          title="Exporter Excel"
        >
          {exporting ? (
            <Loader2 className="h-3.5 w-3.5 sm:mr-1.5 animate-spin" />
          ) : (
            <FileSpreadsheet className="h-3.5 w-3.5 sm:mr-1.5" />
          )}
          <span className="hidden sm:inline">Exporter Excel</span>
        </Button>
      </div>

      {/* Table card */}
      <div className="flex-1 min-h-0 flex flex-col rounded-lg border border-border/60 bg-white shadow-sm overflow-hidden">
        {isLoading ? (
          <div className="flex items-center justify-center h-full">
            <Loader2 className="h-8 w-8 animate-spin text-accent" />
          </div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center h-full text-destructive gap-2">
            <AlertCircle className="h-8 w-8" />
            <p className="text-sm">{(error as Error)?.message || 'Erreur de chargement'}</p>
          </div>
        ) : filteredSorted.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
            <Landmark className="h-12 w-12 opacity-30" />
            <p className="text-sm">Aucun compte à afficher</p>
          </div>
        ) : (
          <>
            {/* Desktop table (md+) */}
            <div className="hidden md:flex md:flex-col flex-1 min-h-0 overflow-auto scrollbar-transparent">
              <table className="w-full text-[13px]" style={{ minWidth: TABLE_MIN_WIDTH, tableLayout: 'fixed' }}>
                <colgroup>
                  {COLUMNS.map((c) => (
                    <col key={c.key} style={{ width: c.width }} />
                  ))}
                </colgroup>
                <thead className="sticky top-0 z-10 bg-zinc-200 border-b border-border/60">
                  <tr className="text-xs uppercase tracking-wide text-muted-foreground">
                    {COLUMNS.map((c) => (
                      <SortHeader
                        key={c.key}
                        label={c.label}
                        sortKey={c.key}
                        sort={sort}
                        onSort={handleSort}
                        align={c.align}
                      />
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredSorted.map((l) => {
                    const isSelected = dernierOuvert === l.IDcompte_compta
                    const d = depassement(l.pourcentage, l.montant_precedent)
                    return (
                      <tr
                        key={l.IDcompte_compta}
                        data-compte={l.IDcompte_compta}
                        onClick={() => ouvrirCompte(l.IDcompte_compta)}
                        className={cn(
                          'border-b border-border/40 cursor-pointer transition-colors',
                          // Selection always wins over the dépassement tint.
                          isSelected
                            ? 'bg-accent/10'
                            : d
                              ? DEPASSEMENT_ROW[d]
                              : estNouveau(l.montant, l.montant_precedent)
                                ? 'bg-zinc-100/70 hover:bg-zinc-200/70'
                                : 'hover:bg-accent/5',
                        )}
                      >
                        <td className="px-2.5 py-2 tabular-nums font-medium">{l.numero}</td>
                        <td className="px-2.5 py-2 truncate" title={libelleOf(l)}>
                          {libelleOf(l)}
                        </td>
                        <td className="px-2.5 py-2 truncate text-muted-foreground" title={l.description || undefined}>
                          {l.description}
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums font-medium">
                          {l.estime && (
                            <span
                              className="mr-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0 align-middle text-[10px] font-medium text-amber-700"
                              title="Estimation — l'écriture de variation de stock est annuelle ; elle sera remplacée par le montant réel à la clôture."
                            >
                              estimation
                            </span>
                          )}
                          {eur(l.montant)}
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums text-muted-foreground">
                          {eur(l.montant_precedent)}
                        </td>
                        <td className="px-2.5 py-2 text-right">
                          <PctPill pourcentage={l.pourcentage} precedent={l.montant_precedent} />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile card list (< md) — same rows, state and guard (§40.2) */}
            <div className="md:hidden flex-1 min-h-0 flex flex-col">
              <MobileSortRow
                columns={COLUMNS}
                sort={sort}
                onSortChange={(next) => setSort(next)}
              />
              <div className="flex-1 min-h-0 overflow-y-auto scrollbar-transparent p-2 space-y-2 bg-zinc-100/80">
                {filteredSorted.map((l) => {
                  const isSelected = dernierOuvert === l.IDcompte_compta
                  const d = depassement(l.pourcentage, l.montant_precedent)
                  return (
                    <div
                      key={l.IDcompte_compta}
                      data-compte={l.IDcompte_compta}
                      onClick={() => ouvrirCompte(l.IDcompte_compta)}
                      className={cn(
                        'rounded-lg border p-3 cursor-pointer transition-colors shadow-sm',
                        isSelected
                          ? 'bg-accent/10 border-accent ring-1 ring-accent'
                          : d === 'depasse'
                            ? 'bg-red-50 border-red-200 hover:border-red-300'
                            : d === 'proche'
                              ? 'bg-amber-50 border-amber-200 hover:border-amber-300'
                              : estNouveau(l.montant, l.montant_precedent)
                                ? 'bg-zinc-100 border-zinc-300 hover:border-zinc-400'
                                : 'bg-white border-border/60 hover:border-accent/40',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium tabular-nums truncate">{l.numero}</p>
                        <span className="flex-shrink-0">
                          <PctPill pourcentage={l.pourcentage} precedent={l.montant_precedent} />
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground truncate mt-0.5">{libelleOf(l)}</p>
                      <div className="grid grid-cols-2 gap-2 mt-2">
                        <CardKV label={anneeAffichee ? String(anneeAffichee) : 'Montant'} value={eur(l.montant)} mono strong />
                        <CardKV
                          label={anneePrec ? String(anneePrec) : 'N-1'}
                          value={eur(l.montant_precedent)}
                          mono
                        />
                      </div>
                      {!!l.description && (
                        <p className="text-[11px] text-muted-foreground italic truncate mt-2 pt-2 border-t border-border/40">
                          {l.description}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Totalizer */}
      {!isLoading && !isError && filteredSorted.length > 0 && (
        <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-zinc-100/80 shadow-sm px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm">
            <Landmark className="h-4 w-4 text-accent" />
            <span className="font-semibold tabular-nums">{filteredSorted.length}</span>
            <span className="text-muted-foreground">compte{filteredSorted.length > 1 ? 's' : ''}</span>
            {!!data?.date_arrete && (
              <span className="hidden sm:inline text-xs text-muted-foreground">
                · arrêté au {formatHfsqlDate(data.date_arrete)}
              </span>
            )}
          </div>
          {/* Three figures on one bar read as one long number string when the
              labels sit inline with them. Stack each label over its value so
              the words stop competing with the digits, and keep the year
              labels desktop-only so the bar still fits one line on phones
              (§40.5bis). */}
          <div className="flex items-end gap-4 sm:gap-6 text-sm">
            <div className="flex flex-col items-end leading-tight">
              <span className="hidden sm:block text-[10px] uppercase tracking-wide text-muted-foreground">
                Total {anneeAffichee}
              </span>
              <span className="font-semibold tabular-nums text-sm sm:text-base">{eur(totalMontant)}</span>
            </div>
            <div className="flex flex-col items-end leading-tight border-l border-border/60 pl-4 sm:pl-6">
              <span className="hidden sm:block text-[10px] uppercase tracking-wide text-muted-foreground">
                Total {anneePrec ?? 'N-1'}
              </span>
              <span className="tabular-nums text-muted-foreground text-sm sm:text-base">{eur(totalPrec)}</span>
            </div>
            {/* Nothing to compare against = no pill, and no empty divided
                column left hanging on the bar either. */}
            {!!depassement(totalPct, totalPrec) && (
              <div className="flex items-center border-l border-border/60 pl-4 sm:pl-6">
                <PctPill pourcentage={totalPct} precedent={totalPrec} />
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  )
}

// ── Sort header cell ───────────────────────────────────

interface SortHeaderProps {
  label: string
  sortKey: SortKey
  sort: SortState
  onSort: (k: SortKey) => void
  align?: 'left' | 'right'
}
function SortHeader({ label, sortKey, sort, onSort, align = 'left' }: SortHeaderProps) {
  const active = sort.key === sortKey
  return (
    <th
      onClick={() => onSort(sortKey)}
      className={cn(
        'px-2.5 py-2 font-semibold cursor-pointer select-none',
        align === 'right' ? 'text-right' : 'text-left',
        active && 'text-accent',
      )}
    >
      <span className={cn('inline-flex items-center gap-1', align === 'right' && 'flex-row-reverse')}>
        {label}
        {active && (sort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </span>
    </th>
  )
}
