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
// this component's state: it survives a change of screen (the shell stays
// mounted), not a reload.
//
// API: /api/tricobot-conversation (routes/tricobot-conversation.ts).

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2, MonitorSmartphone, RotateCcw, SendHorizontal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TricobotMascot } from '@/components/icons/TricobotMascot'
import { apiFetch } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { screenAccessMenus } from '@/config/navigation'
import { useSujetOuvert, type SujetTricobot } from './sujet-ouvert'

type Message = { role: 'personne' | 'tricobot'; texte: string }
type Etat = { autorise: boolean; branche: boolean }
type Ecran = { chemin: string; titre: string; sujet?: SujetTricobot }

const ACCUEIL: Message = {
  role: 'tricobot',
  texte: 'Bonjour ! Pose-moi une question sur l’usine : une commande, un stock, un délai, un sous-traitant…',
}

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
  const fil = useRef<HTMLDivElement>(null)
  const champ = useRef<HTMLTextAreaElement>(null)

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
  }, [messages, envoi])

  useEffect(() => {
    if (ouvert) champ.current?.focus()
  }, [ouvert])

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

  const envoyer = async () => {
    const texte = saisie.trim()
    if (!texte || envoi) return
    // The welcome line is the window's, not part of what was said.
    const suite: Message[] = [...messages, { role: 'personne', texte }]
    setMessages(suite)
    setSaisie('')
    setErreur(null)
    setEnvoi(true)
    try {
      const r = await apiFetch<{ reponse: string }>('/tricobot-conversation/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: suite.filter((m) => m !== ACCUEIL), ecran }),
      })
      setMessages((m) => [...m, { role: 'tricobot', texte: r.reponse }])
    } catch {
      setErreur('Tricobot n’a pas pu répondre. Réessaie dans un instant.')
    } finally {
      setEnvoi(false)
      champ.current?.focus()
    }
  }

  const surTouche = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void envoyer()
    }
  }

  const recommencer = () => {
    setMessages([ACCUEIL])
    setErreur(null)
    champ.current?.focus()
  }

  return (
    <>
      <Dialog open={ouvert} onOpenChange={setOuvert}>
        <DialogContent
          aria-label="Conversation avec Tricobot"
          className="flex h-[min(80dvh,900px)] max-w-[720px] flex-col overflow-hidden border-0 bg-primary p-0 shadow-2xl"
        >
          {/* Band — mps_designer §43 */}
          <div className="flex flex-shrink-0 items-center gap-2.5 rounded-t-lg border-b-2 border-gold bg-primary px-4 py-2.5">
            <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-white shadow-sm">
              <TricobotMascot className="h-7 w-7" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-base font-heading font-bold tracking-tight text-primary-foreground">Tricobot</h2>
              <p className="truncate text-xs text-white/70">
                {etat.branche ? 'Je lis les données de l’usine, sans rien modifier' : 'Pas encore branché'}
              </p>
            </div>
            <div className="flex flex-shrink-0 items-center gap-1.5">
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

          {/* Body — the conversation */}
          <div ref={fil} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-zinc-100 p-4 scrollbar-transparent">
            {messages.map((m, i) =>
              m.role === 'tricobot' ? (
                <div key={i} className="flex items-end gap-2">
                  <TricobotMascot className="h-7 w-7" />
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-lg rounded-bl-sm border border-border/60 bg-card px-3 py-2 text-sm shadow-sm">
                    {m.texte}
                  </div>
                </div>
              ) : (
                <div key={i} className="flex justify-end">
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

          {/* Footer — what Tricobot sees, then the input */}
          <div className="flex-shrink-0 space-y-2 rounded-b-lg border-t border-border/60 bg-zinc-200 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground" title="Tricobot sait quel écran est ouvert">
              <MonitorSmartphone className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="truncate">
                Écran ouvert : {ecran.titre}
                {sujet && ` · ${sujet.libelle ?? `${sujet.quoi} ${sujet.id}`}`}
              </span>
            </div>
            {erreur && <p className="text-xs text-destructive">{erreur}</p>}
            <div className="flex items-end gap-2">
              <textarea
                ref={champ}
                value={saisie}
                onChange={(e) => setSaisie(e.target.value)}
                onKeyDown={surTouche}
                rows={2}
                maxLength={4000}
                placeholder="Ta question…"
                className="min-h-[2.5rem] flex-1 resize-none rounded-md border border-input bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent"
              />
              <Button size="icon" className="h-10 w-10 flex-shrink-0" title="Envoyer" disabled={!saisie.trim() || envoi} onClick={() => void envoyer()}>
                <SendHorizontal className="h-4 w-4" />
              </Button>
            </div>
          </div>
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
