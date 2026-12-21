// Content script (mail.google.com): detects the open conversation, reports
// its ids and the Gmail account to the background worker, and shows Tricobot
// in the page in two ways, both only where he handled a mail as an agent
// (Vincent 2026-12-14; a mail the Triage only sorted shows nothing):
//   - a chip next to the subject; clicking it opens the side panel;
//   - Tricobot OVER the mail when he waits for the person's answer on it
//     (overlay.ts: « Est-ce correct ? »).
//   - Tricobot ON the mail of a BL (presence.ts, Vincent 2026-12-15) or of a purchase
//     (2026-12-21): over it while a réception waits for this person in ETM, calm beside it
//     once it is handled.
// The panel itself is a Chrome side panel, not injected markup, so a Gmail
// redesign can only break the chip, the overlay's zone and the id detection,
// never the panel.

import { readConversation, readMailbox } from './gmail-ids'
import type { BadgeMessage, ReponseAchatResultat, RescanMessage, WorkerMessage } from './background'
import { filDe } from './format'
import { TricobotParDessus } from './overlay'
import { TricobotSurLeMail } from './presence'
import type { GmailContext } from './types'

const CHIP_CLASS = 'tricobot-chip'

let lastKey = ''
/** The conversation on screen (mailbox + thread), '' in a list view. */
let lastFil = ''
let lastBadge: BadgeMessage | null = null
/** What was last reported to the worker (null in a list view). */
let lastContext: GmailContext | null = null
let timer: number | undefined

/** Gmail keeps changing its DOM for a second or more while a mail loads. Waiting for it to
 *  settle made Tricobot arrive a second and a half after the mail (Vincent 2026-12-14): look
 *  at once, then at most every SCAN_MS while it changes. The last change is always followed
 *  by a look. */
const SCAN_MS = 80
let dernierScan = 0
function planifier(): void {
  if (timer !== undefined) return
  timer = window.setTimeout(() => {
    timer = undefined
    dernierScan = performance.now()
    scan()
  }, Math.max(0, SCAN_MS - (performance.now() - dernierScan)))
}


/** False once the extension was reloaded or updated while Gmail stayed open:
 *  this script is orphaned, and every chrome.runtime call THROWS
 *  synchronously (« Extension context invalidated ») — a .catch() misses it.
 *  The new version's script only arrives with a page reload. */
function connected(): boolean {
  try {
    return !!chrome.runtime?.id
  } catch {
    return false
  }
}

function send(msg: WorkerMessage): void {
  if (!connected()) return stop()
  try {
    chrome.runtime.sendMessage(msg).catch(() => {})
  } catch {
    stop()
  }
}

/** Orphaned: stop watching Gmail and take the chip and Tricobot away (they would do nothing). */
function stop(): void {
  observer.disconnect()
  window.clearTimeout(timer)
  timer = undefined
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('focus', revenir)
  document.removeEventListener('visibilitychange', revenir)
  removeChip()
  parDessus?.fermer()
  surLeMail?.fermer()
}

/** Tricobot over the mail. The answer goes through the worker (this script cannot call the API). */
const parDessus: TricobotParDessus | null = connected()
  ? new TricobotParDessus(chrome.runtime.getURL('icons/tricobot-mascot.png'), async (id, reponse) => {
      const perdu: ReponseAchatResultat = { ok: false, erreur: 'L’extension a été mise à jour : recharge l’onglet Gmail.' }
      if (!connected()) return perdu
      try {
        const r = (await chrome.runtime.sendMessage({ type: 'achat-reponse', id, reponse } satisfies WorkerMessage)) as ReponseAchatResultat | undefined
        return r ?? { ok: false, erreur: 'Tricobot ne répond pas. Réessaie.' }
      } catch {
        return perdu
      }
    }, () => montrerPresence())
  : null

/** Tricobot on the mail of a BL or of a purchase he handled. */
const surLeMail: TricobotSurLeMail | null = connected() ? new TricobotSurLeMail(chrome.runtime.getURL('icons/tricobot-mascot.png')) : null

/** One Tricobot at a time: the question he asks over the mail, and his thanks, come first. */
function montrerPresence(): void {
  surLeMail?.montrer(lastBadge?.state === 'ok' && !lastBadge.achat && !parDessus?.present ? (lastBadge.presence ?? null) : null)
}

/** Gmail comes back to the front while he waits for a validation on the open mail: it may
 *  have been given in ETM meanwhile (he sent the person there). Ask again, at most every 3 s. */
let dernierRetour = 0
function revenir(): void {
  if (document.visibilityState !== 'visible' || !surLeMail?.attend || !lastContext) return
  if (performance.now() - dernierRetour < 3000) return
  dernierRetour = performance.now()
  send({ type: 'context', context: lastContext })
}

function scan(): void {
  const conv = readConversation(document)
  const context: GmailContext | null = conv ? { ...conv, mailbox: readMailbox(document) } : null
  const key = JSON.stringify(context)
  if (key !== lastKey) {
    lastKey = key
    const fil = filDe(context)
    // Another conversation (or none): he never stays over a mail that is not his. The same
    // one with more of its mails rendered: the chip and Tricobot stay until the worker answers.
    if (fil === '' || fil !== lastFil) {
      lastBadge = null
      removeChip()
      parDessus?.fermer()
      surLeMail?.fermer()
    }
    lastFil = fil
    lastContext = context
    send({ type: 'context', context })
  } else if (lastBadge && !document.querySelector(`.${CHIP_CLASS}`)) {
    // Gmail re-rendered the header: put the chip back. (Only when missing —
    // re-rendering mutates the DOM and would re-trigger the observer forever.)
    renderChip(lastBadge)
  }
}

function subjectHeading(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[role="main"] h2[data-legacy-thread-id], [role="main"] h2[data-thread-perm-id]',
  )
}

function removeChip(): void {
  document.querySelectorAll(`.${CHIP_CLASS}`).forEach(el => el.remove())
}

function renderChip(badge: BadgeMessage): void {
  const heading = subjectHeading()
  if (!heading) return
  let text: string
  let modifier = ''
  if (badge.state === 'ok') {
    if (!badge.summary) {
      removeChip()
      return
    }
    text = badge.summary.text + (badge.summary.attention && !badge.achat ? ' · à vérifier' : '')
    if (badge.summary.attention) modifier = 'attention'
  } else {
    // Not logged in, ETM unreachable, no conversation: no chip. Tricobot shows
    // only where he handled a mail; the toolbar icon says a login is needed.
    removeChip()
    return
  }

  let chip = heading.parentElement?.querySelector<HTMLButtonElement>(`.${CHIP_CLASS}`) ?? null
  if (!chip) {
    removeChip()
    chip = document.createElement('button')
    chip.type = 'button'
    chip.title = 'Ouvrir le panneau Tricobot'
    chip.addEventListener('click', e => {
      e.preventDefault()
      e.stopPropagation()
      send({ type: 'open-panel' })
    })
    heading.insertAdjacentElement('afterend', chip)
  }
  chip.className = `${CHIP_CLASS}${modifier ? ` ${CHIP_CLASS}--${modifier}` : ''}`
  chip.replaceChildren()
  const img = document.createElement('img')
  img.src = chrome.runtime.getURL('icons/tricobot-32.png')
  img.alt = ''
  const label = document.createElement('span')
  label.textContent = `Tricobot · ${text}`
  chip.append(img, label)
}

chrome.runtime.onMessage.addListener((msg: BadgeMessage | RescanMessage, _sender, reply) => {
  if (msg?.type === 'rescan') {
    // The panel found no context for this tab (worker restarted, session
    // storage cleared): send it again even if nothing changed here.
    lastKey = ''
    scan()
    reply(true)
    return
  }
  if (msg?.type !== 'badge') return
  // An answer about a conversation that is no longer on screen (it came late): ignored.
  if (msg.fil !== undefined && msg.fil !== lastFil) return
  lastBadge = msg
  renderChip(msg)
  parDessus?.proposer(msg.state === 'ok' ? msg.achat : null)
  montrerPresence()
})

const observer = new MutationObserver(planifier)
observer.observe(document.body, { childList: true, subtree: true })

function onHashChange(): void {
  planifier()
}
window.addEventListener('hashchange', onHashChange)
window.addEventListener('focus', revenir)
document.addEventListener('visibilitychange', revenir)
scan()
