import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, ArrowDown, ArrowUp, BookOpen, ChevronRight, FileSpreadsheet, Loader2, Paperclip, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { fmtNum } from '@/lib/format'
import { API_URL, apiFetch } from '@/lib/api'
// Relative, not `@/`: TRM compiles this file through its `@etm` alias, where
// `@/` is TRM's own src — and TRM has no such hook.
import { MD_UP, useMediaQuery } from '../../hooks/useMediaQuery'

// Rapports › Finance — the accounting entries of ONE compte over the year on
// screen, as read from Sage (API `lib/finance-ecritures.ts`). Read-only. The
// centre of the compte's page (`./CompteDetail.tsx`).
//
// Three ways of having nothing to list, each said in its own words: no Sage
// folder read for the société yet (`source: null`), no entry on this compte
// this year, no entry matching the search.
//
// SHARED WITH TRM, like the page that mounts it: every `@/` import here must
// exist in both apps; anything else is imported by a relative path.
//
// ⚠️ An entry has no lasting id (a reading of Sage replaces them all): nothing
// here keeps one beyond the answer it came in.

// ── Types (the API's answer) ───────────────────────────

export interface SourceSage {
  dossier: string
  lu_le: string
}

interface LigneMouvement {
  compte: string
  nature: string
  libelle: string
  debit: number
  credit: number
  echeance: string | null
  lettrage: string
}

interface DocumentSage {
  empreinte: string
  nom: string
}

interface Ecriture {
  cle: string
  /** YYYY-MM-DD */
  date: string
  journal: string
  piece: string
  libelle: string
  debit: number
  credit: number
  echeance: string | null
  lettrage: string
  date_lettrage: string | null
  analytique: string
  statut: string
  contreparties: LigneMouvement[]
  documents: DocumentSage[]
}

interface EcrituresPayload {
  source: SourceSage | null
  annee: number
  ecritures: Ecriture[]
  totaux: { debit: number; credit: number; solde: number }
}

// ── Formatting ─────────────────────────────────────────

const eur = (v: number) => `${fmtNum(v, 2)} €`
/** A ledger cell: nothing where the amount is zero, so the eye finds the side. */
const cell = (v: number) => (v ? fmtNum(v, 2) : '')
/** YYYY-MM-DD → DD/MM/YYYY. */
const jour = (d: string | null) => (d && d.length === 10 ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '')
/** YYYYMMDD (the balance's arrêté) → YYYY-MM-DD. */
const isoDeHfsql = (d: string | null | undefined) =>
  d && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null
const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre']
const cents = (v: number) => Math.round(v * 100)
const plie = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export function dateLecture(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
}

// ── Sort ───────────────────────────────────────────────

type SortKey = 'date' | 'journal' | 'piece' | 'libelle' | 'debit' | 'credit'
interface SortState {
  key: SortKey
  dir: 'asc' | 'desc'
}

const COLUMNS: { key: SortKey; label: string; width?: number; align?: 'right' }[] = [
  { key: 'date', label: 'Date', width: 92 },
  { key: 'journal', label: 'Jnl', width: 50 },
  { key: 'piece', label: 'Pièce', width: 100 },
  { key: 'libelle', label: 'Libellé' },
  { key: 'debit', label: 'Débit', width: 104, align: 'right' },
  { key: 'credit', label: 'Crédit', width: 104, align: 'right' },
]
const CHEVRON_COL = 30
const COLLATOR = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })

// ── Component ──────────────────────────────────────────

interface EcrituresCompteProps {
  /** Same endpoint prefix as the page (`/rapports/finance`, `/rapports-trm/finance`). */
  basePath: string
  compteId: number
  numero: number
  annee: number | null
  /** What the balance on the list says for this compte, and when it was struck
   *  (YYYYMMDD). `null` when the amount on screen is not the balance's (the
   *  estimated variation de stock): there is nothing to compare with. */
  montantBalance: number | null
  dateArrete: string | null
}

export function EcrituresCompte({ basePath, compteId, numero, annee, montantBalance, dateArrete }: EcrituresCompteProps) {
  const isMdUp = useMediaQuery(MD_UP)
  const [search, setSearch] = useState('')
  // Most recent first: what changed since last week is what the reader came for.
  const [sort, setSort] = useState<SortState>({ key: 'date', dir: 'desc' })
  const [ouverte, setOuverte] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [document, setDocument] = useState<DocumentSage | null>(null)

  const { data, isLoading, isError, error } = useQuery<EcrituresPayload>({
    queryKey: ['rapport-finance-ecritures', basePath, compteId, annee],
    queryFn: () => apiFetch<EcrituresPayload>(`${basePath}/comptes/${compteId}/ecritures?annee=${annee}`),
    enabled: annee !== null,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  })

  // Another compte: its own search and nothing open. The sort stays, it is a way of reading.
  useEffect(() => {
    setSearch('')
    setOuverte(null)
  }, [compteId])

  const toutes = useMemo(() => data?.ecritures ?? [], [data])

  const visibles = useMemo(() => {
    const terms = plie(search.trim()).split(/\s+/).filter(Boolean)
    let out = toutes
    if (terms.length > 0) {
      out = out.filter((e) => {
        const foin = plie(
          [
            jour(e.date), e.journal, e.piece, e.libelle, e.statut, e.lettrage, e.analytique,
            fmtNum(e.debit, 2), fmtNum(e.credit, 2), String(e.debit), String(e.credit),
            ...e.contreparties.flatMap((c) => [c.compte, c.nature, c.libelle]),
            ...e.documents.map((d) => d.nom),
          ].join(' | '),
        )
        return terms.every((t) => foin.includes(t))
      })
    }
    // The API's order is date, mouvement, line: kept as the tie-break (stable sort).
    return [...out].sort((a, b) => {
      const va = a[sort.key]
      const vb = b[sort.key]
      const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : COLLATOR.compare(String(va), String(vb))
      return sort.dir === 'asc' ? cmp : -cmp
    })
  }, [toutes, search, sort])

  const handleSort = useCallback((key: SortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : // A new column opens on what one looks for first: the latest date, the biggest amount.
          { key, dir: key === 'date' || key === 'debit' || key === 'credit' ? 'desc' : 'asc' },
    )
  }, [])

  // Totals of what is on screen, in centimes.
  const totaux = useMemo(() => {
    let debit = 0
    let credit = 0
    for (const e of visibles) {
      debit += cents(e.debit)
      credit += cents(e.credit)
    }
    return { debit: debit / 100, credit: credit / 100, solde: (debit - credit) / 100 }
  }, [visibles])

  // Month bands, only while the list is in date order (a band per month would
  // mean nothing in a list sorted by amount).
  const parMois = useMemo(() => {
    const out = new Map<string, { n: number; solde: number }>()
    for (const e of visibles) {
      const k = e.date.slice(0, 7)
      const m = out.get(k) ?? { n: 0, solde: 0 }
      m.n += 1
      m.solde += cents(e.debit) - cents(e.credit)
      out.set(k, m)
    }
    return out
  }, [visibles])
  const bandes = sort.key === 'date'

  // The entries against the balance of the list. The balance is the export
  // Isabelle uploads on Mondays; the entries are Sage as of its last reading,
  // so a later reading holds more: entries dated after the arrêté, and entries
  // keyed since with an earlier date (an invoice of November entered in
  // December) — the second kind cannot be told from here, `sage_ecriture` has
  // no entry date. On the real ETS Malterre books (2026-12-24): 53 of the 76
  // comptes with entries equal the balance to the centime, and the Sage
  // reader's own check found the others fit once the lines keyed since the
  // balance are set aside. So the page states the gap and which of the two is
  // older, never a cause it cannot see.
  const rapprochement = useMemo(() => {
    const arrete = isoDeHfsql(dateArrete)
    if (!data?.source || montantBalance === null || !arrete) return null
    let total = 0
    let apres = 0
    for (const e of toutes) {
      total += cents(e.debit) - cents(e.credit)
      if (e.date > arrete) apres += 1
    }
    const balance = cents(montantBalance)
    return {
      arrete: jour(arrete),
      balance: montantBalance,
      egal: total === balance,
      ecart: (total - balance) / 100,
      /** Entries dated after the balance was struck. */
      apres,
      /** Sage was read after the balance was struck: the usual case, and the reason for a gap. */
      balancePlusAncienne: data.source.lu_le.slice(0, 10) > arrete,
    }
  }, [data, toutes, montantBalance, dateArrete])

  const handleExport = useCallback(async () => {
    if (visibles.length === 0) return
    setExporting(true)
    try {
      const XLSX = await import('xlsx')
      const aoa: (string | number)[][] = [
        ['Date', 'Journal', 'Pièce', 'Libellé', 'Débit', 'Crédit', 'Statut', 'Contrepartie'],
        ...visibles.map((e) => [
          jour(e.date),
          e.journal,
          e.piece,
          e.libelle,
          // Numbers, not formatted strings, so Excel can still sum the columns.
          e.debit || '',
          e.credit || '',
          e.statut,
          e.contreparties.map((c) => c.compte).join(', '),
        ]),
      ]
      const ws = XLSX.utils.aoa_to_sheet(aoa)
      ws['!cols'] = [12, 8, 14, 48, 12, 12, 12, 24].map((wch) => ({ wch }))
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, `${numero}`)
      XLSX.writeFile(wb, `Ecritures_${numero}_${annee ?? ''}.xlsx`)
    } catch (err) {
      console.error('Export Excel échoué:', err)
    } finally {
      setExporting(false)
    }
  }, [visibles, numero, annee])

  const basculer = useCallback((cle: string) => setOuverte((prev) => (prev === cle ? null : cle)), [])

  return (
    <div className="h-full min-h-0 flex flex-col gap-3">
      {/* What is listed, where it comes from, and how it sits against the balance */}
      <div className="flex-shrink-0 rounded-lg border border-border/60 bg-card p-3 shadow-sm">
        <div className="flex items-center gap-2">
          <BookOpen className="h-3.5 w-3.5 text-accent flex-shrink-0" />
          <h3 className="text-sm font-semibold">Écritures {annee ?? ''}</h3>
          {!!data && toutes.length > 0 && (
            <span className="rounded-full bg-zinc-100 border border-border/60 px-1.5 py-0 text-[10px] font-medium tabular-nums text-muted-foreground">
              {toutes.length}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={handleExport}
            disabled={exporting || visibles.length === 0}
            className="ml-auto h-7 px-2 flex-shrink-0"
            title="Exporter les écritures affichées (Excel)"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 sm:mr-1.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5 sm:mr-1.5" />}
            <span className="hidden sm:inline text-xs">Excel</span>
          </Button>
        </div>
        {!!data?.source && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Lues dans Sage, dossier « {data.source.dossier} », le {dateLecture(data.source.lu_le)}.
          </p>
        )}
        {!!rapprochement && toutes.length > 0 && (
          <p className="mt-1 text-xs">
            {rapprochement.egal ? (
              <span className="text-muted-foreground">
                Leur total, {eur(data?.totaux.solde ?? 0)}, est celui de la balance du {rapprochement.arrete}.
              </span>
            ) : (
              <>
                Leur total, {eur(data?.totaux.solde ?? 0)}, {rapprochement.ecart > 0 ? 'dépasse' : 'est inférieur'} de{' '}
                {eur(Math.abs(rapprochement.ecart))} {rapprochement.ecart > 0 ? '' : 'à '}la balance du {rapprochement.arrete} (
                {eur(rapprochement.balance)})
                {rapprochement.balancePlusAncienne ? ', plus ancienne que cette lecture de Sage' : ''}.
                {rapprochement.apres > 0 && (
                  <>
                    {' '}
                    {rapprochement.apres} écriture{rapprochement.apres > 1 ? 's sont datées' : ' est datée'} d’après le{' '}
                    {rapprochement.arrete}.
                  </>
                )}
              </>
            )}
          </p>
        )}
      </div>

      {/* Search */}
      {toutes.length > 0 && (
        <div className="flex-shrink-0 relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher (libellé, pièce, montant, fournisseur…)"
            className="h-9 w-full pl-8 pr-3 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
      )}

      {/* The entries */}
      <div className="flex-1 min-h-[220px] flex flex-col rounded-lg border border-border/60 bg-white shadow-sm overflow-hidden">
        {isLoading ? (
          <div className="flex-1 flex items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-accent" />
          </div>
        ) : isError ? (
          <div className="flex-1 flex flex-col items-center justify-center text-destructive gap-2 p-4 text-center">
            <AlertCircle className="h-6 w-6" />
            <p className="text-sm">{(error as Error)?.message || 'Erreur de chargement'}</p>
          </div>
        ) : !data?.source ? (
          // Not « aucune écriture »: nobody has looked yet.
          <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2 p-6 text-center">
            <BookOpen className="h-12 w-12 opacity-30" />
            <p className="text-sm">Les écritures de ce compte ne sont pas encore disponibles</p>
            <p className="text-xs max-w-sm">Le dossier Sage de cette société n’a pas encore été lu.</p>
          </div>
        ) : toutes.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2 p-6 text-center">
            <BookOpen className="h-12 w-12 opacity-30" />
            <p className="text-sm">Aucune écriture {annee ?? ''} pour ce compte dans Sage</p>
            {!!rapprochement && cents(rapprochement.balance) !== 0 && (
              <p className="text-xs max-w-sm">
                La balance du {rapprochement.arrete} porte {eur(rapprochement.balance)} sur ce compte.
              </p>
            )}
          </div>
        ) : visibles.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2 p-6">
            <Search className="h-10 w-10 opacity-30" />
            <p className="text-sm">Aucune écriture ne correspond à la recherche</p>
          </div>
        ) : isMdUp ? (
          <div className="flex-1 min-h-0 overflow-auto scrollbar-transparent">
            <table className="w-full text-[13px]" style={{ minWidth: 680, tableLayout: 'fixed' }}>
              <colgroup>
                {COLUMNS.map((c) => (
                  <col key={c.key} style={c.width ? { width: c.width } : undefined} />
                ))}
                <col style={{ width: CHEVRON_COL }} />
              </colgroup>
              <thead className="sticky top-0 z-10 bg-zinc-200 border-b border-border/60">
                <tr className="text-xs uppercase tracking-wide text-muted-foreground">
                  {COLUMNS.map((c) => {
                    const active = sort.key === c.key
                    return (
                      <th
                        key={c.key}
                        onClick={() => handleSort(c.key)}
                        className={cn(
                          'px-2.5 py-2 font-semibold cursor-pointer select-none whitespace-nowrap',
                          c.align === 'right' ? 'text-right' : 'text-left',
                          active && 'text-accent',
                        )}
                      >
                        <span className={cn('inline-flex items-center gap-1', c.align === 'right' && 'flex-row-reverse')}>
                          {c.label}
                          {active && (sort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                        </span>
                      </th>
                    )
                  })}
                  <th />
                </tr>
              </thead>
              <tbody>
                {visibles.map((e, i) => {
                  const mois = e.date.slice(0, 7)
                  const bande = bandes && (i === 0 || visibles[i - 1].date.slice(0, 7) !== mois)
                  const ouverteIci = ouverte === e.cle
                  return (
                    <Fragment key={e.cle}>
                      {bande && <BandeMois mois={mois} n={parMois.get(mois)?.n ?? 0} solde={(parMois.get(mois)?.solde ?? 0) / 100} />}
                      <tr
                        onClick={() => basculer(e.cle)}
                        className={cn(
                          'border-b border-border/40 cursor-pointer transition-colors',
                          ouverteIci ? 'bg-accent/10' : 'hover:bg-accent/5',
                        )}
                      >
                        <td className="px-2.5 py-1.5 tabular-nums whitespace-nowrap">{jour(e.date)}</td>
                        <td className="px-2.5 py-1.5 text-muted-foreground">{e.journal}</td>
                        <td className="px-2.5 py-1.5 truncate tabular-nums" title={e.piece || undefined}>
                          {e.piece}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate" title={e.libelle || undefined}>
                              {e.libelle}
                            </span>
                            {e.documents.length > 0 && <BoutonDocuments documents={e.documents} ouvrir={setDocument} />}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums font-medium">{cell(e.debit)}</td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums font-medium">{cell(e.credit)}</td>
                        <td className="pr-2 text-muted-foreground">
                          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', ouverteIci && 'rotate-90')} />
                        </td>
                      </tr>
                      {ouverteIci && (
                        <tr className="border-b border-border/40 bg-zinc-50">
                          <td colSpan={COLUMNS.length + 1} className="px-3 py-3">
                            <DetailEcriture ecriture={e} numero={numero} ouvrir={setDocument} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          // Below md: the same entries, two lines each, same order and same detail.
          <div className="flex-1 min-h-0 overflow-y-auto scrollbar-transparent divide-y divide-border/40">
            {visibles.map((e, i) => {
              const mois = e.date.slice(0, 7)
              const bande = bandes && (i === 0 || visibles[i - 1].date.slice(0, 7) !== mois)
              const ouverteIci = ouverte === e.cle
              return (
                <Fragment key={e.cle}>
                  {bande && (
                    <div className="flex items-center justify-between gap-2 bg-zinc-100 px-3 py-1 text-[11px] font-semibold text-muted-foreground">
                      <span>{libelleMois(mois)}</span>
                      <span className="tabular-nums">{eur((parMois.get(mois)?.solde ?? 0) / 100)}</span>
                    </div>
                  )}
                  <div
                    onClick={() => basculer(e.cle)}
                    className={cn('px-3 py-2 cursor-pointer transition-colors', ouverteIci ? 'bg-accent/10' : 'hover:bg-accent/5')}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[11px] text-muted-foreground tabular-nums truncate">
                        {jour(e.date)}
                        {e.journal ? ` · ${e.journal}` : ''}
                        {e.piece ? ` · ${e.piece}` : ''}
                      </span>
                      <span className="text-sm font-medium tabular-nums flex-shrink-0">{eur(e.debit - e.credit)}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                      <span className="text-sm truncate">{e.libelle || '(sans libellé)'}</span>
                      {e.documents.length > 0 && <BoutonDocuments documents={e.documents} ouvrir={setDocument} />}
                    </div>
                    {ouverteIci && (
                      <div className="mt-2">
                        <DetailEcriture ecriture={e} numero={numero} ouvrir={setDocument} etroit />
                      </div>
                    )}
                  </div>
                </Fragment>
              )
            })}
          </div>
        )}

        {/* Totals of what is listed */}
        {!isLoading && !isError && visibles.length > 0 && (
          <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border/60 bg-zinc-100/80 px-3 py-2 text-xs">
            <span className="text-muted-foreground">
              <span className="font-semibold text-foreground tabular-nums">{visibles.length}</span> écriture
              {visibles.length > 1 ? 's' : ''}
              {visibles.length !== toutes.length && <> sur {toutes.length}</>}
            </span>
            <span className="flex items-center gap-3 sm:gap-4 tabular-nums">
              <span className="hidden sm:inline text-muted-foreground">
                Débit <span className="text-foreground">{eur(totaux.debit)}</span>
              </span>
              <span className="hidden sm:inline text-muted-foreground">
                Crédit <span className="text-foreground">{eur(totaux.credit)}</span>
              </span>
              <span className="text-muted-foreground">
                Solde <span className="text-sm font-semibold text-foreground">{eur(totaux.solde)}</span>
              </span>
            </span>
          </div>
        )}
      </div>

      {/* The document of Sage, full height (mps_designer § 18.B) */}
      <Dialog open={!!document} onOpenChange={() => setDocument(null)}>
        {!!document && (
          <div className="relative z-50 w-[95vw] md:w-[60vw] max-w-3xl h-[95vh]" onClick={(ev) => ev.stopPropagation()}>
            <iframe
              src={`${API_URL}${basePath}/documents/${document.empreinte}#view=FitH`}
              className="w-full h-full rounded-lg bg-white"
              title={document.nom}
            />
          </div>
        )}
      </Dialog>
    </div>
  )
}

// ── Pieces ─────────────────────────────────────────────

function libelleMois(mois: string): string {
  return `${MOIS[Number(mois.slice(5, 7)) - 1] ?? ''} ${mois.slice(0, 4)}`
}

function BandeMois({ mois, n, solde }: { mois: string; n: number; solde: number }) {
  return (
    <tr className="bg-zinc-100 border-b border-border/40 text-[11px] text-muted-foreground">
      <td colSpan={4} className="px-2.5 py-1 font-semibold">
        {libelleMois(mois)}
        <span className="font-normal">
          {' '}
          · {n} écriture{n > 1 ? 's' : ''}
        </span>
      </td>
      <td colSpan={2} className="px-2.5 py-1 text-right tabular-nums font-semibold">
        {eur(solde)}
      </td>
      <td />
    </tr>
  )
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</span>
      <span className="text-xs">{value}</span>
    </span>
  )
}

/** The clip of an entry: opens its first document, the others are in the entry opened. */
function BoutonDocuments({ documents, ouvrir }: { documents: DocumentSage[]; ouvrir: (d: DocumentSage) => void }) {
  return (
    <button
      type="button"
      onClick={(ev) => {
        ev.stopPropagation()
        ouvrir(documents[0])
      }}
      title={documents.length > 1 ? `${documents.length} documents, voir ${documents[0].nom}` : `Voir ${documents[0].nom}`}
      className="flex-shrink-0 inline-flex items-center gap-0.5 rounded p-0.5 text-accent hover:bg-accent/15"
    >
      <Paperclip className="h-3.5 w-3.5" />
      {documents.length > 1 && <span className="text-[10px] font-medium tabular-nums">{documents.length}</span>}
    </button>
  )
}

/** One entry opened: what Sage knows of the line, then the whole mouvement it
 *  belongs to — the supplier, the TVA, the bank. */
function DetailEcriture({
  ecriture: e, numero, ouvrir, etroit,
}: { ecriture: Ecriture; numero: number; ouvrir: (d: DocumentSage) => void; etroit?: boolean }) {
  const infos: [string, string][] = []
  if (e.statut) infos.push(['Statut', e.statut])
  if (e.echeance) infos.push(['Échéance', jour(e.echeance)])
  if (e.lettrage) infos.push(['Lettrage', e.date_lettrage ? `${e.lettrage} (${jour(e.date_lettrage)})` : e.lettrage])
  if (e.analytique) infos.push(['Analytique', e.analytique])

  return (
    <div className="space-y-2 cursor-default" onClick={(ev) => ev.stopPropagation()}>
      {infos.length > 0 && (
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          {infos.map(([label, value]) => (
            <Info key={label} label={label} value={value} />
          ))}
        </div>
      )}
      {e.documents.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {e.documents.map((d) => (
            <Button key={d.empreinte} variant="outline" size="sm" className="h-7 px-2 max-w-full" onClick={() => ouvrir(d)}>
              <Paperclip className="h-3.5 w-3.5 mr-1.5 flex-shrink-0" />
              <span className="text-xs truncate">{d.nom}</span>
            </Button>
          ))}
        </div>
      )}
      {e.contreparties.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">Aucune autre ligne dans cette pièce.</p>
      ) : etroit ? (
        // A phone has no room for six columns: one line per account, its side spelled out.
        <div className="rounded-md border border-border/60 bg-white divide-y divide-border/40">
          {[
            { compte: String(numero), nature: '', debit: e.debit, credit: e.credit, echeance: e.echeance, lettrage: e.lettrage, propre: true },
            ...e.contreparties.map((c) => ({ ...c, propre: false })),
          ].map((l, i) => (
            <div key={i} className={cn('px-2.5 py-1.5 text-xs', l.propre && 'bg-accent/[0.06] font-medium')}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate">
                  <span className="tabular-nums">{l.compte}</span>
                  {!!l.nature && <span className="text-muted-foreground"> · {l.nature}</span>}
                </span>
                <span className="flex-shrink-0 tabular-nums">
                  {fmtNum(l.debit || l.credit, 2)}{' '}
                  <span className="text-muted-foreground font-normal">{l.debit ? 'débit' : 'crédit'}</span>
                </span>
              </div>
              {(!!l.echeance || !!l.lettrage) && (
                <p className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                  {[l.echeance ? `Échéance ${jour(l.echeance)}` : '', l.lettrage ? `Lettrage ${l.lettrage}` : '']
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-md border border-border/60 bg-white overflow-x-auto">
          <table className="w-full text-xs" style={{ minWidth: 520 }}>
            <thead className="bg-primary/10 border-b border-primary/10">
              <tr className="text-[10px] uppercase tracking-wide text-primary/80">
                <th className="px-2.5 py-1.5 text-left font-semibold">Compte</th>
                <th className="px-2.5 py-1.5 text-left font-semibold">Libellé</th>
                <th className="px-2.5 py-1.5 text-right font-semibold">Débit</th>
                <th className="px-2.5 py-1.5 text-right font-semibold">Crédit</th>
                <th className="px-2.5 py-1.5 text-left font-semibold">Échéance</th>
                <th className="px-2.5 py-1.5 text-left font-semibold">Lettrage</th>
              </tr>
            </thead>
            <tbody>
              {/* The line of the compte itself first, so the pièce reads whole. */}
              <tr className="border-b border-border/40 bg-accent/[0.06] font-medium">
                <td className="px-2.5 py-1.5 tabular-nums whitespace-nowrap">{numero}</td>
                <td className="px-2.5 py-1.5">{e.libelle}</td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{cell(e.debit)}</td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{cell(e.credit)}</td>
                <td className="px-2.5 py-1.5 tabular-nums">{jour(e.echeance)}</td>
                <td className="px-2.5 py-1.5">{e.lettrage}</td>
              </tr>
              {e.contreparties.map((c, i) => (
                <tr key={i} className="border-b border-border/40 last:border-b-0">
                  <td className="px-2.5 py-1.5 whitespace-nowrap">
                    <span className="tabular-nums">{c.compte}</span>
                    {!!c.nature && <span className="text-muted-foreground"> · {c.nature}</span>}
                  </td>
                  <td className="px-2.5 py-1.5 text-muted-foreground">{c.libelle !== e.libelle ? c.libelle : ''}</td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums">{cell(c.debit)}</td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums">{cell(c.credit)}</td>
                  <td className="px-2.5 py-1.5 tabular-nums">{jour(c.echeance)}</td>
                  <td className="px-2.5 py-1.5">{c.lettrage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
