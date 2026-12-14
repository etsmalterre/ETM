// RH › Employés › Suivi — the dated, append-only record of what happened with
// an employee (meetings, announcements, warnings, letters). An entry is never
// edited or deleted — the database refuses it; a mistake is corrected by a
// « rectificatif » entry pointing at the original. Rules and hash chain:
// apps/api/src/lib/rh-suivi.ts.
//
// The tab is a list of cards reduced to their title, newest first (Vincent
// 2026-12-14: a signed interview printed its whole text here, two long blocks
// per person and per campaign, and a warning got lost among them). A click
// opens the event in a window (mps_designer § 18.D, a record's detail): what
// was said, who was there, the attachments, the seal, the event it rectifies,
// and « Rectifier ». A signed interview read without the Entretiens tab comes
// from the API as its card only (`reserve`).

import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CalendarDays,
  FileDown,
  FilePen,
  FileText,
  GraduationCap,
  Info,
  Loader2,
  Lock,
  Mail,
  MessagesSquare,
  NotebookPen,
  Paperclip,
  Plus,
  Save,
  Stethoscope,
  StickyNote,
  Upload,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PopoverSelect } from '@/components/ui/popover-select'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { apiFetch, API_URL } from '@/lib/api'
import { formatFileSize } from '@/lib/email'
import { cn } from '@/lib/utils'
import {
  TYPES_EVENEMENT,
  formatDateFr,
  libelleType,
  pieceUrl,
  todayIso,
  type Evenement,
  type TypeEvenement,
} from '@/lib/rh'

const inputClass = 'w-full h-9 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'
const MAX_PIECE_BYTES = 15 * 1024 * 1024
const MAX_PIECES = 10

const ICONES: Record<string, LucideIcon> = {
  entretien: MessagesSquare,
  information: Info,
  avertissement: AlertTriangle,
  formation: GraduationCap,
  medical: Stethoscope,
  courrier: Mail,
  note: StickyNote,
  rectificatif: FilePen,
}

/** §7 card colours: a warning is the only red, a rectificatif is muted. */
function tonDe(type: string): { bord: string; fond: string; icone: string } {
  if (type === 'avertissement') return { bord: 'border-l-destructive/60', fond: 'bg-destructive/10', icone: 'text-destructive/70' }
  if (type === 'rectificatif') return { bord: 'border-l-border', fond: 'bg-muted', icone: 'text-muted-foreground' }
  return { bord: 'border-l-amber-400/60', fond: 'bg-amber-400/10', icone: 'text-amber-600' }
}

const frDateHeure = (iso: string) =>
  new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })

/** The line under an event's title, on its card and in its window. */
const sousTitre = (e: Evenement) => `${formatDateFr(e.dateEvenement)} · ${libelleType(e.type)} · N° ${e.id}`

/** The body of the fiche's « Suivi » tab: its actions, then the events (no
 *  card around them: the tab already names them). */
export function SuiviCard({ employeId }: { employeId: number }) {
  const [creation, setCreation] = useState<{ rectifie: Evenement | null } | null>(null)
  const [ouvertId, setOuvertId] = useState<number | null>(null)

  const { data: evenements, isLoading, isError } = useQuery<Evenement[]>({
    queryKey: ['rh', 'evenements', employeId],
    queryFn: () => apiFetch(`/rh/employes/${employeId}/evenements`),
    retry: false,
  })
  // Another fiche: its window is not this one's.
  useEffect(() => { setOuvertId(null) }, [employeId])

  const parId = useMemo(() => new Map((evenements ?? []).map((e) => [e.id, e])), [evenements])
  const ouvert = ouvertId !== null ? parId.get(ouvertId) ?? null : null

  return (
    <>
      <div className="space-y-2">
        <div className="flex items-center justify-end gap-1">
            {!!evenements?.length && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7"
                title="Exporter le dossier de suivi en PDF (avec vérification d’intégrité)"
                onClick={() => window.open(`${API_URL}/rh/employes/${employeId}/evenements/export.pdf`, '_blank')}
              >
                <FileDown className="h-3.5 w-3.5 sm:mr-1.5" />
                <span className="hidden sm:inline">Exporter</span>
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-accent hover:text-accent hover:bg-accent/10"
              title="Nouvel événement"
              onClick={() => setCreation({ rectifie: null })}
            >
              <Plus className="h-3.5 w-3.5 sm:mr-1" />
              <span className="hidden sm:inline">Nouvel événement</span>
            </Button>
        </div>
          {isLoading ? (
            <div className="h-16 bg-muted animate-pulse rounded" />
          ) : isError ? (
            <p className="text-sm text-destructive flex items-center gap-1.5"><AlertCircle className="h-4 w-4" />Le suivi n’a pas pu être chargé.</p>
          ) : !evenements?.length ? (
            <p className="text-sm text-muted-foreground italic">
              Aucun événement. Entretiens, annonces, avertissements, courriers : chaque événement est daté et ne peut plus être modifié une fois enregistré.
            </p>
          ) : (
            evenements.map((e) => (
              <EvenementCard key={e.id} evenement={e} onOuvrir={() => setOuvertId(e.id)} />
            ))
          )}
      </div>

      <EvenementDetailDialog
        employeId={employeId}
        evenement={ouvert}
        parId={parId}
        onOuvrir={setOuvertId}
        onClose={() => setOuvertId(null)}
        onRectifier={(e) => { setOuvertId(null); setCreation({ rectifie: e }) }}
      />

      <EvenementDialog
        open={creation !== null}
        employeId={employeId}
        rectifie={creation?.rectifie ?? null}
        onClose={() => setCreation(null)}
      />
    </>
  )
}

/** An event in the list: its title, when, what kind, its number. The rest is one click away. */
function EvenementCard({ evenement: e, onOuvrir }: { evenement: Evenement; onOuvrir: () => void }) {
  const Icone = ICONES[e.type] ?? StickyNote
  const ton = tonDe(e.type)
  const nb = e.pieces.length
  return (
    <div
      role="button"
      tabIndex={0}
      title="Ouvrir l’événement"
      onClick={onOuvrir}
      onKeyDown={(ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return
        ev.preventDefault()
        onOuvrir()
      }}
      className={cn(
        'rounded-lg border-l-4 border border-border/60 bg-zinc-100/80 p-3 cursor-pointer select-none transition-colors',
        'hover:bg-zinc-100 hover:border-accent/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        ton.bord,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className={cn('h-7 w-7 rounded-md flex items-center justify-center flex-shrink-0', ton.fond)}>
            <Icone className={cn('h-3.5 w-3.5', ton.icone)} />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-medium break-words">{e.titre}</p>
            <p className="text-[11px] text-muted-foreground">{sousTitre(e)}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {nb > 0 && (
            <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground tabular-nums" title={`${nb} pièce${nb > 1 ? 's' : ''} jointe${nb > 1 ? 's' : ''}`}>
              <Paperclip className="h-3 w-3" />{nb}
            </span>
          )}
          {e.rectifiePar.length > 0 && (
            // A state, never an action due: neutral (it was amber).
            <Badge variant="outline" className="text-[10px] py-0 bg-card text-muted-foreground">
              Rectifié par N° {e.rectifiePar.join(', ')}
            </Badge>
          )}
        </div>
      </div>
    </div>
  )
}

// ── The event's window (§ 18.D: navy band, zinc body of white cards, zinc footer) ──

function BlocDetail({ icon: Icon, titre, children }: { icon: LucideIcon; titre: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border/60 bg-card p-3 shadow-sm">
      <div className="flex items-center gap-2 mb-2">
        <Icon className="h-4 w-4 text-accent" />
        <h3 className="text-sm font-semibold">{titre}</h3>
      </div>
      {children}
    </div>
  )
}

/** Another event of the same Suivi, one click away: the one this one rectifies, or its rectificatif. */
function LienEvenement({ prefixe, cible, onOuvrir }: { prefixe: string; cible: Evenement; onOuvrir: () => void }) {
  return (
    <button
      type="button"
      onClick={onOuvrir}
      title={`Ouvrir l’événement N° ${cible.id}`}
      className="w-full flex items-start gap-2 rounded-lg border border-border/60 bg-card px-3 py-2 text-left shadow-sm transition-colors hover:border-accent/40"
    >
      <FilePen className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
      <span className="min-w-0 text-xs text-muted-foreground">
        {prefixe} N° {cible.id} du {formatDateFr(cible.dateEvenement)} : <span className="text-foreground">« {cible.titre} »</span>
      </span>
    </button>
  )
}

function EvenementDetailDialog({ employeId, evenement: e, parId, onOuvrir, onClose, onRectifier }: {
  employeId: number
  /** null = closed. */
  evenement: Evenement | null
  parId: Map<number, Evenement>
  onOuvrir: (id: number) => void
  onClose: () => void
  onRectifier: (e: Evenement) => void
}) {
  if (!e) return null
  const Icone = ICONES[e.type] ?? StickyNote
  const rectifie = e.rectifie !== null ? parId.get(e.rectifie) ?? null : null
  const rectificatifs = e.rectifiePar.map((id) => parId.get(id)).filter((x): x is Evenement => !!x)
  const boutonBande = 'text-white/80 hover:bg-white/15 hover:text-white'
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-2xl p-0 border-0 bg-primary overflow-hidden max-h-[90dvh] flex flex-col">
        <div className="flex-shrink-0 flex items-center gap-2.5 border-b-2 border-gold bg-primary px-4 py-2.5 rounded-t-lg">
          <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center shadow-sm bg-gold text-gold-foreground">
            <Icone className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground" title={e.titre}>{e.titre}</h2>
            <p className="text-xs text-white/70 truncate">{sousTitre(e)}</p>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {e.type !== 'rectificatif' && !e.reserve && (
              <Button
                variant="ghost"
                size="sm"
                className={cn('px-2', boutonBande)}
                title="Corriger cet événement par un rectificatif (l’original reste inchangé)"
                onClick={() => onRectifier(e)}
              >
                <FilePen className="h-3.5 w-3.5 sm:mr-1.5" />
                <span className="hidden sm:inline">Rectifier</span>
              </Button>
            )}
            <Button variant="ghost" size="icon" className={cn('h-8 w-8', boutonBande)} title="Fermer" onClick={onClose}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto bg-zinc-100 p-4 space-y-3 scrollbar-transparent">
          {rectifie && <LienEvenement prefixe="Rectifie l’événement" cible={rectifie} onOuvrir={() => onOuvrir(rectifie.id)} />}
          {rectificatifs.map((r) => (
            <LienEvenement key={r.id} prefixe="Rectifié par l’événement" cible={r} onOuvrir={() => onOuvrir(r.id)} />
          ))}

          {e.reserve ? (
            <BlocDetail icon={Lock} titre="Contenu réservé">
              <p className="text-sm text-muted-foreground">
                Le texte et le document signé de cet entretien se lisent dans l’onglet Entretiens de la fiche, que votre compte n’ouvre pas.
              </p>
            </BlocDetail>
          ) : (
            <>
              {e.presents.trim() && (
                <BlocDetail icon={Users} titre="Personnes présentes">
                  <p className="text-sm">{e.presents}</p>
                </BlocDetail>
              )}
              <BlocDetail icon={FileText} titre="Compte rendu">
                <p className="text-sm whitespace-pre-line break-words">{e.contenu}</p>
              </BlocDetail>
              {e.pieces.length > 0 && (
                <BlocDetail icon={Paperclip} titre="Pièces jointes">
                  <div className="flex flex-wrap gap-1.5">
                    {e.pieces.map((p) => (
                      <a
                        key={p.id}
                        href={pieceUrl(employeId, e, p)}
                        target="_blank"
                        rel="noreferrer"
                        title={`SHA-256 ${p.sha256}`}
                        className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-white px-2 py-0.5 text-[11px] hover:border-accent/50 hover:text-accent transition-colors max-w-full"
                      >
                        <Paperclip className="h-3 w-3 flex-shrink-0" />
                        <span className="truncate">{p.nom}</span>
                        <span className="text-muted-foreground flex-shrink-0">{formatFileSize(p.taille)}</span>
                      </a>
                    ))}
                  </div>
                </BlocDetail>
              )}
            </>
          )}
        </div>

        <div className="flex-shrink-0 flex items-center gap-3 border-t border-border/60 bg-zinc-200 px-4 py-3 rounded-b-lg">
          <p className="min-w-0 text-[11px] text-muted-foreground flex items-center gap-1 cursor-pointer" title={`Empreinte ${e.hash}`}>
            <Lock className="h-3 w-3 flex-shrink-0" />
            <span className="truncate">Enregistré le {frDateHeure(e.creeLe)} par {e.creePar}</span>
          </p>
          <div className="ml-auto flex items-center gap-2 flex-shrink-0">
            <Button variant="outline" onClick={onClose}><X className="h-3.5 w-3.5 mr-1.5" />Fermer</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface Draft {
  dateEvenement: string
  type: TypeEvenement
  titre: string
  presents: string
  contenu: string
}

const TYPE_OPTIONS = TYPES_EVENEMENT.map((t, i) => ({ id: i + 1, primary: t.label }))

function draftVide(rectifie: Evenement | null): Draft {
  return {
    dateEvenement: todayIso(),
    type: rectifie ? 'rectificatif' : 'entretien',
    titre: rectifie ? `Rectificatif — ${rectifie.titre}` : '',
    presents: '',
    contenu: '',
  }
}

function EvenementDialog({ open, employeId, rectifie, onClose }: {
  open: boolean
  employeId: number
  rectifie: Evenement | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<Draft>(() => draftVide(rectifie))
  const [pieces, setPieces] = useState<File[]>([])
  const [erreur, setErreur] = useState<string | null>(null)
  const [confirmAbandon, setConfirmAbandon] = useState(false)
  const initialRef = useRef<Draft>(draft)

  // Fresh form on every open.
  useEffect(() => {
    if (!open) return
    const d = draftVide(rectifie)
    initialRef.current = d
    setDraft(d)
    setPieces([])
    setErreur(null)
  }, [open, rectifie])

  const dirty = pieces.length > 0 || JSON.stringify(draft) !== JSON.stringify(initialRef.current)
  const estRectificatif = rectifie !== null

  const save = useMutation({
    mutationFn: async () => {
      const fd = new FormData()
      fd.append('donnees', JSON.stringify({
        ...draft,
        titre: draft.titre.trim(),
        presents: draft.presents.trim(),
        contenu: draft.contenu.trim(),
        rectifie: rectifie?.id ?? null,
      }))
      for (const f of pieces) fd.append('pieces', f)
      const res = await fetch(`${API_URL}/rh/employes/${employeId}/evenements`, { method: 'POST', body: fd, credentials: 'include' })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(body?.message ?? `Erreur HTTP ${res.status}`)
      }
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rh', 'evenements', employeId] })
      onClose()
    },
    onError: (err) => setErreur(err instanceof Error ? err.message : 'L’enregistrement a échoué.'),
  })

  const fermer = () => {
    if (save.isPending) return
    if (dirty) setConfirmAbandon(true)
    else onClose()
  }

  const ajouterPieces = (files: FileList | null) => {
    if (!files) return
    setErreur(null)
    const next = [...pieces]
    for (const f of Array.from(files)) {
      if (f.size > MAX_PIECE_BYTES) { setErreur(`« ${f.name} » dépasse 15 Mo.`); continue }
      if (next.length >= MAX_PIECES) { setErreur(`${MAX_PIECES} pièces jointes au maximum.`); break }
      next.push(f)
    }
    setPieces(next)
  }

  const valide = draft.titre.trim() !== '' && draft.contenu.trim() !== '' && /^\d{4}-\d{2}-\d{2}$/.test(draft.dateEvenement)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const typeId = TYPES_EVENEMENT.findIndex((t) => t.cle === draft.type) + 1

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => { if (!o) fermer() }}>
        <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto" onClose={fermer}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {estRectificatif ? <FilePen className="h-5 w-5 text-accent" /> : <NotebookPen className="h-5 w-5 text-accent" />}
              {estRectificatif ? 'Rectificatif' : 'Nouvel événement'}
            </DialogTitle>
          </DialogHeader>

          <div className="mt-4 space-y-3">
            {rectifie && (
              <div className="rounded-md border border-border/60 bg-zinc-100/80 px-3 py-2 text-xs text-muted-foreground">
                Corrige l’événement N° {rectifie.id} du {formatDateFr(rectifie.dateEvenement)} — « {rectifie.titre} ». L’original reste tel quel ; les deux seront liés.
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Date de l’événement" icon={CalendarDays}>
                <input
                  type="date"
                  className={inputClass}
                  value={draft.dateEvenement}
                  max={todayIso()}
                  onChange={(e) => set('dateEvenement', e.target.value)}
                />
              </Field>
              <Field label="Type" icon={BookOpen}>
                {estRectificatif ? (
                  <div className={cn(inputClass, 'flex items-center text-muted-foreground')}>Rectificatif</div>
                ) : (
                  <PopoverSelect
                    hideEmpty
                    value={typeId}
                    onChange={(id) => set('type', TYPES_EVENEMENT[id - 1].cle)}
                    options={TYPE_OPTIONS.filter((o) => o.primary !== 'Rectificatif')}
                  />
                )}
              </Field>
              <div className="col-span-full">
                <Field label="Titre">
                  <input className={inputClass} value={draft.titre} maxLength={200} onChange={(e) => set('titre', e.target.value)} placeholder="Ex. Entretien — évolution du poste" />
                </Field>
              </div>
              <div className="col-span-full">
                <Field label="Personnes présentes" icon={Users}>
                  <input className={inputClass} value={draft.presents} maxLength={500} onChange={(e) => set('presents', e.target.value)} placeholder="Ex. Vincent Malterre, le salarié" />
                </Field>
              </div>
              <div className="col-span-full">
                <Field label="Compte rendu">
                  <textarea
                    rows={9}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
                    value={draft.contenu}
                    maxLength={20000}
                    onChange={(e) => set('contenu', e.target.value)}
                    placeholder="Les faits : ce qui a été dit, par qui, ce qui a été proposé, les réactions. Pas d’opinion."
                  />
                </Field>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                <Paperclip className="h-3 w-3" />Pièces jointes <span className="font-normal">(compte rendu signé, email envoyé, courrier…)</span>
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {pieces.map((f, i) => (
                  <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-zinc-100/80 px-2 py-0.5 text-xs max-w-full">
                    <span className="truncate">{f.name}</span>
                    <span className="text-muted-foreground flex-shrink-0">{formatFileSize(f.size)}</span>
                    <button type="button" className="rounded hover:bg-destructive/15 hover:text-destructive p-0.5" title="Retirer" onClick={() => setPieces((ps) => ps.filter((_, j) => j !== i))}>
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                <label className="cursor-pointer">
                  <input
                    type="file"
                    multiple
                    className="hidden"
                    onClick={(e) => { (e.target as HTMLInputElement).value = '' }}
                    onChange={(e) => ajouterPieces(e.target.files)}
                  />
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-border px-2.5 py-1 text-xs text-muted-foreground hover:border-accent/50 hover:text-accent transition-colors">
                    <Upload className="h-3.5 w-3.5" />Ajouter un fichier
                  </span>
                </label>
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <Lock className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
              <span>
                Une fois enregistré, cet événement ne pourra plus être modifié ni supprimé, pièces jointes comprises. Une erreur se corrige par un rectificatif.
              </span>
            </div>

            {erreur && (
              <p className="flex items-center gap-1.5 text-sm text-destructive"><AlertCircle className="h-4 w-4 flex-shrink-0" />{erreur}</p>
            )}
          </div>

          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={fermer} disabled={save.isPending}>Annuler</Button>
            <Button onClick={() => { setErreur(null); save.mutate() }} disabled={!valide || save.isPending}>
              {save.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
              Enregistrer définitivement
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmAbandon}
        title="Abandonner la saisie"
        description="Le texte et les pièces jointes saisis seront perdus."
        confirmLabel="Abandonner"
        onCancel={() => setConfirmAbandon(false)}
        onConfirm={() => { setConfirmAbandon(false); onClose() }}
      />
    </>
  )
}

function Field({ label, icon: Icon, children }: { label: string; icon?: LucideIcon; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
        {Icon && <Icon className="h-3 w-3" />}{label}
      </label>
      {children}
    </div>
  )
}
