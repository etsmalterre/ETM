// Dictation of the Tricobot chatbot: record, stop, the text comes back
// (POST /tricobot-conversation/dictee). The person reads it before sending.

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '@/lib/api'

type EtatDictee = 'repos' | 'demande' | 'ecoute' | 'transcription'
/** A forgotten microphone stops by itself. */
const DUREE_MAX_S = 300

const FORMATS = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']

export const dicteePossible = () =>
  typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'

export function useDictee({ surTexte, surErreur }: { surTexte: (t: string) => void; surErreur: (m: string) => void }) {
  const [etat, setEtat] = useState<EtatDictee>('repos')
  const [secondes, setSecondes] = useState(0)
  const enregistreur = useRef<MediaRecorder | null>(null)
  // Changes at every start and cancel: an older recording's answer is ignored.
  const tour = useRef(0)
  const rappels = useRef({ surTexte, surErreur })
  rappels.current = { surTexte, surErreur }

  const demarrer = useCallback(async () => {
    const moi = ++tour.current
    setSecondes(0)
    setEtat('demande')
    let flux: MediaStream
    try {
      flux = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      if (tour.current !== moi) return
      setEtat('repos')
      const nom = err instanceof DOMException ? err.name : ''
      rappels.current.surErreur(
        nom === 'NotAllowedError'
          ? 'Le micro est bloqué : autorise-le dans le navigateur, à gauche de l’adresse.'
          : nom === 'NotFoundError' ? 'Aucun micro trouvé sur cet ordinateur.' : 'Le micro ne répond pas.',
      )
      return
    }
    const couper = () => flux.getTracks().forEach((t) => t.stop())
    if (tour.current !== moi) return couper()
    const mimeType = FORMATS.find((f) => MediaRecorder.isTypeSupported(f))
    const r = new MediaRecorder(flux, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 })
    const morceaux: Blob[] = []
    r.ondataavailable = (e) => { if (e.data.size) morceaux.push(e.data) }
    r.onstop = async () => {
      couper()
      if (tour.current !== moi) return
      const type = (r.mimeType || 'audio/webm').split(';')[0]
      setEtat('transcription')
      try {
        const { texte } = await apiFetch<{ texte: string }>('/tricobot-conversation/dictee', {
          method: 'POST', headers: { 'Content-Type': type }, body: new Blob(morceaux, { type }),
        })
        if (tour.current !== moi) return
        if (texte) rappels.current.surTexte(texte)
        else rappels.current.surErreur('Je n’ai rien entendu. Vérifie le micro et réessaie.')
      } catch {
        if (tour.current === moi) rappels.current.surErreur('La dictée n’a pas marché. Réessaie dans un instant.')
      }
      if (tour.current === moi) setEtat('repos')
    }
    enregistreur.current = r
    r.start()
    setEtat('ecoute')
  }, [])

  const arreter = useCallback(() => {
    if (enregistreur.current?.state === 'recording') enregistreur.current.stop()
  }, [])

  /** Drops the recording: nothing is sent. */
  const annuler = useCallback(() => {
    tour.current++
    arreter()
    setEtat('repos')
  }, [arreter])

  useEffect(() => {
    if (etat !== 'ecoute') return
    const t = setInterval(() => setSecondes((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [etat])

  useEffect(() => {
    if (etat === 'ecoute' && secondes >= DUREE_MAX_S) arreter()
  }, [etat, secondes, arreter])

  useEffect(() => annuler, [annuler])

  return { etat, secondes, demarrer, arreter, annuler }
}
