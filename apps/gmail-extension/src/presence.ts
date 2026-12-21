// Tricobot ON the mail he handled (Vincent 2026-12-15: « à chaque fois que
// Tricobot fait une action, il faut que ce soit clair et net et qu'on voie
// Tricobot apparaître sur l'email »). Two forms, from what the API says of the
// mail (`Presence`, worded by the API: this file only draws):
//
//   - a person he can count on has something to do in ETM (a réception to
//     validate): he comes OVER the mail, in the frame of overlay.ts (veil,
//     Tricobot big, red-ringed bubble), says what he prepared and offers ONE
//     button, « Ouvrir la commande … ». No « Compris »: validating in ETM is
//     what closes the loop, and the API archives the mail then. A click on the
//     veil (or Échap) lets the person read the mail: he waits in his pill.
//   - nothing to do for this person (handled, received alone, or waiting for
//     someone else): he stays beside the mail, CALM, no veil, no red: a small
//     Tricobot and his bubble at the bottom left. It is information, and it covers a bit of
//     the mail: after REPLI_MS it folds by itself into a small round pill that covers nothing
//     (Vincent 2026-12-21), a click unfolds it. Never while the mouse or the focus is on it.
//
// Red is an action to take now, never a state (the rule of every Malterre app).

import { bouton, el, laisserDefiler, zone, type Child } from './overlay'
import type { PresenceAffichee } from './types'

const RACINE = 'tricobot-pardessus'
const CALME = 'tricobot-surmail'
const PASTILLE = 'tricobot-pastille'

/** How long the calm bubble stays before it folds by itself. */
const REPLI_MS = 8000

/** What is drawn: redrawn only when it changes (Gmail re-renders all the time). */
const cle = (p: PresenceAffichee): string => JSON.stringify([p.messageId, p.etat, p.pourToi, p.titre, p.lignes, p.consigne, p.url, p.lien?.libelle])

export class TricobotSurLeMail {
  private racine: HTMLElement | null = null
  private p: PresenceAffichee | null = null
  private raf = 0
  /** The mails whose veil the person lifted to read them: he waits in his pill. */
  private readonly consultes = new Set<string>()
  /** The mails whose calm bubble the person folded. */
  private readonly replies = new Set<string>()
  /** The mail whose bubble the person unfolded: it stays until they fold it. */
  private ouvert: string | null = null
  /** The mail whose bubble folded by itself, for this visit only: he shows again next time. */
  private efface: string | null = null
  private minuterie: number | undefined

  constructor(private readonly mascotte: string) {}

  /** What he says on the open conversation (null: nothing). Called on every badge. */
  montrer(p: PresenceAffichee | null): void {
    if (!p) return this.fermer()
    const meme = this.p !== null && cle(this.p) === cle(p)
    // The réception was validated meanwhile: he says it, unfolded.
    if (this.p && this.p.messageId === p.messageId && this.p.etat === 'attend' && p.etat === 'fait') {
      this.replies.delete(p.messageId)
      this.efface = null
    }
    this.p = p
    if (meme && this.racine?.isConnected) return
    this.dessiner()
  }

  /** The conversation changed, or the extension was reloaded: he leaves at once. */
  fermer(): void {
    window.clearTimeout(this.minuterie)
    this.ouvert = null
    this.efface = null
    cancelAnimationFrame(this.raf)
    document.removeEventListener('keydown', this.surTouche, true)
    this.racine?.remove()
    this.racine = null
    this.p = null
  }

  /** Whether he waits for this person on the open mail (the page then asks again when it
   *  comes back to the front: the réception may have been validated in ETM meanwhile). */
  get attend(): boolean {
    return this.p?.etat === 'attend'
  }

  private readonly surTouche = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.p && this.voile(this.p)) {
      e.stopPropagation()
      this.consulter(true)
    }
  }

  private voile(p: PresenceAffichee): boolean {
    return p.etat === 'attend' && p.pourToi && !this.consultes.has(p.messageId)
  }

  private consulter(c: boolean): void {
    if (!this.p) return
    if (c) this.consultes.add(this.p.messageId)
    else this.consultes.delete(this.p.messageId)
    this.dessiner()
  }

  private replier(r: boolean): void {
    if (!this.p) return
    if (r) this.replies.add(this.p.messageId)
    else this.replies.delete(this.p.messageId)
    this.ouvert = r ? null : this.p.messageId
    this.efface = null
    this.dessiner()
  }

  /** Fold the calm bubble by itself, unless the person unfolded it. */
  private replierSeul(parole: HTMLElement, p: PresenceAffichee): void {
    if (this.ouvert === p.messageId) return
    const lancer = () => {
      window.clearTimeout(this.minuterie)
      this.minuterie = window.setTimeout(() => {
        if (this.p?.messageId !== p.messageId || parole.matches(':hover, :focus-within')) return
        this.efface = p.messageId
        this.dessiner()
      }, REPLI_MS)
    }
    parole.addEventListener('mouseenter', () => window.clearTimeout(this.minuterie))
    parole.addEventListener('mouseleave', lancer)
    parole.addEventListener('focusout', lancer)
    lancer()
  }

  /** Follow Gmail's main pane every frame (a resize, the side panel opening). */
  private suivre(): void {
    cancelAnimationFrame(this.raf)
    const pas = () => {
      const racine = this.racine
      if (!racine) return
      const r = zone()
      if (racine.classList.contains(PASTILLE)) {
        // The calm one is small and stands in the margin, left of Gmail's « Répondre ».
        const calme = racine.classList.contains(`${PASTILLE}--calme`)
        Object.assign(racine.style, { left: `${r.left + (calme ? 10 : 16)}px`, top: `${r.top + r.height - (calme ? 58 : 76)}px` })
      }
      else Object.assign(racine.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
      this.raf = requestAnimationFrame(pas)
    }
    pas()
  }

  private image(cls: string): HTMLImageElement {
    const img = el('img', cls)
    img.src = this.mascotte
    img.alt = ''
    return img
  }

  private pastille(titre: string, action: string, calme: boolean, onclick: () => void): HTMLElement {
    const b = el('button', `${PASTILLE}${calme ? ` ${PASTILLE}--calme` : ''}`)
    b.type = 'button'
    b.title = calme ? `${titre} ${action}` : action
    if (calme) b.setAttribute('aria-label', `${titre} ${action} : voir ce qu’il en dit`)
    if (calme) b.append(this.image(''))
    else b.append(this.image(''), el('span', '', el('span', `${PASTILLE}-titre`, titre), el('span', `${PASTILLE}-action`, action)))
    b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onclick() })
    return b
  }

  /** The link to where the work is done: a real link, so a middle click works too. */
  private lien(p: PresenceAffichee, cls: string, apres?: () => void): HTMLAnchorElement | null {
    if (!p.url || !p.lien) return null
    const a = el('a', cls, p.lien.libelle)
    a.href = p.url
    a.target = '_blank'
    a.rel = 'noopener'
    a.addEventListener('click', e => { e.stopPropagation(); apres?.() })
    return a
  }

  private dessiner(): void {
    const p = this.p
    window.clearTimeout(this.minuterie)
    cancelAnimationFrame(this.raf)
    document.removeEventListener('keydown', this.surTouche, true)
    this.racine?.remove()
    this.racine = null
    if (!p) return

    if (this.voile(p)) this.racine = this.parDessus(p)
    else if (p.etat === 'attend' && p.pourToi) this.racine = this.pastille('Tricobot attend ta validation', 'Reprendre', false, () => this.consulter(false))
    else if (this.replies.has(p.messageId) || this.efface === p.messageId) this.racine = this.pastille('Tricobot', p.etat === 'fait' ? 'a géré ce mail' : 'a traité ce mail', true, () => this.replier(false))
    else this.racine = this.calme(p)
    document.body.append(this.racine)
    this.suivre()
  }

  /** Over the mail: someone who can validate has something to do in ETM. */
  private parDessus(p: PresenceAffichee): HTMLElement {
    const racine = el('div', RACINE)
    racine.setAttribute('role', 'dialog')
    racine.setAttribute('aria-label', 'Tricobot a traité ce mail et attend ta validation dans ETM')
    // Gmail's keyboard shortcuts (« e » archives, « # » deletes) must not fire from his bubble.
    for (const type of ['keydown', 'keypress', 'keyup'] as const) racine.addEventListener(type, e => { if (e.key !== 'Escape') e.stopPropagation() })
    laisserDefiler(racine)

    const voile = el('div', `${RACINE}-voile`)
    voile.title = 'Clique pour lire le mail'
    voile.addEventListener('click', () => this.consulter(true))

    const [premiere, ...autres] = p.lignes
    const contenu: Child[] = [
      el('p', `${RACINE}-titre`, p.titre),
      premiere ? el('div', `${RACINE}-lu`, el('p', `${RACINE}-phrase`, premiere), ...autres.map(l => el('p', `${RACINE}-objet ${RACINE}-suite`, l))) : null,
      p.consigne ? el('p', `${RACINE}-texte`, p.consigne) : null,
      el('div', `${RACINE}-actions`,
        bouton('Lire le mail', 'discret', () => this.consulter(true)),
        // Once in ETM he steps aside: back in Gmail the mail is readable, and he says what became of it.
        this.lien(p, 'tricobot-btn primaire tricobot-btn-lien', () => this.consulter(true)),
      ),
    ]
    racine.append(
      voile,
      el('p', `${RACINE}-aide`, 'Clique sur le fond pour lire le mail'),
      el('div', `${RACINE}-parole`, this.image(`${RACINE}-mascotte`), el('div', `${RACINE}-bulle-cadre`, el('span', `${RACINE}-queue`), el('div', `${RACINE}-bulle`, ...contenu))),
    )
    document.addEventListener('keydown', this.surTouche, true)
    return racine
  }

  /** Beside the mail: nothing to do for this person. */
  private calme(p: PresenceAffichee): HTMLElement {
    const racine = el('div', CALME)
    racine.setAttribute('role', 'status')
    const fermer = el('button', `${CALME}-replier`, '×')
    fermer.type = 'button'
    fermer.title = 'Réduire'
    fermer.setAttribute('aria-label', 'Réduire Tricobot')
    fermer.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); this.replier(true) })
    const bulle = el('div', `${CALME}-bulle`,
      fermer,
      el('p', `${CALME}-titre`, p.titre),
      ...p.lignes.map(l => el('p', `${CALME}-ligne`, l)),
      p.consigne ? el('p', `${CALME}-ligne`, p.consigne) : null,
      this.lien(p, `${CALME}-lien`),
    )
    const parole = el('div', `${CALME}-parole`, this.image(`${CALME}-mascotte`), bulle)
    laisserDefiler(parole)
    this.replierSeul(parole, p)
    racine.append(parole)
    return racine
  }
}
