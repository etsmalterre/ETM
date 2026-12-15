// Background service worker: keeps each Gmail tab's open conversation in
// storage.session (read by the side panel), feeds the subject chip and
// Tricobot's overlay in the content script, carries the answers given on top
// of a mail to the API, and opens the side panel on demand.

import { ApiError, fetchConversation, repondreAchat } from './api'
import { contextKey, getSession, getSettings } from './config'
import { achatEnAttente, badgeSummary, filDe, lienErp, presenceDuFil, type BadgeSummary } from './format'
import type { GmailContext, PointAchat, PresenceAffichee, ReponseAchat } from './types'

export type BadgeMessage =
  /** `achat`: the purchase mail Tricobot waits for an answer on, when the caller
   *  may answer: the content script puts him on top of the mail.
   *  `presence`: Tricobot on a mail he handled (a BL): over it while a person he can count
   *  on has something to do in ETM, calm beside it otherwise. Absent from an older worker. */
  | { type: 'badge'; state: 'ok'; summary: BadgeSummary | null; achat: PointAchat | null; presence?: PresenceAffichee | null; fil?: string }
  | { type: 'badge'; state: 'login' | 'error' | 'hidden'; fil?: string }

/** Content script → worker: the answer given to Tricobot on top of the mail.
 *  The worker calls the API (the content script has no access to it) and
 *  replies with `ReponseAchatResultat`. */
export type AchatReponseMessage = { type: 'achat-reponse'; id: number; reponse: ReponseAchat }
export type ReponseAchatResultat = { ok: true; point: PointAchat | null } | { ok: false; erreur: string }

/** Panel → content script: report the open conversation again. */
export type RescanMessage = { type: 'rescan' }

export type WorkerMessage =
  | { type: 'context'; context: GmailContext | null }
  | { type: 'open-panel' }
  | { type: 'refresh'; tabId: number }
  | AchatReponseMessage

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
})

chrome.runtime.onMessage.addListener((msg: WorkerMessage, sender, reply: (r: ReponseAchatResultat) => void) => {
  const tabId = msg.type === 'refresh' ? msg.tabId : sender.tab?.id
  if (tabId === undefined) return

  if (msg.type === 'achat-reponse') {
    repondreAchat(msg.id, msg.reponse)
      .then(r => reply({ ok: true, point: r.point }), (e: unknown) => reply({ ok: false, erreur: e instanceof Error ? e.message : String(e) }))
      .finally(() => {
        // The chip and the next purchase mail of the conversation, if any.
        void chrome.storage.session.get(contextKey(tabId)).then(stored => refreshBadge(tabId, (stored[contextKey(tabId)] as GmailContext | null | undefined) ?? null))
        // The side panel, when open, shows the same conversation: have it reload.
        chrome.runtime.sendMessage({ type: 'achat-repondu', tabId }).catch(() => {})
      })
    return true // the reply comes later
  }

  if (msg.type === 'open-panel') {
    // Must run synchronously in the click's user-gesture window.
    void chrome.sidePanel.open({ tabId })
    return
  }
  if (msg.type === 'context') {
    // The panel reads the context from storage; the badge does not wait for that write.
    void chrome.storage.session.set({ [contextKey(tabId)]: msg.context })
    void refreshBadge(tabId, msg.context)
    return
  }
  if (msg.type === 'refresh') {
    void chrome.storage.session.get(contextKey(tabId)).then(stored => {
      void refreshBadge(tabId, (stored[contextKey(tabId)] as GmailContext | null | undefined) ?? null)
    })
  }
})

chrome.tabs.onRemoved.addListener(tabId => {
  void chrome.storage.session.remove(contextKey(tabId))
})

async function refreshBadge(tabId: number, context: GmailContext | null): Promise<void> {
  let message: BadgeMessage
  if (!context) {
    message = { type: 'badge', state: 'hidden' }
  } else if (!(await getSession())) {
    message = { type: 'badge', state: 'login' }
  } else {
    try {
      const [conv, { erpUrl }] = await Promise.all([fetchConversation(context), getSettings()])
      const p = presenceDuFil(conv)
      message = {
        type: 'badge', state: 'ok', summary: badgeSummary(conv), achat: conv.droits.achats ? achatEnAttente(conv) : null,
        presence: p ? { ...p, url: lienErp(erpUrl, p.lien?.chemin) } : null,
      }
    } catch (e) {
      message = { type: 'badge', state: e instanceof ApiError && e.status === 401 ? 'login' : 'error' }
    }
  }
  // No chip says « connexion requise » on every mail any more (Vincent 2026-12-14:
  // Tricobot shows only where he handled a mail): the toolbar icon says it.
  void chrome.action.setBadgeText({ tabId, text: message.state === 'login' ? '!' : '' }).catch(() => {})
  void chrome.action.setTitle({ tabId, title: message.state === 'login' ? 'Tricobot : connexion requise' : 'Ouvrir le panneau Tricobot' }).catch(() => {})
  // The tab may have navigated away or closed meanwhile. `fil`: the conversation this answers
  // about (the content script drops an answer that comes after another mail was opened).
  chrome.tabs.sendMessage(tabId, { ...message, fil: filDe(context) }).catch(() => {})
}
