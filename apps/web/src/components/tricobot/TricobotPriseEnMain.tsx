// Tricobot takes over an order (claude_doc/agents_autonomie.md §6).
//
// Not a panel in the page: Tricobot comes OVER the software (Vincent,
// 2026-11-05 — « une vraie nouvelle entité qui vient par-dessus le
// logiciel »). The frame (veil, mascot, bubble, document, pill) is
// `TricobotParDessus`, shared with every agent since 2026-12-11; this file is
// the BL ennoblisseur's content: the rolls he read, his reasoning, his
// gestures, the BL's mail on the right.
//
// His bubble starts under [data-tricobot-cible="<id>"] (the délai on the line
// card), else [data-tricobot-ligne="<id>"] (the whole line).
// A click on the veil lets the person look at the order first.

import { useEffect, useState, type ReactNode } from 'react'
import { AlertCircle, Check, FileText, Loader2, Mail, Pencil, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { fmtNum } from '@/lib/format'
import {
  GesteDialog, lireReception, MailTricobotDialog, messageErreur, urlFichierMail, useGeste, useMailLu,
  type Geste, type SaisieTricobot,
} from './SaisiesTricobot'
import { DouteTricobot, EtapesRaisonnement, PanneauDocument, QuestionDiscernement, TricobotParDessus } from './TricobotParDessus'

/** One tab of the BL panel when an order holds several BLs: its OF / bordereau, read from its mail. */
function OngletBl({ runId, rang, actif, onClick }: { runId: string; rang: number; actif: boolean; onClick: () => void }) {
  const q = useMailLu(runId)
  const of = q.data?.sujet.match(/OF\s*N\S*\s*(\d+)/i)?.[1] ?? null
  const nom = q.data?.bl?.bordereau ? `BL ${q.data.bl.bordereau}` : of ? `OF ${of}` : `BL ${rang}`
  return (
    <button type="button" onClick={onClick} title={q.data?.sujet}
      className={cn('flex items-center gap-1 px-2.5 py-1 text-xs rounded-md transition-colors', actif ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10')}>
      <FileText className="h-3.5 w-3.5" />{nom}
    </button>
  )
}

/** The BL Tricobot read, where the right-hand panel was. */
function MailPanneau({ runId, runs = [], onRun }: {
  runId: string | null
  /** Several BLs on one order: every one of them, in the bubble's order, as tabs. */
  runs?: string[]; onRun?: (r: string) => void
}) {
  const q = useMailLu(runId)
  // The mail is its document (several scanned pages = several files).
  const fichiers = q.data?.fichiers ?? []
  const [page, setPage] = useState(0)
  /** « Agrandir »: the document alone, as large as the screen allows (§18.B viewer). */
  const [grand, setGrand] = useState(false)
  const fichier = fichiers[Math.min(page, fichiers.length - 1)] ?? null
  if (!q.data) {
    return (
      <PanneauDocument titre="Le BL que j’ai lu" sousTitre="…">
        {q.isLoading && <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-accent" /></div>}
        {q.isError && <p className="text-sm text-destructive">{messageErreur(q.error)}</p>}
      </PanneauDocument>
    )
  }
  return (
    <PanneauDocument
      titre="Le BL que j’ai lu"
      sousTitre={q.data.bl?.bordereau ? `BL ${q.data.bl.bordereau}` : q.data.sujet}
      onAgrandir={fichier && runId ? () => setGrand(true) : undefined}
    >
      {fichier && runId && (
        <Dialog open={grand} onOpenChange={setGrand}>
          <div className="relative z-50 w-[80vw] max-w-6xl h-[95vh]" onClick={(e) => e.stopPropagation()}>
            <iframe src={urlFichierMail(runId, fichier.n)} className="w-full h-full rounded-lg bg-white" title={fichier.nom} />
            <Button variant="ghost" size="icon" className="absolute -right-11 top-0 h-9 w-9 text-white/80 hover:bg-white/15 hover:text-white" title="Fermer" onClick={() => setGrand(false)}>
              <X className="h-5 w-5" />
            </Button>
          </div>
        </Dialog>
      )}
      {runs.length > 1 && onRun && (
        <div className="flex-shrink-0 flex flex-wrap items-center gap-1 rounded-lg border bg-white p-1 shadow-sm">
          {runs.map((r, i) => <OngletBl key={r} runId={r} rang={i + 1} actif={r === runId} onClick={() => onRun(r)} />)}
        </div>
      )}
      <div className="flex-shrink-0 rounded-lg border bg-white p-3 shadow-sm">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Le mail · {q.data.de.replace(/<.*>/, '').trim() || q.data.de}</p>
        <p className="text-xs text-muted-foreground">Reçu le {new Date(q.data.date).toLocaleString('fr-FR')}</p>
        <p className="mt-1 text-sm font-medium truncate" title={q.data.sujet}>{q.data.sujet}</p>
        {fichiers.length > 1 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {fichiers.map((x, i) => (
              <button key={x.n} type="button" onClick={() => setPage(i)} title={x.nom}
                className={cn('px-2 py-0.5 text-xs rounded-md transition-colors', i === page ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10')}>
                Page {i + 1}
              </button>
            ))}
          </div>
        )}
      </div>
      {fichier && runId
        ? <iframe key={fichier.n} src={urlFichierMail(runId, fichier.n)} className="flex-1 min-h-0 w-full rounded-lg border border-border/60 bg-white" title={fichier.nom} />
        : <p className="flex-1 flex items-center justify-center text-sm italic text-muted-foreground">Document introuvable.</p>}
    </PanneauDocument>
  )
}

/** How Tricobot got from the mail to this line, step by step, so a person can
 *  check it: the document, what to know about it, then the rule (or the doubt). */
function Raisonnement({ s }: { s: SaisieTricobot }) {
  const q = useMailLu(s.runId)
  const etapes: ReactNode[] = []
  const p = lireReception(s.proposition)
  const bl = q.data?.bl ?? null
  const de = q.data ? q.data.de.replace(/<.*>/, '').trim() || q.data.de : null
  etapes.push(<>C’est le BL <span className="font-semibold">{p?.bordereau || bl?.bordereau || '(numéro illisible)'}</span>{p?.ennoblisseur ? <> de {p.ennoblisseur}</> : null}{de && q.data ? <>, joint au mail de {de} reçu le {new Date(q.data.date).toLocaleDateString('fr-FR')}</> : null}{bl?.commande ? <>. Il porte la commande <span className="font-semibold">{bl.commande}</span></> : null}.</>)
  for (const a of bl?.avertissements ?? []) etapes.push(<>À savoir : {a}</>)
  // His doubt is said loud above (DouteTricobot), not as a step.
  if (s.decision !== 'aide') etapes.push(<>{s.explication}</>)
  return <EtapesRaisonnement etapes={etapes} />
}

/** A proposal he could apply as is: every roll has its métrage, on a line and a lot he knows. */
function propositionComplete(s: SaisieTricobot): boolean {
  const p = lireReception(s.proposition)
  return !!p && s.idligne > 0 && !!p.lot && p.pieces.length > 0 && p.pieces.every((x) => !!x.numero && x.metrage != null)
}

/** The rolls of a BL as he proposes to receive them. */
function RouleauxBl({ s }: { s: SaisieTricobot }) {
  const p = lireReception(s.proposition)
  if (!p || p.pieces.length === 0) return <p className="text-sm italic text-muted-foreground">Je n’ai lu aucune pièce sur ce document.</p>
  const total = p.pieces.reduce((t, x) => t + (x.metrage ?? 0), 0)
  return (
    <div className="max-h-56 overflow-y-auto scrollbar-transparent rounded-md border border-border/60 bg-white">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-zinc-200 text-[10px] uppercase tracking-wide text-muted-foreground">
          <tr>
            <th className="px-2 py-1 text-left font-semibold">Pièce</th>
            <th className="px-2 py-1 text-right font-semibold">Poids</th>
            <th className="px-2 py-1 text-right font-semibold">Métrage</th>
            <th className="px-2 py-1 text-left font-semibold">Observation de l’ennoblisseur</th>
          </tr>
        </thead>
        <tbody>
          {p.pieces.map((x, i) => (
            <tr key={i} className="border-t border-border/40">
              <td className="px-2 py-1 font-medium tabular-nums whitespace-nowrap">{x.numero || '?'}</td>
              <td className="px-2 py-1 text-right tabular-nums whitespace-nowrap" title={x.poids == null ? 'Le poids reste celui du tombé de métier' : undefined}>{x.poids != null ? `${fmtNum(x.poids, 1)} kg` : '—'}</td>
              <td className={cn('px-2 py-1 text-right tabular-nums whitespace-nowrap', x.metrage == null && 'font-semibold text-red-600')}>{x.metrage != null ? `${fmtNum(x.metrage, 1)} Ml` : '?'}</td>
              <td className="px-2 py-1 text-muted-foreground">{x.observations}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="sticky bottom-0 bg-zinc-100 text-[11px]">
          <tr className="border-t border-border/60">
            <td className="px-2 py-1 font-semibold" colSpan={2}>{p.pieces.length} rouleau{p.pieces.length > 1 ? 'x' : ''}{p.lot ? ` · lot ${p.lot}` : ''}</td>
            <td className="px-2 py-1 text-right font-semibold tabular-nums whitespace-nowrap">{fmtNum(total, 1)} Ml</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** `libelle(s)` names the line his BL is for (« 029A - vert sauge »). */
export function TricobotPriseEnMain({ saisies, libelle, onChanged, onReception, receptionFaitePour }: {
  saisies: SaisieTricobot[]
  libelle: (s: SaisieTricobot) => string
  onChanged?: () => void
  /** Open the roll-by-roll réception on its rolls, his values filled (« Modifier », on a saisie and on an aide). */
  onReception?: (s: SaisieTricobot) => void
  /** A BL he asked about, whose rolls the person just received by hand (its
   *  saisie id): what is left is « avais-je raison de demander ? ». */
  receptionFaitePour?: number | null
}) {
  const geste = useGeste(onChanged)
  // The mail on the right is the one these saisies came from: it follows the
  // card opened (the screen keys this component by order). Several BLs
  // on one order (TAD mails one per OF): the person picks which one is shown.
  const [runChoisi, setRunChoisi] = useState<string | null>(null)
  const mailRun = (runChoisi && saisies.some((s) => s.runId === runChoisi) ? runChoisi : saisies[0]?.runId) ?? null
  const runsMails = [...new Set(saisies.map((s) => s.runId).filter((r): r is string => !!r))]
  const nbMails = runsMails.length
  /** « Pas à réceptionner »: the BL whose why is being asked. */
  const [dialog, setDialog] = useState<SaisieTricobot | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)
  /** Narrow screens: no room for the mail beside him, it opens in a dialog. */
  const [mailDialog, setMailDialog] = useState<string | null>(null)
  /** « Regarder le détail » (a click on the veil, hinted at its foot —
   *  Vincent, 2026-11-05): veil, bubble and mail go, Tricobot waits in a pill
   *  at the bottom left, and the detail can be read and scrolled freely. Any
   *  gesture that would write in it (Modifier, an action, a field, the status)
   *  does not happen: Tricobot comes back instead. The list stays free. */
  const [consultation, setConsultation] = useState(false)
  /** An aide being settled: first what to write (`valeur`), then « Tu as bien
   *  fait de me demander ? » — asked apart, the Discernement measure (a right
   *  proposal can still have been worth asking about, Vincent 2026-11-05). */
  const [choix, setChoix] = useState<{ id: number; valeur: string | null; quoi: string; commentaire: string } | null>(null)
  const choisir = (c: { id: number; valeur: string | null; quoi: string; commentaire?: string }) => {
    setChoix({ ...c, commentaire: c.commentaire ?? '' })
  }
  useEffect(() => {
    if (receptionFaitePour) choisir({ id: receptionFaitePour, valeur: null, quoi: 'tu as réceptionné ces rouleaux après les avoir revus' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receptionFaitePour])
  const lancer = (g: Geste) => {
    setErreur(null)
    geste.mutate(g, { onSuccess: () => setDialog(null), onError: (e) => setErreur(messageErreur(e)) })
  }
  const aRevoir = saisies.filter((s) => s.statut === 'a_revoir')
  // The bubble speaks of rolls to receive, the panel shows the BL.
  const rouleauxBl = saisies.reduce((t, s) => t + (lireReception(s.proposition)?.pieces.length ?? 0), 0)
  const ennoblisseurBl = saisies.length ? lireReception(saisies[0].proposition)?.ennoblisseur ?? null : null

  return (
    <TricobotParDessus
      cibles={saisies.map((s) => s.idligne).filter((x) => x > 0)}
      label="Tricobot a pris la main sur cette commande"
      consultation={consultation}
      onConsultation={setConsultation}
      document={<MailPanneau key={mailRun ?? ''} runId={mailRun} runs={runsMails} onRun={setRunChoisi} />}
      bulle={({ avecDocument: avecMail }) => (
          <>
            {/* No title (Vincent, 2026-11-11): the mascot, the veil and the red card already say he took over. */}
            <p className="text-sm font-semibold">
              {aRevoir.length > 0 && aRevoir.every((x) => x.decision === 'aide')
                ? `Je n’ai rien réceptionné : j’ai besoin de ton avis sur ${nbMails > 1 ? `ces ${nbMails} BL` : 'ce BL'}${ennoblisseurBl ? ` de ${ennoblisseurBl}` : ''}${avecMail ? (nbMails > 1 ? ` (les ${nbMails} à droite)` : ' (à droite)') : ''}.`
                : aRevoir.length
                ? `${ennoblisseurBl ?? 'L’ennoblisseur'} a livré : je te propose de réceptionner ${rouleauxBl > 1 ? `ces ${rouleauxBl} rouleaux` : 'ce rouleau'}, d’après ${nbMails > 1 ? `ses ${nbMails} BL${avecMail ? ` (les ${nbMails} à droite)` : ''}` : `son BL${avecMail ? ' à droite' : ''}`}. Rien n’est écrit tant que tu n’as pas validé.`
                : 'J’ai réceptionné ce BL seul. Tu peux encore le corriger.'}
            </p>

            {saisies.map((s) => (
              <div key={s.id} className="mt-3">
                {s.decision === 'aide' && <DouteTricobot doutes={s.explication.split('\n').filter(Boolean)} />}
                {/* What he proposes. */}
                <div
                  className={cn(
                    'rounded-lg border bg-zinc-50 px-2.5 py-2 space-y-2',
                    avecMail && nbMails > 1 && (s.runId === mailRun ? 'ring-2 ring-gold border-gold' : 'cursor-pointer hover:border-gold/60'),
                  )}
                  onClick={avecMail && nbMails > 1 && s.runId !== mailRun ? () => setRunChoisi(s.runId) : undefined}
                  title={avecMail && nbMails > 1 && s.runId !== mailRun ? 'Voir ce BL à droite' : undefined}
                >
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate text-sm font-medium">{libelle(s)}</p>
                    {avecMail && nbMails > 1 && (s.runId === mailRun
                      ? <span className="flex flex-shrink-0 items-center gap-1 text-[11px] font-semibold text-primary"><FileText className="h-3.5 w-3.5" />BL à droite</span>
                      : <span className="flex flex-shrink-0 items-center gap-1 text-[11px] text-muted-foreground underline underline-offset-2"><FileText className="h-3.5 w-3.5" />Voir ce BL</span>)}
                  </div>
                  <RouleauxBl s={s} />
                </div>

                {/* Why — its own section. */}
                <div className="mt-3 border-t border-border/60 pt-3">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Mon raisonnement</p>
                  <Raisonnement s={s} />
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {/* The mail on the right follows the card opened; only a narrow screen,
                        with no room for it, opens it on demand. */}
                    {!avecMail && (
                      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setMailDialog(s.runId)}><Mail className="mr-1 h-3.5 w-3.5" />Voir le mail</Button>
                    )}
                    <span className="ml-auto" />
                    {s.decision === 'saisie' && (
                      <>
                        <Button variant="outline" size="sm" className="h-7 px-2 text-xs text-destructive hover:text-destructive" disabled={geste.isPending} onClick={() => setDialog(s)}><Trash2 className="mr-1 h-3.5 w-3.5" />Pas à réceptionner</Button>
                        {onReception && (
                          <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={geste.isPending} title="Corriger un rouleau, couper, ajouter un commentaire…" onClick={() => onReception(s)}><Pencil className="mr-1 h-3.5 w-3.5" />Modifier</Button>
                        )}
                        {s.statut === 'a_revoir' && (() => {
                          const nb = lireReception(s.proposition)?.pieces.length ?? 0
                          return (
                            <Button size="sm" className="h-7 px-2 text-xs" disabled={geste.isPending} onClick={() => lancer({ id: s.id, action: 'valider' })}>
                              {geste.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1 h-3.5 w-3.5" />}Réceptionner {nb > 1 ? `${nb} rouleaux` : 'le rouleau'}
                            </Button>
                          )
                        })()}
                      </>
                    )}
                    {s.decision === 'aide' && choix?.id !== s.id && (
                      <>
                        <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={geste.isPending} onClick={() => choisir({ id: s.id, valeur: null, quoi: 'tu ne réceptionnes rien' })}>Ne rien réceptionner</Button>
                        {onReception && (
                          <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={geste.isPending} title="Corriger ce que j’ai lu, rouleau par rouleau, puis réceptionner" onClick={() => onReception(s)}><Pencil className="mr-1 h-3.5 w-3.5" />Modifier</Button>
                        )}
                        {propositionComplete(s) && (
                          <Button size="sm" className="h-7 px-2 text-xs" disabled={geste.isPending} onClick={() => choisir({ id: s.id, valeur: s.proposition, quoi: 'tu réceptionnes ces rouleaux comme je le propose' })}><Check className="mr-1 h-3.5 w-3.5" />Appliquer ma proposition</Button>
                        )}
                      </>
                    )}
                  </div>

                  {/* Then Tricobot asks whether asking was right (Discernement). */}
                  {s.decision === 'aide' && choix?.id === s.id && (
                    <QuestionDiscernement
                      key={choix.quoi}
                      quoi={choix.quoi}
                      onChanger={() => setChoix(null)}
                      pending={geste.isPending}
                      onEnvoyer={(a) => lancer({ id: s.id, action: 'trancher', valeur: choix.valeur, commentaire: choix.commentaire, justifie: a.justifie, pourquoiAvis: a.pourquoi })}
                    />
                  )}
                </div>
              </div>
            ))}

            {erreur && !dialog && <p className="mt-2 flex items-center gap-1.5 text-sm text-destructive"><AlertCircle className="h-4 w-4" />{erreur}</p>}
          </>
      )}
    >
      {/* Dialogs outside the veiled zone: they centre on the screen, above it. */}
      <GesteDialog
        open={!!dialog}
        titre="Ce BL n’est pas à réceptionner"
        libelle="Envoyer à Tricobot"
        isPending={geste.isPending}
        error={dialog ? erreur : null}
        onClose={() => { setDialog(null); setErreur(null) }}
        onConfirm={(pourquoi) => { if (dialog) lancer({ id: dialog.id, action: 'supprimer', commentaire: pourquoi }) }}
      />
      <MailTricobotDialog runId={mailDialog} onClose={() => setMailDialog(null)} />
    </TricobotParDessus>
  )
}
