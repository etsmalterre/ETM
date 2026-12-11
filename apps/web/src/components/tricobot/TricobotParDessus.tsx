// Tricobot comes OVER the software (claude_doc/agents_autonomie.md §6), the
// one frame every agent of every Malterre app uses (Vincent 2026-12-11:
// « standardiser Tricobot et son action sur nos logiciels »). Its content
// is the agent's: the BL ennoblisseur (`TricobotPriseEnMain`), Expe's
// carrier invoices.
//
// The DETAIL goes dark (header, centre, right panel) while the list of cards
// on the left stays usable. Tricobot stands at the bottom left, big, and
// speaks in his red-ringed bubble; the document he read (the input that
// started him: a mail, a PDF) fills the right-hand side. A click on the veil
// lets the person read the detail: Tricobot waits in a pill at the bottom
// left (« Tricobot attend ta validation · Reprendre »); a gesture that would
// write in the detail brings him back instead (`garde`).
//
// Positions are read from the page:
//   [data-tricobot-liste]           the left list: the veil starts after it
//                                   (absent in stacked mode: the whole content);
//   [data-tricobot-cible="<id>"]    what he speaks about (the bubble starts
//                                   under it), else
//   [data-tricobot-ligne="<id>"]    its whole line;
// all followed every frame (scroll, resize, a drawer opening).

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Eye, FileText, Loader2, Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TricobotMascot } from '@/components/icons/TricobotMascot'
import { cn } from '@/lib/utils'

/** Room around a lit value. */
const PAD = 8
/** The app header (h-14). */
const HAUT_ENTETE = 56
const MASCOTTE = 160
const LARGEUR_TEXTE = 400
const LARGEUR_BULLE = 560
/** A document's panel never grows past a readable page. */
const LARGEUR_DOCUMENT_MAX = 860
/** Below this width the document has no room beside him. */
const LARGEUR_AVEC_DOCUMENT = 1000

export type Zone = { left: number; top: number; width: number; height: number }

const memes = (a: Zone[], b: Zone[]) =>
  a.length === b.length && a.every((r, i) => r.top === b[i].top && r.left === b[i].left && r.width === b[i].width && r.height === b[i].height)

const versZone = (r: DOMRect): Zone => ({ left: r.left, top: r.top, width: r.width, height: r.height })

/** The veiled zone and the lit targets, followed every frame. [zone, ...cibles] */
export function useZoneTricobot(cibles: readonly (string | number)[]): Zone[] {
  const [mesures, setMesures] = useState<Zone[]>([])
  const cle = [...new Set(cibles.map(String))].join(',')
  useLayoutEffect(() => {
    let raf = 0
    const ids = cle ? cle.split(',') : []
    const mesurer = () => {
      const liste = document.querySelector('[data-tricobot-liste]')?.getBoundingClientRect()
      const visible = liste && liste.width > 0
      const left = visible ? liste.right + 8 : 0
      const top = visible ? liste.top - 8 : HAUT_ENTETE
      const out: Zone[] = [{ left, top, width: window.innerWidth - left, height: window.innerHeight - top }]
      for (const id of ids) {
        const el = document.querySelector(`[data-tricobot-cible="${id}"]`) ?? document.querySelector(`[data-tricobot-ligne="${id}"]`)
        if (el) out.push(versZone(el.getBoundingClientRect()))
      }
      setMesures((prev) => (memes(prev, out) ? prev : out))
      raf = requestAnimationFrame(mesurer)
    }
    mesurer()
    return () => cancelAnimationFrame(raf)
  }, [cle])
  return mesures
}

/** A click that would WRITE (an action, a field, a status), as opposed to
 *  reading (scroll, hover, a tab). Elements of reading that happen to be
 *  buttons are marked `data-tricobot-lecture` (or are ARIA tabs). */
const ECRIT = 'button, a[href], input, select, textarea, label, [contenteditable="true"], [role="button"], [role="switch"], [role="checkbox"], [role="combobox"], [role="menuitem"], [role="option"]'
const LECTURE = '[role="tab"], [data-tricobot-lecture]'
function ecrit(cible: EventTarget | null): boolean {
  const el = cible instanceof Element ? cible : null
  if (!el) return false
  if (el.closest(LECTURE)) return false
  return !!el.closest(ECRIT)
}

/** Tricobot's speech bubble. */
export const BULLE_TRICOBOT = 'rounded-2xl bg-white p-4 shadow-2xl ring-2 ring-red-500'

/** The tail of his bubble, slanting down and left so the words come out
 *  of his mouth. Above the bubble (z-10) so its white base covers the bubble's
 *  red ring where they join; only the two outer edges are stroked. */
export function QueueBulle() {
  return (
    <svg className="absolute -left-[22px] bottom-[92px] z-10 h-[26px] w-[26px] overflow-visible" viewBox="0 0 26 26" aria-hidden>
      <path d="M26 0 L0 26 L26 16 Z" fill="white" />
      <path d="M24 1 L0 26 L24 16.8" fill="none" stroke="rgb(239 68 68)" strokeWidth={2} strokeLinejoin="round" />
    </svg>
  )
}

/** « Mon raisonnement »: how he got there, in numbered steps a person can check. */
export function EtapesRaisonnement({ etapes }: { etapes: ReactNode[] }) {
  return (
    <ol className="mt-1 space-y-1">
      {etapes.map((e, i) => (
        <li key={i} className="flex gap-2 text-sm">
          <span className="mt-0.5 h-4 w-4 flex-shrink-0 rounded-full bg-zinc-200 text-[10px] font-semibold flex items-center justify-center text-muted-foreground">{i + 1}</span>
          <span className="min-w-0">{e}</span>
        </li>
      ))}
    </ol>
  )
}

/** The document he read, on the right: its navy head (« Le BL que j'ai lu »,
 *  « La facture que j'ai lue »), then its body on grey. */
export function PanneauDocument({ titre, sousTitre, onAgrandir, children }: {
  titre: string
  sousTitre?: ReactNode
  /** « Agrandir »: the document alone, as large as the screen allows. */
  onAgrandir?: () => void
  children: ReactNode
}) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl bg-white shadow-2xl ring-1 ring-black/10">
      <div className="flex-shrink-0 flex items-center gap-2.5 border-b-2 border-gold bg-primary px-4 py-2.5">
        <div className="h-8 w-8 flex-shrink-0 rounded-lg flex items-center justify-center bg-gold text-gold-foreground shadow-sm"><FileText className="h-[18px] w-[18px]" /></div>
        <div className="min-w-0 flex-1">
          <p className="text-base font-heading font-bold tracking-tight truncate text-primary-foreground">{titre}</p>
          {sousTitre && <p className="text-xs text-white/70 truncate">{sousTitre}</p>}
        </div>
        {onAgrandir && (
          <Button variant="ghost" size="icon" className="h-8 w-8 flex-shrink-0 text-white/80 hover:bg-white/15 hover:text-white" title="Agrandir le document" onClick={onAgrandir}>
            <Maximize2 className="h-4 w-4" />
          </Button>
        )}
      </div>
      <div className="flex-1 min-h-0 flex flex-col gap-3 bg-zinc-100 p-3">{children}</div>
    </div>
  )
}

/** He would not have done it alone (his point is an « aide »): said loud, at
 *  the top of what he proposes, with why. When he would have done it alone
 *  he says nothing about it: silence is autonomy (Vincent 2026-12-11). The
 *  person's validation then asks `QuestionDiscernement`. */
export function DouteTricobot({ doutes }: { doutes: readonly string[] }) {
  return (
    <div className="mt-3 rounded-lg border-2 border-red-500 bg-red-50 px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-sm font-bold text-red-700">
        <AlertTriangle className="h-4 w-4 flex-shrink-0" />Je ne l’aurais pas fait seul
      </p>
      {doutes.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-sm text-red-700">
          {doutes.map((d, i) => <li key={i} className="border-l-2 border-red-300 pl-2">{d}</li>)}
        </ul>
      )}
      <p className="mt-1.5 text-xs text-red-700/80">Quand tu auras tranché, dis-moi si j’ai bien fait de te demander.</p>
    </div>
  )
}

/** « Ai-je bien fait de te demander ? » (the Discernement measure,
 *  agents_autonomie.md §2), asked apart from what the person decided: a right
 *  proposal can still have been worth asking about. Non requires its why. */
export function QuestionDiscernement({ quoi, onChanger, pending = false, libelle = 'Envoyer à Tricobot', champ, onEnvoyer }: {
  /** What the person decided, said back (« tu valides la facture telle qu'elle est maintenant »). */
  quoi: ReactNode
  onChanger: () => void
  pending?: boolean
  libelle?: string
  /** Props spread on the textarea (an app's `SANS_AUTOFILL`). */
  champ?: Record<string, unknown>
  onEnvoyer: (avis: { justifie: boolean; pourquoi: string }) => void
}) {
  const [justifie, setJustifie] = useState<boolean | null>(null)
  const [pourquoi, setPourquoi] = useState('')
  return (
    <div className="mt-3 rounded-lg border border-red-200 bg-red-50/60 p-3 space-y-2">
      <p className="text-xs text-muted-foreground">
        D’accord, <span className="font-semibold text-foreground">{quoi}</span>.{' '}
        <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={onChanger}>Changer</button>
      </p>
      {/* The question and its answer on one line: the text wraps, the buttons stay beside it. */}
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-semibold">Ai-je bien fait de te demander ?</p>
        <Button size="sm" variant={justifie === true ? 'default' : 'outline'} className="h-7 flex-shrink-0 px-3 text-xs" onClick={() => setJustifie(true)}>Oui</Button>
        <Button size="sm" variant={justifie === false ? 'default' : 'outline'} className="h-7 flex-shrink-0 px-3 text-xs" onClick={() => setJustifie(false)}>Non</Button>
      </div>
      {justifie !== null && (
        <textarea
          {...champ}
          rows={2}
          autoFocus
          value={pourquoi}
          onChange={(e) => setPourquoi(e.target.value)}
          placeholder={justifie ? 'Qu’est-ce qui rendait ce cas douteux ? (facultatif)' : 'Qu’est-ce qui m’aurait permis de décider seul ? (obligatoire)'}
          className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-y"
        />
      )}
      <div className="flex justify-end">
        <Button
          size="sm" className="h-7 px-3 text-xs"
          disabled={pending || justifie === null || (justifie === false && !pourquoi.trim())}
          onClick={() => onEnvoyer({ justifie: justifie!, pourquoi: pourquoi.trim() })}
        >
          {pending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}{libelle}
        </Button>
      </div>
    </div>
  )
}

/** The pill he waits in while the person reads the detail. */
export function PastilleTricobot({ onReprendre, className, style }: { onReprendre: () => void; className?: string; style?: React.CSSProperties }) {
  return (
    <button
      type="button"
      data-tricobot-pastille
      onClick={onReprendre}
      className={cn('flex items-center gap-2 rounded-full bg-white py-1.5 pl-1.5 pr-4 shadow-2xl ring-2 ring-red-500 transition-transform hover:scale-[1.02] animate-in slide-in-from-bottom-4 fade-in-0 duration-300', className)}
      style={style}
      title="Reprendre"
    >
      <TricobotMascot className="h-12 w-12" />
      <span className="text-left leading-tight">
        <span className="block text-[11px] font-bold uppercase tracking-wide text-red-600">Tricobot attend ta validation</span>
        <span className="block text-sm font-semibold text-foreground underline underline-offset-2">Reprendre</span>
      </span>
    </button>
  )
}

export function TricobotParDessus({
  cibles = [], label, consultation, onConsultation, garde = true, document: doc, bulle, hauteurBulle = 640, children,
}: {
  /** What he speaks about (`data-tricobot-cible` / `-ligne`): his bubble starts under it. */
  cibles?: readonly (string | number)[]
  /** Read by a screen reader: « Tricobot a pris la main sur cette commande ». */
  label: string
  /** The person reads the detail: only the pill shows. */
  consultation: boolean
  onConsultation: (c: boolean) => void
  /** While consulting, a gesture that would write in the detail brings him back. */
  garde?: boolean
  /** The document he read, drawn on the right when there is room (`PanneauDocument`). */
  document?: ReactNode
  /** His bubble's content; `avecDocument` says whether the document is beside him. */
  bulle: (ctx: { avecDocument: boolean }) => ReactNode
  /** The bubble's expected height: it starts higher when the detail is short. */
  hauteurBulle?: number
  /** Dialogs of his gestures, outside the veiled zone (they centre on the screen). */
  children?: ReactNode
}) {
  /** When a writing gesture brought him back: the rest of that click must not land on the veil. */
  const retourLe = useRef(0)
  const [zone, ...lumieres] = useZoneTricobot(cibles)

  // While consulting: catch every writing gesture inside the detail before it acts.
  useEffect(() => {
    if (!consultation || !zone || !garde) return
    const dedans = (x: number, y: number) => x >= zone.left && x <= zone.left + zone.width && y >= zone.top && y <= zone.top + zone.height
    const pointeur = (e: MouseEvent | PointerEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-tricobot-pastille]')) return
      if (!dedans(e.clientX, e.clientY) || !ecrit(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.type === 'pointerdown') { retourLe.current = Date.now(); onConsultation(false) }
    }
    const focus = (e: FocusEvent) => {
      const el = e.target as Element | null
      if (!el?.getBoundingClientRect || el.closest('[data-tricobot-pastille]')) return
      const r = el.getBoundingClientRect()
      if (!dedans(r.left + r.width / 2, r.top + r.height / 2) || !ecrit(el)) return
      ;(el as HTMLElement).blur?.()
      onConsultation(false)
    }
    window.addEventListener('pointerdown', pointeur, true)
    window.addEventListener('mousedown', pointeur, true)
    window.addEventListener('click', pointeur, true)
    window.addEventListener('focusin', focus, true)
    return () => {
      window.removeEventListener('pointerdown', pointeur, true)
      window.removeEventListener('mousedown', pointeur, true)
      window.removeEventListener('click', pointeur, true)
      window.removeEventListener('focusin', focus, true)
    }
  }, [consultation, garde, onConsultation, zone?.left, zone?.top, zone?.width, zone?.height])

  if (!zone) return null

  if (consultation) {
    // Reading the detail: only the pill, at the bottom left of the detail.
    return createPortal(
      <PastilleTricobot
        onReprendre={() => onConsultation(false)}
        className="fixed z-[45]"
        style={{ left: zone.left + 16, top: zone.top + zone.height - 76 }}
      />,
      window.document.body,
    )
  }

  // Inside the zone: the document on the right when there is room, Tricobot and
  // his bubble under the lit targets on the left.
  const avecDocument = !!doc && zone.width >= LARGEUR_AVEC_DOCUMENT
  const gauche = 16
  const largeurTexte = Math.min(LARGEUR_TEXTE, zone.width * 0.34)
  // A document is to read, figures to compare: its panel takes all the width
  // the bubble leaves. Wide enough, Chrome's viewer shows its zoom buttons.
  const largeurDocument = !avecDocument ? 0
    : Math.max(largeurTexte, Math.min(LARGEUR_DOCUMENT_MAX, zone.width - (gauche + MASCOTTE + LARGEUR_BULLE) - 2 * 16))
  const largeurParole = Math.min(MASCOTTE + LARGEUR_BULLE, zone.width - largeurDocument - 3 * 16)
  const basCibles = lumieres.length ? Math.max(...lumieres.map((r) => r.top + r.height)) - zone.top : 80
  const haut = Math.max(16, Math.min(basCibles + PAD + 20, zone.height - hauteurBulle))

  return createPortal(
    <>
      <div
        className="fixed z-[45] animate-in fade-in-0 duration-300"
        style={{ left: zone.left, top: zone.top, width: zone.width, height: zone.height }}
        role="dialog"
        aria-modal
        aria-label={label}
      >
        {/* The veil over the detail: a click on it = look at the detail. */}
        <div
          className="absolute inset-0 rounded-xl bg-slate-900/70 cursor-pointer"
          title="Clique pour regarder le détail"
          onClick={() => { if (Date.now() - retourLe.current > 500) onConsultation(true) }}
        />
        {/* How to look under the veil, said once, discreetly; centred in what the document leaves of the veil. */}
        <p
          className="pointer-events-none absolute bottom-3 -translate-x-1/2 whitespace-nowrap flex items-center gap-1.5 rounded-full bg-slate-900/50 px-3 py-1 text-xs text-white/80"
          style={{ left: (zone.width - (largeurDocument ? largeurDocument + 16 : 0)) / 2 }}
        >
          <Eye className="h-3.5 w-3.5" />Clique sur le fond pour regarder le détail
        </p>

        {/* Tricobot speaking: he stands on the left, at the foot of his bubble. */}
        <div className="absolute flex items-end" style={{ left: gauche, top: haut, width: largeurParole }}>
          <TricobotMascot className="relative z-10 -mb-4 h-40 w-40 flex-shrink-0 drop-shadow-2xl animate-in slide-in-from-left-6 fade-in-0 duration-500" />
          <div className="relative -ml-3 min-w-0 flex-1">
            <QueueBulle />
            <div className={cn(BULLE_TRICOBOT, 'relative overflow-y-auto scrollbar-transparent')} style={{ maxHeight: zone.height - haut - 16 }}>
              {bulle({ avecDocument })}
            </div>
          </div>
        </div>

        {/* The document he read, where the right-hand panel was. */}
        {avecDocument && (
          <div className="absolute bottom-4 right-4 top-4 animate-in slide-in-from-right-6 fade-in-0 duration-500" style={{ width: largeurDocument }}>
            {doc}
          </div>
        )}
      </div>
      {children}
    </>,
    window.document.body,
  )
}
