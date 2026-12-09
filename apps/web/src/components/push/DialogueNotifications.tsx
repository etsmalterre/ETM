// « Notifications Windows », for every Malterre app (Vincent 2026-12-09:
// « très très simple », reused in each app): one card per kind of notification
// with its switch (mps_designer §35), for this person in this browser. No
// explanation text: what can hide them (Windows « Ne pas déranger », the
// notification settings) is the title's tooltip. Expe is the first app to open
// it (account menu); lib/push.ts is the client, the API routes/push.ts.

import { useCallback, useEffect, useState } from 'react'
import { Bell, Info, Loader2, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import {
  basculerTypePush, lireEtatPush, messageErreurPush, testerPush,
  type BlocagePush, type EtatPush, type OptionsPush,
} from '@/lib/push'

const BLOCAGES: Record<BlocagePush, string> = {
  bloque: 'Bloquées par le navigateur : cliquez l’icône à gauche de l’adresse, mettez « Notifications » sur « Autoriser », puis rouvrez cette fenêtre.',
  non_supporte: 'Ce navigateur ne reçoit pas de notifications : ouvrez l’application dans Chrome ou Edge.',
  non_configure: 'Les notifications ne sont pas encore configurées sur le serveur.',
}

const LIMITES =
  'Elles arrivent même l’application fermée, tant que Chrome ou Edge tourne, et seulement sur ce navigateur. ' +
  'Le mode « Ne pas déranger » de Windows et les réglages de notifications de Windows, Chrome ou Edge peuvent les masquer : ' +
  'elles restent alors dans le centre de notifications (en bas à droite).'

export interface ActionDev {
  libelle: string
  /** Returns what to print under the cards. */
  lancer: () => Promise<string>
}

export function DialogueNotifications({
  open, onClose, options, actionDev,
}: {
  open: boolean
  onClose: () => void
  options: OptionsPush
  /** Dev builds only, e.g. Expe's « Vérifier maintenant » (the API's tick runs in production only). */
  actionDev?: ActionDev
}) {
  const [etat, setEtat] = useState<EtatPush | null>(null)
  const [enCours, setEnCours] = useState<string | null>(null)
  const [message, setMessage] = useState<{ texte: string; erreur: boolean } | null>(null)

  const relire = useCallback(async () => {
    try {
      setEtat(await lireEtatPush(options))
    } catch (err) {
      setMessage({ texte: messageErreurPush(err), erreur: true })
    }
  }, [options])

  useEffect(() => {
    if (!open) return
    setEtat(null)
    setMessage(null)
    void relire()
  }, [open, relire])

  const agir = async (quoi: string, f: () => Promise<string | null>) => {
    setEnCours(quoi)
    setMessage(null)
    try {
      const texte = await f()
      if (texte) setMessage({ texte, erreur: false })
    } catch (err) {
      setMessage({ texte: messageErreurPush(err), erreur: true })
      await relire()
    } finally {
      setEnCours(null)
    }
  }

  const basculer = (cle: string, on: boolean) => agir(cle, async () => {
    if (!etat) return null
    setEtat(await basculerTypePush(options, etat, cle, on))
    return null
  })

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-md" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bell className="h-5 w-5 text-accent" />
            Notifications Windows
            <span title={LIMITES} className="text-muted-foreground cursor-help">
              <Info className="h-3.5 w-3.5" />
            </span>
          </DialogTitle>
        </DialogHeader>

        <div className="mt-4 space-y-2">
          {!etat ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-accent" />
            </div>
          ) : etat.types.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune notification ne vous concerne dans cette application.</p>
          ) : (
            etat.types.map((t) => {
              const on = etat.actifs.includes(t.cle)
              return (
                <div key={t.cle} className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg border border-border/60 bg-white shadow-sm">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold">{t.titre}</p>
                    <p className="text-[10px] text-muted-foreground mt-0.5">{t.description}</p>
                  </div>
                  {enCours === t.cle && <Loader2 className="h-3 w-3 animate-spin text-accent flex-shrink-0" />}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={t.titre}
                    disabled={!!etat.blocage || enCours !== null}
                    onClick={() => void basculer(t.cle, !on)}
                    className={cn(
                      'relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors',
                      'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                      'disabled:opacity-50 disabled:cursor-not-allowed',
                      on ? 'bg-accent shadow-inner' : 'bg-zinc-300 hover:bg-zinc-400/80',
                    )}
                  >
                    <span
                      className={cn(
                        'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200 ease-out',
                        on ? 'translate-x-[18px]' : 'translate-x-0.5',
                      )}
                    />
                  </button>
                </div>
              )
            })
          )}
          {etat?.blocage && <p className="text-xs text-muted-foreground">{BLOCAGES[etat.blocage]}</p>}
          {message && <p className={cn('text-xs', message.erreur ? 'text-destructive' : 'text-muted-foreground')}>{message.texte}</p>}
        </div>

        {(etat?.actifs.length || (import.meta.env.DEV && actionDev && etat?.cle)) ? (
          <DialogFooter className="mt-4 sm:justify-between">
            {import.meta.env.DEV && actionDev && etat?.cle ? (
              <Button variant="ghost" size="sm" disabled={enCours !== null} onClick={() => void agir('dev', actionDev.lancer)}>
                {enCours === 'dev' && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                {actionDev.libelle}
              </Button>
            ) : <span />}
            {etat?.actifs.length ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={enCours !== null}
                onClick={() => void agir('test', async () => {
                  await testerPush(options)
                  return 'Notification de test envoyée.'
                })}
              >
                {enCours === 'test' ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Send className="h-3.5 w-3.5 mr-1.5" />}
                Tester
              </Button>
            ) : null}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
