// The documents given to the Tricobot chatbot, made readable for it in the
// browser: a PDF goes as it is, a picture is shrunk, Excel and Word become
// text (the file itself never leaves the browser). The API's half:
// apps/api/src/lib/tricobot-conversation/fichiers.ts.

export type TypeFichier = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'text/plain'

export interface FichierJoint {
  cle: string
  nom: string
  type: TypeFichier
  /** Base64, or the text itself for text/plain. */
  contenu: string
}

export const ACCEPTES = '.pdf,.png,.jpg,.jpeg,.webp,.gif,.xlsx,.xls,.xlsm,.csv,.docx,.txt,.eml'
export const FICHIERS_MAX = 8
/** All the documents of a conversation: they are sent again with each question
 *  and the API takes 25 MB. */
export const POIDS_MAX = 16_000_000
const TEXTE_MAX = 150_000
const COTE_MAX = 2000

/** A refusal shown to the person as it is. */
export class FichierRefuse extends Error {}

function enBase64(b: Blob): Promise<string> {
  return new Promise((ok, ko) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ''))
    r.onerror = () => ko(r.error)
    r.readAsDataURL(b)
  })
}

async function reduire(f: File): Promise<Blob> {
  const image = await createImageBitmap(f)
  const k = Math.min(1, COTE_MAX / Math.max(image.width, image.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(image.width * k))
  c.height = Math.max(1, Math.round(image.height * k))
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('no canvas')
  // JPEG has no transparency: a see-through PNG would turn black.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(image, 0, 0, c.width, c.height)
  image.close()
  return new Promise((ok, ko) => c.toBlob((b) => (b ? ok(b) : ko(new Error('no picture'))), 'image/jpeg', 0.88))
}

async function classeurEnTexte(f: File): Promise<string> {
  const XLSX = await import('xlsx')
  const classeur = XLSX.read(await f.arrayBuffer(), { type: 'array', cellNF: true })
  // SheetJS writes Excel's plain date the American way (12/3/26 for 3 December).
  for (const nom of classeur.SheetNames) {
    for (const [adresse, c] of Object.entries(classeur.Sheets[nom])) {
      if (adresse.startsWith('!') || c.t !== 'n' || !XLSX.SSF.is_date(String(c.z ?? ''))) continue
      const v = Math.round(c.v * 1440) / 1440 // to the minute
      c.w = XLSX.SSF.format(v < 1 ? 'hh:mm' : v % 1 ? 'dd/mm/yyyy hh:mm' : 'dd/mm/yyyy', v)
    }
  }
  return classeur.SheetNames.map((nom) => {
    const csv = XLSX.utils.sheet_to_csv(classeur.Sheets[nom], { FS: ';', blankrows: false }).replace(/^;+$/gm, '').trim()
    return csv ? `Feuille « ${nom} »\n${csv}` : ''
  })
    .filter(Boolean)
    .join('\n\n')
}

/** The text of a Word document's XML: a line per paragraph, a tab per cell. */
export function texteWord(xml: string): string {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const lire = (n: Element): string => {
    let t = ''
    for (const e of Array.from(n.children)) {
      if (e.localName === 't') t += e.textContent ?? ''
      else if (e.localName === 'tab') t += '\t'
      else if (e.localName === 'br') t += '\n'
      else if (e.localName === 'p') t += `${lire(e)}\n`
      else if (e.localName === 'tc') t += `${lire(e).trim().replace(/\n+/g, ' ')}\t`
      else if (e.localName === 'tr') t += `${lire(e).trimEnd()}\n`
      // Deleted text of the tracked changes, and the fallback twin of a drawing.
      else if (e.localName !== 'del' && e.localName !== 'Fallback') t += lire(e)
    }
    return t
  }
  return lire(doc.documentElement).replace(/\n{3,}/g, '\n\n').trim()
}

async function wordEnTexte(f: File): Promise<string> {
  // A .docx is a zip: SheetJS carries a reader, no other library needed.
  const { CFB } = await import('xlsx')
  const zip = CFB.read(new Uint8Array(await f.arrayBuffer()), { type: 'array' })
  const partie = CFB.find(zip, '/word/document.xml')
  if (!partie) throw new Error('no document.xml')
  return texteWord(new TextDecoder().decode(new Uint8Array(partie.content as unknown as ArrayLike<number>)))
}

export async function preparerFichier(f: File): Promise<FichierJoint> {
  const nom = f.name || 'capture.png'
  const ext = /\.([a-z0-9]+)$/i.exec(nom)?.[1]?.toLowerCase() ?? ''
  const joint = (type: TypeFichier, contenu: string): FichierJoint => ({ cle: crypto.randomUUID(), nom, type, contenu })
  const enTexte = (t: string) => {
    if (!t.trim()) throw new FichierRefuse(`« ${nom} » est vide.`)
    if (t.length > TEXTE_MAX) throw new FichierRefuse(`« ${nom} » est trop long : garde seulement la partie utile.`)
    return joint('text/plain', t)
  }
  if (f.size === 0) throw new FichierRefuse(`« ${nom} » est vide.`)
  if (f.size > 40_000_000) throw new FichierRefuse(`« ${nom} » est trop lourd.`)
  if (['doc', 'ppt', 'pptx', 'odt', 'ods'].includes(ext))
    throw new FichierRefuse(`Je ne lis pas les fichiers .${ext} : enregistre « ${nom} » en PDF et redonne-le-moi.`)
  try {
    if (ext === 'pdf' || f.type === 'application/pdf') return joint('application/pdf', await enBase64(f))
    if (['xlsx', 'xls', 'xlsm'].includes(ext)) return enTexte(await classeurEnTexte(f))
    if (ext === 'docx') return enTexte(await wordEnTexte(f))
    if (['csv', 'txt', 'eml'].includes(ext)) {
      const octets = await f.arrayBuffer()
      // Excel on Windows writes its CSV in Windows-1252.
      let t: string
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(octets) } catch { t = new TextDecoder('windows-1252').decode(octets) }
      return enTexte(t)
    }
    if (f.type.startsWith('image/')) return joint('image/jpeg', await enBase64(await reduire(f)))
  } catch (err) {
    if (err instanceof FichierRefuse) throw err
    throw new FichierRefuse(`Je n’arrive pas à lire « ${nom} ».`)
  }
  throw new FichierRefuse(`Je ne lis pas ce type de fichier (« ${nom} »). Je lis les PDF, les images, Excel et Word.`)
}

export const poids = (fichiers: readonly FichierJoint[]) => fichiers.reduce((n, f) => n + f.contenu.length * 0.75, 0)
