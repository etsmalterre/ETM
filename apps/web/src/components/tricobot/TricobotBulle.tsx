// Tricobot's conversation: Tricobot's head in the header, just left of the
// user's avatar, on every screen (feature ia-general). First built as a
// floating bubble at the bottom right; moved to the header on 2026-12-22
// because ETM's screens keep their own controls in that corner (status pill,
// « Clôturer », totals). A click (or Alt+T) opens the conversation as a
// centred modal over a dimmed screen (Vincent 2026-12-22: « en modal pour que
// ça prenne tout l'écran et que ça grise le fond »); Tricobot still knows
// which screen is open (« il prend déjà le contexte en cours »).
//
// Shown only to the people holding `tricobot_conversation` (admins always).
// The window is the banded composition of mps_designer §18.D / §43: navy band
// with a gold rule, opaque zinc body, zinc footer. The conversation lives in
// this component's state (it survives a change of screen, the shell stays
// mounted) and the API keeps it: the clock of the band opens the person's past
// conversations (Historique.tsx), to go on with one. The documents given are
// not kept: a reopened conversation has their names only.
//
// A question may carry documents (dropped anywhere on the window, picked, or
// pasted: fichiers.ts) and be dictated (useDictee.ts); an answer may carry the
// mail drafts it wrote (BrouillonCarte.tsx). Its Markdown is set out by
// TexteTricobot.tsx.
//
// API: /api/tricobot-conversation (routes/tricobot-conversation.ts).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock, Loader2, Mic, MonitorSmartphone, Paperclip, RotateCcw, SendHorizontal, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TricobotMascot } from '@/components/icons/TricobotMascot'
import { apiFetch } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { screenAccessMenus } from '@/config/navigation'
import { FileDropZone } from '@/components/shared/FileDropZone'
import { useSujetOuvert, type SujetTricobot } from './sujet-ouvert'
import { BrouillonCarte, PuceFichier, type Brouillon } from './BrouillonCarte'
import { ACCEPTES, FICHIERS_MAX, FichierRefuse, POIDS_MAX, poids, preparerFichier, type FichierJoint } from './fichiers'
import { Historique } from './Historique'
import { TexteTricobot } from './TexteTricobot'
import { dicteePossible, useDictee } from './useDictee'

type Message = { role: 'personne' | 'tricobot'; texte: string; fichiers?: FichierJoint[]; /** Names of documents whose content is gone (a reopened conversation). */ documents?: string[]; brouillons?: Brouillon[] }
type Etat = { autorise: boolean; branche: boolean; historique: boolean }
type Ecran = { chemin: string; titre: string; sujet?: SujetTricobot }

const ACCUEIL: Message = {
  role: 'tricobot',
  texte: 'Bonjour ! Pose-moi une question sur l’usine : une commande, un stock, un délai, un sous-traitant…',
}

/** What the API takes in one go; an older start of a long conversation is left out. */
const MESSAGES_ENVOYES_MAX = 39

/** What the API takes of a message. */
function pourApi(m: Message) {
  if (m.role === 'personne') return { role: m.role, texte: m.texte, fichiers: m.fichiers?.map(({ nom, type, contenu }) => ({ nom, type, contenu })), documents: m.documents }
  return { role: m.role, texte: m.texte, brouillons: m.brouillons?.map(({ lien: _lien, ...b }) => b) }
}

/** Without the welcome line, the latest messages, from a question on. */
function aEnvoyer(messages: Message[]): Message[] {
  const m = messages.filter((x) => x !== ACCUEIL).slice(-MESSAGES_ENVOYES_MAX)
  return m.slice(m.findIndex((x) => x.role === 'personne'))
}

const minutes = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** The open screen, named as the menu names it (« Clients › Commandes »). */
export function nomEcran(chemin: string): string {
  const path = chemin.replace(/\/+$/, '') || '/'
  if (path === '/' || path.startsWith('/tableau-de-bord')) return 'Tableau de bord'
  for (const menu of screenAccessMenus()) {
    const sous = menu.submenus.find((s) => path === s.href || path.startsWith(`${s.href}/`))
    if (sous) return `${menu.title} › ${sous.title}`
    if (path === menu.href) return menu.title
  }
  return document.title || path
}

export function TricobotBulle() {
  const location = useLocation()
  const [ouvert, setOuvert] = useState(false)
  const [messages, setMessages] = useState<Message[]>([ACCUEIL])
  const [saisie, setSaisie] = useState('')
  const [envoi, setEnvoi] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const [joints, setJoints] = useState<FichierJoint[]>([])
  const [lecture, setLecture] = useState(false)
  // « Nouvelle conversation » drops the answer still on its way to the old one.
  const conversation = useRef(0)
  /** The kept conversation on screen; none until its first answer. */
  const [filId, setFilId] = useState<number>()
  const [historique, setHistorique] = useState(false)
  const queryClient = useQueryClient()
  const fil = useRef<HTMLDivElement>(null)
  const champ = useRef<HTMLTextAreaElement>(null)
  const choix = useRef<HTMLInputElement>(null)

  const dictee = useDictee({
    surTexte: (t) => {
      setErreur(null)
      setSaisie((s) => (s.trim() ? `${s.trimEnd()} ${t}` : t).slice(0, 4000))
      champ.current?.focus()
    },
    surErreur: setErreur,
  })
  const { annuler: annulerDictee } = dictee
  // Closing the window cuts the microphone.
  useEffect(() => {
    if (!ouvert) annulerDictee()
  }, [ouvert, annulerDictee])

  const { data: etat } = useQuery({
    queryKey: ['tricobot-conversation', 'etat'],
    queryFn: () => apiFetch<Etat>('/tricobot-conversation/etat'),
    staleTime: 5 * 60_000,
  })

  const sujet = useSujetOuvert()
  const ecran: Ecran = useMemo(
    () => ({ chemin: location.pathname, titre: nomEcran(location.pathname), sujet: sujet ?? undefined }),
    [location.pathname, sujet],
  )

  // Follow the newest message.
  useEffect(() => {
    fil.current?.scrollTo({ top: fil.current.scrollHeight, behavior: 'smooth' })
  }, [messages, envoi, historique])

  useEffect(() => {
    if (ouvert && !historique) champ.current?.focus()
  }, [ouvert, historique])

  // The field grows with its text, up to its max height (then it scrolls).
  useLayoutEffect(() => {
    const c = champ.current
    if (!c) return
    c.style.height = 'auto'
    c.style.height = `${c.scrollHeight}px`
  }, [saisie, ouvert, historique])

  // Alt+T opens / closes the window from anywhere.
  const autorise = !!etat?.autorise
  useEffect(() => {
    if (!autorise) return
    const surRaccourci = (e: globalThis.KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 't') {
        e.preventDefault()
        setOuvert((o) => !o)
      }
    }
    window.addEventListener('keydown', surRaccourci)
    return () => window.removeEventListener('keydown', surRaccourci)
  }, [autorise])

  if (!etat || !autorise) return null

  const ajouter = async (fichiers: File[]) => {
    if (!fichiers.length || lecture) return
    const moi = conversation.current
    setErreur(null)
    setLecture(true)
    const deja = messages.flatMap((m) => m.fichiers ?? [])
    const suite = [...joints]
    try {
      for (const f of fichiers) {
        if (deja.length + suite.length >= FICHIERS_MAX)
          throw new FichierRefuse(`Je lis au plus ${FICHIERS_MAX} documents par conversation. Ouvre une nouvelle conversation pour les suivants.`)
        const j = await preparerFichier(f)
        if (poids([...deja, ...suite, j]) > POIDS_MAX) throw new FichierRefuse(`« ${j.nom} » est trop lourd : 16 Mo au plus par conversation.`)
        suite.push(j)
      }
    } catch (err) {
      if (moi === conversation.current) setErreur(err instanceof FichierRefuse ? err.message : 'Je n’arrive pas à lire ce fichier.')
    } finally {
      setLecture(false)
      if (moi === conversation.current) setJoints(suite)
      champ.current?.focus()
    }
  }

  // A capture (Win+Shift+S) pasted in the field. Text copied from Excel or Word
  // comes with a picture of itself: the text wins.
  const surColler = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const fichiers = Array.from(e.clipboardData.files)
    if (!fichiers.length || e.clipboardData.types.includes('text/plain')) return
    e.preventDefault()
    void ajouter(fichiers)
  }

  const occupe = envoi || lecture || dictee.etat !== 'repos'
  const pret = (!!saisie.trim() || joints.length > 0) && !occupe

  const envoyer = async () => {
    if (!pret) return
    const texte = saisie.trim() || (joints.length > 1 ? 'Voici des documents.' : 'Voici un document.')
    const moi = conversation.current
    const envoyes = joints
    // The welcome line is the window's, not part of what was said.
    const suite: Message[] = [...messages, { role: 'personne', texte, ...(envoyes.length ? { fichiers: envoyes } : {}) }]
    setMessages(suite)
    setSaisie('')
    setJoints([])
    setErreur(null)
    setEnvoi(true)
    try {
      const r = await apiFetch<{ reponse: string; brouillons?: Brouillon[]; fil?: number }>('/tricobot-conversation/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: aEnvoyer(suite).map(pourApi), ecran, fil: filId }),
      })
      if (moi !== conversation.current) return
      if (r.fil) setFilId(r.fil)
      setMessages((m) => [...m, { role: 'tricobot', texte: r.reponse, brouillons: r.brouillons }])
    } catch (err) {
      if (moi !== conversation.current) return
      const refus = (err as { body?: { error?: string; message?: string } }).body
      if (refus?.error === 'fichier_refuse') {
        // The question comes back in the field, without the documents refused.
        setMessages(messages)
        setSaisie(saisie)
        setErreur(refus.message ?? 'Je n’arrive pas à lire ce document.')
      } else setErreur('Tricobot n’a pas pu répondre. Réessaie dans un instant.')
    } finally {
      if (moi === conversation.current) setEnvoi(false)
      champ.current?.focus()
    }
  }

  const surTouche = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void envoyer()
    }
  }

  /** Puts a conversation on screen in place of the one there. */
  const montrer = (id: number | undefined, contenu: Message[]) => {
    conversation.current++
    annulerDictee()
    setEnvoi(false)
    setJoints([])
    setFilId(id)
    setMessages(contenu)
    setErreur(null)
    setHistorique(false)
    champ.current?.focus()
  }
  const recommencer = () => montrer(undefined, [ACCUEIL])

  const rouvrir = async (id: number) => {
    // Already on screen: its documents are still there, keep them.
    if (id === filId) return setHistorique(false)
    const moi = conversation.current
    setErreur(null)
    try {
      const f = await queryClient.fetchQuery({
        queryKey: ['tricobot-conversation', 'historique', 'fil', id],
        queryFn: () => apiFetch<{ messages: Required<Pick<Message, 'role' | 'texte' | 'documents' | 'brouillons'>>[] }>(`/tricobot-conversation/fils/${id}`),
        staleTime: 0,
      })
      if (moi === conversation.current) montrer(id, f.messages)
    } catch {
      if (moi !== conversation.current) return
      setHistorique(false)
      setErreur('Cette conversation n’a pas pu être rouverte. Réessaie dans un instant.')
    }
  }

  return (
    <>
      <Dialog open={ouvert} onOpenChange={setOuvert}>
        <DialogContent
          aria-label="Conversation avec Tricobot"
          className="flex h-[min(80dvh,900px)] max-w-[720px] flex-col overflow-hidden border-0 bg-primary p-0 shadow-2xl"
        >
          <FileDropZone
            enabled={!envoi && !lecture && !historique}
            message="Déposer pour donner le document à Tricobot"
            onFiles={(f) => void ajouter(f)}
            className="flex min-h-0 flex-1 flex-col"
          >
          {/* Band — mps_designer §43 */}
          <div className="flex flex-shrink-0 items-center gap-2.5 rounded-t-lg border-b-2 border-gold bg-primary px-4 py-2.5">
            <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-white shadow-sm">
              <TricobotMascot className="h-7 w-7" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-base font-heading font-bold tracking-tight text-primary-foreground">Tricobot</h2>
              <p className="truncate text-xs text-white/70">
                {etat.branche ? 'Je lis l’usine, tes documents et tes mails ; je n’envoie jamais rien' : 'Pas encore branché'}
              </p>
            </div>
            <div className="flex flex-shrink-0 items-center gap-1.5">
              {etat.historique && (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn('h-8 w-8 text-white/80 hover:bg-white/15 hover:text-white', historique && 'bg-white/15 text-white')}
                  title={historique ? 'Revenir à la conversation' : 'Mes conversations'}
                  aria-label="Mes conversations"
                  aria-pressed={historique}
                  onClick={() => { annulerDictee(); setHistorique((h) => !h) }}
                >
                  <Clock className="h-4 w-4" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-white/80 hover:bg-white/15 hover:text-white"
                title="Nouvelle conversation"
                onClick={recommencer}
              >
                <RotateCcw className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-white/80 hover:bg-white/15 hover:text-white"
                title="Fermer"
                onClick={() => setOuvert(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {historique ? (
            <Historique ouvertId={filId} onOuvrir={(id) => void rouvrir(id)} onSupprime={(id) => { if (id === filId) { montrer(undefined, [ACCUEIL]); setHistorique(true) } }} />
          ) : (<>
          {/* Body — the conversation */}
          <div ref={fil} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-zinc-100 p-4 scrollbar-transparent">
            {messages.map((m, i) =>
              m.role === 'tricobot' ? (
                <div key={i} className="flex items-end gap-2">
                  <TricobotMascot className="h-7 w-7" />
                  <div className="min-w-0 max-w-[85%] space-y-2">
                    <div className="rounded-lg rounded-bl-sm border border-border/60 bg-card px-3 py-2 text-sm shadow-sm">
                      <TexteTricobot texte={m.texte} />
                    </div>
                    {m.brouillons?.map((b) => <BrouillonCarte key={b.id} b={b} />)}
                  </div>
                </div>
              ) : (
                <div key={i} className="flex flex-col items-end gap-1">
                  {!!m.documents?.length && (
                    <div className="flex max-w-[85%] flex-wrap justify-end gap-1" title="Document non gardé : redonne-le si besoin">
                      {m.documents.map((nom, j) => <PuceFichier key={j} nom={nom} />)}
                    </div>
                  )}
                  {!!m.fichiers?.length && (
                    <div className="flex max-w-[85%] flex-wrap justify-end gap-1">
                      {m.fichiers.map((f) => <PuceFichier key={f.cle} nom={f.nom} />)}
                    </div>
                  )}
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-lg rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground shadow-sm">
                    {m.texte}
                  </div>
                </div>
              ),
            )}
            {envoi && (
              <div className="flex items-end gap-2">
                <TricobotMascot className="h-7 w-7" />
                <div className="rounded-lg rounded-bl-sm border border-border/60 bg-card px-3 py-2 shadow-sm">
                  <Loader2 className="h-4 w-4 animate-spin text-accent" />
                </div>
              </div>
            )}
          </div>

          {/* Footer — ONE field (Vincent 2026-12-22: buttons beside a taller
              field looked odd): the documents, the text, then a single line of
              controls, all in the same white box. */}
          <div className="flex-shrink-0 space-y-2 rounded-b-lg border-t border-border/60 bg-zinc-200 p-3">
            {erreur && <p className="px-1 text-xs text-destructive">{erreur}</p>}
            <div className="rounded-xl border border-input bg-white shadow-sm transition-colors focus-within:border-primary/40">
              {(joints.length > 0 || lecture) && (
                <div className="flex flex-wrap items-center gap-1 px-3 pt-3">
                  {joints.map((f) => (
                    <PuceFichier key={f.cle} nom={f.nom}>
                      <button
                        type="button"
                        title="Retirer"
                        aria-label={`Retirer ${f.nom}`}
                        className="-mr-1 rounded-full p-0.5 text-muted-foreground hover:bg-destructive/20 hover:text-destructive"
                        onClick={() => setJoints((l) => l.filter((x) => x.cle !== f.cle))}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </PuceFichier>
                  ))}
                  {lecture && <Loader2 className="h-4 w-4 animate-spin text-accent" />}
                </div>
              )}
              <textarea
                ref={champ}
                value={saisie}
                onChange={(e) => setSaisie(e.target.value)}
                onKeyDown={surTouche}
                onPaste={surColler}
                rows={1}
                maxLength={4000}
                placeholder={dictee.etat === 'ecoute' ? 'Je t’écoute…' : dictee.etat === 'transcription' ? 'J’écris ce que tu as dit…' : 'Ta question…'}
                className="block max-h-40 min-h-[2.75rem] w-full resize-none overflow-y-auto bg-transparent px-4 pb-1 pt-3 text-sm scrollbar-transparent focus:outline-none focus-visible:!shadow-none focus-visible:!outline-none focus-visible:!ring-0 focus-visible:!ring-offset-0"
              />
              <div className="flex items-center gap-1 px-2 pb-2">
                <input
                  ref={choix}
                  type="file"
                  multiple
                  accept={ACCEPTES}
                  className="hidden"
                  onClick={(e) => { e.currentTarget.value = '' }}
                  onChange={(e) => void ajouter(Array.from(e.target.files ?? []))}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 flex-shrink-0 text-muted-foreground hover:text-foreground"
                  title="Joindre un document (ou le glisser dans la fenêtre)"
                  aria-label="Joindre un document"
                  disabled={envoi || lecture}
                  onClick={() => choix.current?.click()}
                >
                  <Paperclip className="h-[18px] w-[18px]" />
                </Button>
                <div
                  className="flex min-w-0 flex-1 items-center gap-1.5 px-1 text-xs text-muted-foreground"
                  title="Tricobot sait quel écran est ouvert"
                >
                  <MonitorSmartphone className="h-3.5 w-3.5 flex-shrink-0" />
                  <span className="truncate">
                    {ecran.titre}
                    {sujet && ` · ${sujet.libelle ?? `${sujet.quoi} ${sujet.id}`}`}
                  </span>
                </div>
                {dicteePossible() && (dictee.etat === 'ecoute' ? (
                  <Button
                    variant="ghost"
                    className="h-9 flex-shrink-0 gap-1.5 bg-primary/10 px-3 text-sm tabular-nums text-primary hover:bg-primary/20 hover:text-primary"
                    title="Arrêter la dictée"
                    onClick={dictee.arreter}
                  >
                    <Square className="h-3.5 w-3.5 animate-pulse fill-current" />
                    {minutes(dictee.secondes)}
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 flex-shrink-0 text-muted-foreground hover:text-foreground"
                    title="Dicter"
                    aria-label="Dicter"
                    disabled={envoi || dictee.etat !== 'repos'}
                    onClick={() => { setErreur(null); void dictee.demarrer() }}
                  >
                    {dictee.etat === 'repos' ? <Mic className="h-[18px] w-[18px]" /> : <Loader2 className="h-4 w-4 animate-spin" />}
                  </Button>
                ))}
                <Button size="icon" className="h-9 w-9 flex-shrink-0 rounded-lg" title="Envoyer" disabled={!pret} onClick={() => void envoyer()}>
                  <SendHorizontal className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>
          </>)}
          </FileDropZone>
        </DialogContent>
      </Dialog>

      {/* The header button: Tricobot's head */}
      <button
        type="button"
        onClick={() => setOuvert((o) => !o)}
        title={ouvert ? 'Fermer Tricobot (Alt+T)' : 'Parler à Tricobot (Alt+T)'}
        aria-label={ouvert ? 'Fermer Tricobot' : 'Parler à Tricobot'}
        aria-expanded={ouvert}
        className={cn(
          'flex h-9 w-9 flex-shrink-0 cursor-pointer items-center justify-center rounded-full bg-white shadow-sm ring-2 ring-gold/70 transition-all hover:shadow-md hover:ring-gold',
          ouvert && 'ring-primary hover:ring-primary',
        )}
      >
        <TricobotMascot className="h-7 w-7" />
      </button>
    </>
  )
}
