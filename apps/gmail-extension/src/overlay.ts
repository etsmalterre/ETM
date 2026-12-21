// Tricobot comes OVER the mail (Vincent 2026-12-14: « on voit Tricobot arriver
// par-dessus l'email de façon vraiment très claire, comme on fait dans
// l'application ETM sur les BL ennoblisseur »). The same frame as ETM's
// `apps/web/src/components/tricobot/TricobotParDessus.tsx`, redone in plain DOM
// for Gmail's page (styles: static/content.css): the mail goes dark under a
// veil while Gmail's left menu stays usable, Tricobot stands at the bottom
// left, big, and speaks in his red-ringed bubble. A click on the veil lets the
// person read the mail: he waits in a pill (« Tricobot attend ta réponse ·
// Reprendre »).
//
// What he says (agent « Achats divers », supervisé), ONE question per measure
// (Vincent 2026-12-14):
//   - no doubt: the information he took from the mail, and « Est-ce correct ? »
//     Oui / Non. Non asks what is not correct (required): it is what the next
//     version is written from. That answer is his Fiabilité.
//   - a doubt: « En autonomie, je ne l'aurais pas traité sans toi », why, what
//     he reads, and « J'aurais bien fait ? » Oui / Non (Non says what would
//     have let him decide alone): his Discernement. Then what becomes of the
//     mail (record it, or leave it); both answers leave together.
//
// This module only draws and collects the answer; the content script gives it
// the point to show and the function that sends the answer to the worker.

import type { PointAchat, ReponseAchat } from './types'

export type Envoi = (id: number, reponse: ReponseAchat) => Promise<{ ok: true; point: PointAchat | null } | { ok: false; erreur: string }>

type Etape =
  | 'question' // Est-ce correct ? or, on a doubt, J'aurais bien fait (de te demander) ?
  | 'pourquoi' // Non: what is not correct
  | 'suite' // a doubt, once judged: what becomes of the mail
  | 'discernement' // a doubt settled without its judgement: J'aurais bien fait ?
  | 'merci' // said, then he leaves

const RACINE = 'tricobot-pardessus'
const PASTILLE = 'tricobot-pastille'

export type Child = Node | string | null | false | undefined

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  for (const c of children) if (c) e.append(c)
  return e
}

export function bouton(texte: string, cls: string, onclick: () => void, disabled = false): HTMLButtonElement {
  const b = el('button', `tricobot-btn ${cls}`, texte)
  b.type = 'button'
  b.disabled = disabled
  b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onclick() })
  return b
}

/** Gmail's main pane is as TALL AS ITS MAIL: it scrolls inside an ancestor. What clips it
 *  (every ancestor that does not let its content overflow) is looked up once a second, not
 *  every frame. */
let coupe: { main: Element; par: Element[]; le: number } | null = null
function coupants(main: Element): Element[] {
  const t = performance.now()
  if (coupe && coupe.main === main && t - coupe.le < 1000) return coupe.par
  const par: Element[] = []
  for (let e = main.parentElement; e && e !== document.documentElement; e = e.parentElement) {
    const c = getComputedStyle(e)
    if (c.overflowX !== 'visible' || c.overflowY !== 'visible') par.push(e)
  }
  coupe = { main, par, le: t }
  return par
}

/** The element that scrolls the mail: the nearest ancestor of the main pane that really
 *  scrolls, else the page. */
function defilant(): Element {
  const main = document.querySelector('[role="main"]')
  for (let e: Element | null = main; e && e !== document.documentElement; e = e.parentElement) {
    if (e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)) return e
  }
  return document.scrollingElement ?? document.documentElement
}

/** The zone he covers: what is VISIBLE of Gmail's main pane (the mail), so that he always
 *  stands in view whatever the mail's length and however far it is scrolled; else the whole
 *  window. */
export function zone(): DOMRect {
  const fenetre = new DOMRect(0, 0, window.innerWidth, window.innerHeight)
  const main = document.querySelector('[role="main"]')
  if (!main) return fenetre
  const r = main.getBoundingClientRect()
  let gauche = Math.max(r.left, 0)
  let haut = Math.max(r.top, 0)
  let droite = Math.min(r.right, window.innerWidth)
  let bas = Math.min(r.bottom, window.innerHeight)
  for (const e of coupants(main)) {
    const c = e.getBoundingClientRect()
    gauche = Math.max(gauche, c.left + e.clientLeft)
    haut = Math.max(haut, c.top + e.clientTop)
    droite = Math.min(droite, c.left + e.clientLeft + e.clientWidth)
    bas = Math.min(bas, c.top + e.clientTop + e.clientHeight)
  }
  return droite - gauche > 300 && bas - haut > 200 ? new DOMRect(gauche, haut, droite - gauche, bas - haut) : fenetre
}

/** He stands over the mail, fixed: the wheel turned over him still scrolls the mail
 *  (except inside a field that scrolls its own text). */
export function laisserDefiler(racine: HTMLElement): void {
  racine.addEventListener('wheel', e => {
    const champ = (e.target as Element | null)?.closest?.('textarea')
    if (champ && champ.scrollHeight > champ.clientHeight) return
    const d = defilant()
    const pas = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? d.clientHeight : 1
    d.scrollBy({ left: e.deltaX * pas, top: e.deltaY * pas })
  }, { passive: true })
}

export class TricobotParDessus {
  private racine: HTMLElement | null = null
  private pastille: HTMLElement | null = null
  private point: PointAchat | null = null
  private etape: Etape = 'question'
  private envoiEnCours = false
  private erreur: string | null = null
  private texte = ''
  private justifie: boolean | null = null
  /** What he says once answered, and what happens when he leaves. */
  private mot = ''
  private retourBoite = false
  private minuterie: number | undefined
  private raf = 0
  /** The points whose mail the person chose to read: he waits in his pill. */
  private readonly consultes = new Set<number>()
  /** A point offered while he was finishing with the previous one. */
  private suivant: PointAchat | null | undefined

  constructor(
    private readonly mascotte: string,
    private readonly envoyer: Envoi,
    /** He has finished and left the mail. */
    private readonly parti: () => void = () => {},
  ) {}

  /** The point Tricobot waits for an answer on (null: none). Called on every badge. */
  proposer(p: PointAchat | null): void {
    // Finishing with the current point (his thanks, the discernment question): the next one waits.
    if (this.point && this.etape !== 'question') {
      this.suivant = p
      return
    }
    if (!p) return this.fermer()
    if (this.point?.id === p.id) {
      // Gmail re-rendered, or the same answer came again: keep what the person is doing.
      if (!this.racine?.isConnected && !this.pastille?.isConnected) this.dessiner()
      return
    }
    this.point = p
    this.etape = 'question'
    this.erreur = null
    this.texte = ''
    this.justifie = null
    this.dessiner()
  }

  /** Whether he is over the mail or waits in his pill, his goodbye included: the calm
   *  Tricobot (presence.ts) then stays away. */
  get present(): boolean {
    return this.point !== null
  }

  /** The conversation changed, or the extension was reloaded: he leaves at once. */
  fermer(): void {
    window.clearTimeout(this.minuterie)
    cancelAnimationFrame(this.raf)
    document.removeEventListener('keydown', this.surTouche, true)
    this.racine?.remove()
    this.pastille?.remove()
    this.racine = null
    this.pastille = null
    this.point = null
    this.etape = 'question'
    this.suivant = undefined
    this.envoiEnCours = false
  }

  private readonly surTouche = (e: KeyboardEvent): void => {
    // Échap = « let me read the mail », as a click on the veil.
    if (e.key === 'Escape' && this.racine?.isConnected && this.etape === 'question' && this.point) {
      e.stopPropagation()
      this.consulter(true)
    }
  }

  private consulter(c: boolean): void {
    if (!this.point) return
    if (c) this.consultes.add(this.point.id)
    else this.consultes.delete(this.point.id)
    this.dessiner()
  }

  /** Follow Gmail's main pane every frame (a resize, the side panel opening). */
  private suivre(): void {
    cancelAnimationFrame(this.raf)
    const pas = () => {
      const r = zone()
      if (this.racine) Object.assign(this.racine.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
      if (this.pastille) Object.assign(this.pastille.style, { left: `${r.left + 16}px`, top: `${r.top + r.height - 76}px` })
      if (this.racine || this.pastille) this.raf = requestAnimationFrame(pas)
    }
    pas()
  }

  private dessiner(): void {
    const p = this.point
    this.racine?.remove()
    this.pastille?.remove()
    this.racine = null
    this.pastille = null
    document.removeEventListener('keydown', this.surTouche, true)
    if (!p) return

    if (this.consultes.has(p.id) && this.etape === 'question') {
      const b = el('button', PASTILLE)
      b.type = 'button'
      b.title = 'Reprendre'
      const img = el('img', '')
      img.src = this.mascotte
      img.alt = ''
      b.append(img, el('span', '', el('span', `${PASTILLE}-titre`, 'Tricobot attend ta réponse'), el('span', `${PASTILLE}-action`, 'Reprendre')))
      b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); this.consulter(false) })
      this.pastille = b
      document.body.append(b)
      this.suivre()
      return
    }

    const racine = el('div', RACINE)
    racine.setAttribute('role', 'dialog')
    racine.setAttribute('aria-label', 'Tricobot a lu ce mail et attend ta réponse')
    // Gmail's keyboard shortcuts (« e » archives, « # » deletes) must never fire while typing to him.
    for (const type of ['keydown', 'keypress', 'keyup'] as const) racine.addEventListener(type, e => { if (e.key !== 'Escape') e.stopPropagation() })

    laisserDefiler(racine)

    const voile = el('div', `${RACINE}-voile`)
    voile.title = 'Clique pour lire le mail'
    if (this.etape === 'question') voile.addEventListener('click', () => this.consulter(true))
    const aide = el('p', `${RACINE}-aide`, 'Clique sur le fond pour lire le mail')

    const img = el('img', `${RACINE}-mascotte`)
    img.src = this.mascotte
    img.alt = ''
    const bulle = el('div', `${RACINE}-bulle`, ...this.contenu(p))
    racine.append(voile)
    if (this.etape === 'question') racine.append(aide)
    racine.append(el('div', `${RACINE}-parole`, img, el('div', `${RACINE}-bulle-cadre`, el('span', `${RACINE}-queue`), bulle)))
    this.racine = racine
    document.body.append(racine)
    document.addEventListener('keydown', this.surTouche, true)
    this.suivre()
    racine.querySelector<HTMLTextAreaElement>('textarea')?.focus()
  }

  private redessiner(): void {
    if (this.racine?.isConnected || this.pastille?.isConnected) this.dessiner()
  }

  /** What he read, said the same way at every step. */
  private lu(p: PointAchat): HTMLElement {
    // What was bought as a plain title, then the ONE piece of information taken from the mail.
    // Nothing else (merchant, order number, amount): the mail is right behind him, and the
    // panel's « Achat » card keeps the details (Vincent 2026-12-14: « faut faire simple »).
    if (!p.information) return el('div', `${RACINE}-lu`, el('p', `${RACINE}-phrase`, p.phrase))
    return el('div', `${RACINE}-lu`,
      el('p', `${RACINE}-objet`, p.objet ?? ''),
      el('p', `${RACINE}-phrase`, p.information),
    )
  }

  private contenu(p: PointAchat): Child[] {
    const erreur = this.erreur ? el('p', `${RACINE}-erreur`, this.erreur) : null
    const occupe = this.envoiEnCours

    if (this.etape === 'merci') return [el('p', `${RACINE}-titre`, this.mot)]

    if (this.etape === 'pourquoi') {
      const zoneTexte = this.champ('C’est ce qui me fera progresser. (obligatoire)')
      const envoyer = bouton('Envoyer à Tricobot', 'primaire', () => void this.repondre({ type: 'non', pourquoi: this.texte.trim() }), occupe || !this.texte.trim())
      zoneTexte.addEventListener('input', () => { envoyer.disabled = this.envoiEnCours || !this.texte.trim() })
      return [
        el('p', `${RACINE}-titre`, 'D’accord, je n’enregistre rien et je laisse ce mail.'),
        el('p', `${RACINE}-question`, 'Qu’est-ce qui n’est pas correct ?'),
        zoneTexte,
        erreur,
        el('div', `${RACINE}-actions`, bouton('Retour', 'discret', () => { this.etape = 'question'; this.erreur = null; this.dessiner() }, occupe), envoyer),
      ]
    }

    // A doubt, second half: he knows whether he was right to ask; what becomes of the mail?
    // Both answers leave together.
    if (this.etape === 'suite') {
      const justifie = this.justifie === true
      // After a « Oui » the why is offered, never asked for (Vincent 2026-12-21).
      const zoneTexte = this.champ(justifie ? 'Ça m’aidera à reconnaître les cas comme celui-ci. (facultatif)' : 'C’est ce qui me fera progresser. (obligatoire)')
      const manque = () => !justifie && !this.texte.trim()
      const avec = () => ({ justifie, ...(this.texte.trim() ? { commentaire: this.texte.trim() } : {}) })
      const boutons = p.applicable
        ? [
            bouton('Oui', 'primaire', () => void this.repondre({ type: 'appliquer', ...avec() }), occupe || manque()),
            bouton('Non, laisse-le', 'contour', () => void this.repondre({ type: 'laisser', ...avec() }), occupe || manque()),
          ]
        : [bouton('D’accord', 'primaire', () => void this.repondre({ type: 'laisser', ...avec() }), occupe || manque())]
      zoneTexte.addEventListener('input', () => { for (const b of boutons) b.disabled = this.envoiEnCours || manque() })
      return [
        el('p', `${RACINE}-titre`, justifie ? 'D’accord, j’ai bien fait de te demander.' : 'D’accord, j’aurais pu le traiter seul.'),
        el('p', `${RACINE}-question`, justifie ? 'Tu veux m’expliquer pourquoi ?' : 'Qu’est-ce qui m’aurait permis de décider seul ?'),
        zoneTexte,
        this.lu(p),
        erreur,
        el('div', `${RACINE}-ligne`,
          el('p', `${RACINE}-question`, p.applicable ? 'Je l’enregistre dans ETM et j’archive ce mail ?' : 'Je ne sais pas à quel achat le rattacher : je le laisse dans ta boîte.'),
          ...boutons,
        ),
        el('div', `${RACINE}-actions`, bouton('Retour', 'discret', () => { this.etape = 'question'; this.justifie = null; this.erreur = null; this.dessiner() }, occupe)),
      ]
    }

    // A doubt settled without that answer (an older API, or a call that failed half-way).
    if (this.etape === 'discernement') {
      const oui = bouton('Oui', this.justifie === true ? 'choisi' : 'contour', () => { this.justifie = true; this.dessiner() }, occupe)
      const non = bouton('Non', this.justifie === false ? 'choisi' : 'contour', () => { this.justifie = false; this.dessiner() }, occupe)
      const suite: Child[] = []
      if (this.justifie !== null) {
        const zoneTexte = this.champ(this.justifie ? 'Qu’est-ce qui rendait ce cas douteux ? (facultatif)' : 'Qu’est-ce qui m’aurait permis de décider seul ? (obligatoire)')
        const manque = () => this.justifie === false && !this.texte.trim()
        const envoyer = bouton('Envoyer à Tricobot', 'primaire', () => void this.repondre({ type: 'discernement', justifie: this.justifie!, commentaire: this.texte.trim() || undefined }), occupe || manque())
        zoneTexte.addEventListener('input', () => { envoyer.disabled = this.envoiEnCours || manque() })
        suite.push(zoneTexte, erreur, el('div', `${RACINE}-actions`, envoyer))
      }
      return [
        el('p', `${RACINE}-titre`, this.mot),
        el('p', `${RACINE}-texte`, 'En autonomie, je n’aurais pas traité ce mail sans toi.'),
        el('div', `${RACINE}-ligne`, el('p', `${RACINE}-question`, 'J’aurais bien fait ?'), oui, non),
        ...suite,
      ]
    }

    // The question. No doubt: is what he took from the mail correct? (his Fiabilité)
    if (p.decision === 'saisie') {
      return [
        el('p', `${RACINE}-titre`, 'J’ai lu ce mail. J’y ai pris cette information :'),
        this.lu(p),
        erreur,
        el('div', `${RACINE}-ligne`,
          el('p', `${RACINE}-question`, 'Est-ce correct ?'),
          bouton('Oui', 'primaire', () => void this.repondre({ type: 'oui' }), occupe),
          bouton('Non', 'contour', () => { this.etape = 'pourquoi'; this.erreur = null; this.dessiner() }, occupe),
        ),
      ]
    }
    // A doubt: he would not have handled this mail alone, says why, and asks whether he was
    // right (his Discernement). What becomes of the mail comes next (`suite`).
    const versLaSuite = (justifie: boolean) => () => { this.justifie = justifie; this.texte = ''; this.etape = 'suite'; this.erreur = null; this.dessiner() }
    return [
      el('p', `${RACINE}-titre`, 'J’ai lu ce mail. En autonomie, je ne l’aurais pas traité sans toi.'),
      el('div', `${RACINE}-doute`,
        el('p', `${RACINE}-doute-titre`, 'Ce qui me fait douter'),
        p.doutes.length ? el('ul', '', ...p.doutes.map(d => el('li', '', d))) : null,
      ),
      el('p', `${RACINE}-texte`, 'Voici ce que j’y lis :'),
      this.lu(p),
      erreur,
      el('div', `${RACINE}-ligne`,
        el('p', `${RACINE}-question`, 'J’aurais bien fait ?'),
        bouton('Oui', 'primaire', versLaSuite(true), occupe),
        bouton('Non', 'contour', versLaSuite(false), occupe),
      ),
    ]
  }

  private champ(placeholder: string): HTMLTextAreaElement {
    const t = el('textarea', `${RACINE}-champ`)
    t.rows = 3
    t.maxLength = 2000
    t.placeholder = placeholder
    t.value = this.texte
    t.addEventListener('input', () => { this.texte = t.value })
    return t
  }

  private async repondre(reponse: ReponseAchat): Promise<void> {
    const p = this.point
    if (!p || this.envoiEnCours) return
    this.envoiEnCours = true
    this.erreur = null
    this.redessiner()
    const r = await this.envoyer(p.id, reponse)
    // He was closed meanwhile (another conversation opened).
    if (this.point?.id !== p.id) return
    this.envoiEnCours = false
    if (!r.ok) {
      this.erreur = r.erreur
      this.redessiner()
      return
    }
    const archive = !!r.point?.archive
    const quoi = r.point?.achat?.designation || p.lecture.marchand || 'cet achat'
    const range = archive ? 'et j’ai archivé ce mail' : 'le mail reste dans ta boîte (je n’ai pas pu l’archiver)'
    this.texte = ''
    switch (reponse.type) {
      case 'oui':
        this.quitter(`C’est noté : « ${quoi} » est à jour dans ETM, ${range}.`, archive)
        break
      case 'non':
        this.quitter('Merci, c’est noté. Je n’ai rien enregistré et je laisse ce mail dans ta boîte.', false)
        break
      // The judgement of his doubt left with it; an API that did not take it asks after.
      case 'appliquer': {
        const mot = `C’est fait : « ${quoi} » est à jour dans ETM, ${range}.`
        if (r.point?.question === 'discernement') this.demander(mot, archive)
        else this.quitter(mot, archive)
        break
      }
      case 'laisser': {
        const mot = 'D’accord : je n’enregistre rien et je laisse ce mail dans ta boîte.'
        if (r.point?.question === 'discernement') this.demander(mot, false)
        else this.quitter(mot, false)
        break
      }
      default:
        this.quitter('Merci, je m’en souviendrai.', this.retourBoite)
    }
  }

  /** An aide settled without its judgement: « J'aurais bien fait ? », before he leaves. */
  private demander(mot: string, retourBoite: boolean): void {
    this.mot = mot
    this.retourBoite = retourBoite
    this.justifie = null
    this.etape = 'discernement'
    this.dessiner()
  }

  /** He says it, then leaves; an archived mail's conversation is closed as Gmail does. */
  private quitter(mot: string, retourBoite: boolean): void {
    this.mot = mot
    this.etape = 'merci'
    this.dessiner()
    this.minuterie = window.setTimeout(() => {
      const suivant = this.suivant
      this.fermer()
      if (retourBoite) window.location.hash = '#inbox'
      else if (suivant) this.proposer(suivant)
      this.parti()
    }, 2400)
  }
}
