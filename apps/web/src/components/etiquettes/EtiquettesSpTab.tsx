// « Étiquettes » tab of a Clients › Commandes order line — Simone Pérèle roll
// labels (LIVA #1200). Shown only for clients whose labels are switched on in
// Clients › Gestion.
//
// Flow (LIVA #1449): the rolls arrive with their defects and bonification
// (read from the dyer's BL at the reception) → type the laize → print or
// send MATEL the labels. No more tableau de métrage. Rules and storage:
// apps/api/src/lib/etiquettes-sp.ts; grid + auto-save: ./mesures-sp.tsx.

import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, AtSign, Barcode, Loader2, Printer } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SendEmailDialog } from '@/components/email/SendEmailDialog'
import { apiFetch, API_URL } from '@/lib/api'
import { postEmail } from '@/lib/email'
import {
  BatchFields, LoadState, MesuresTable, SaveStatus, useEtiquettesDraft, useRollSelection,
  type EtiquettesPayload,
} from './mesures-sp'

interface LinePayload extends EtiquettesPayload { ligneId: number }

export function EtiquettesSpTab({ ligneId }: { ligneId: number }) {
  const { data, isLoading, isError, isFetching } = useQuery<LinePayload>({
    queryKey: ['etiquettes-sp-ligne', ligneId],
    queryFn: () => apiFetch(`/etiquettes-sp/lignes/${ligneId}`),
    // Always reload on opening: a reception may have corrected a roll's
    // defects. The local draft is the source of truth once hydrated.
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  })

  const draft = useEtiquettesDraft({ data, ready: !isFetching, putUrl: `/etiquettes-sp/lignes/${ligneId}` })
  const rolls = data?.rolls ?? []
  const selection = useRollSelection(rolls)
  useEffect(() => {
    if (draft.hydrated) selection.selectUnshipped()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.hydrated])

  // ── Documents ────────────────────────────────────────────
  const [docError, setDocError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [emailOpen, setEmailOpen] = useState(false)
  const pdfPath = `/etiquettes-sp/lignes/${ligneId}/etiquettes/pdf?rolls=${selection.selectedIds.join(',')}`

  /** Saves, then asks the API for the document so a refusal (missing measure,
   *  bad EAN) shows here in words instead of as JSON in a new tab. */
  const fetchDoc = async (): Promise<Blob | null> => {
    setDocError(null)
    if (selection.selectedIds.length === 0) { setDocError('Cochez au moins un rouleau.'); return null }
    setBusy(true)
    try {
      await draft.flush()
      const res = await fetch(`${API_URL}${pdfPath}`, { credentials: 'include' })
      if (!res.ok) {
        let msg = `Erreur HTTP ${res.status}`
        try { const j = await res.json(); if (typeof j?.message === 'string') msg = j.message } catch { /* keep */ }
        setDocError(msg)
        return null
      }
      return await res.blob()
    } catch {
      setDocError("L'enregistrement a échoué — réessayez.")
      return null
    } finally {
      setBusy(false)
    }
  }
  const printDoc = async () => {
    const blob = await fetchDoc()
    if (blob) window.open(URL.createObjectURL(blob), '_blank')
  }
  const sendDoc = async () => {
    const blob = await fetchDoc()
    if (blob) setEmailOpen(true)
  }

  // ── Render ───────────────────────────────────────────────
  if (isLoading || (data && !draft.hydrated && !isError)) return <LoadState />
  if (isError || !data) return <LoadState error />

  return (
    <>
      <div className="flex-1 overflow-y-auto p-3 space-y-3 scrollbar-transparent">
        <div className="rounded-lg border bg-card p-3 shadow-sm">
          <BatchFields
            codes={data.codes} coloris={data.coloris}
            codeId={draft.codeId} onCodeId={draft.setCodeId}
            commandeClient={draft.commandeClient} onCommandeClient={draft.setCommandeClient}
            bain={draft.bain} onBain={draft.setBain}
          />
        </div>

        {rolls.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <Barcode className="h-8 w-8 mb-2 opacity-50" />
            <p className="text-sm font-medium">Aucune pièce finie reçue pour cette ligne</p>
            <p className="text-xs mt-1">Les étiquettes se préparent une fois le BL de l'ennoblisseur réceptionné.</p>
          </div>
        ) : (
          <MesuresTable rolls={rolls} drafts={draft.drafts} setLaize={draft.setLaize} selection={selection} />
        )}
      </div>

      {/* Footer: save state + documents */}
      <div className="flex-shrink-0 flex items-center gap-3 border-t bg-zinc-200/50 px-3 py-2">
        <div className="min-w-0 flex-1 text-xs">
          {docError ? (
            <span className="flex items-center gap-1.5 text-destructive"><AlertCircle className="h-3.5 w-3.5 flex-shrink-0" /><span className="truncate" title={docError}>{docError}</span></span>
          ) : (
            <SaveStatus count={selection.selectedIds.length} saveState={draft.saveState} />
          )}
        </div>
        <Button variant="outline" size="sm" className="h-8 bg-white flex-shrink-0" title="Imprimer les étiquettes" disabled={busy} onClick={printDoc}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin sm:mr-1.5" /> : <Printer className="h-3.5 w-3.5 sm:mr-1.5" />}
          <span className="hidden sm:inline">Imprimer</span>
        </Button>
        <Button variant="outline" size="sm" className="h-8 bg-white flex-shrink-0" title={`Envoyer les étiquettes à ${data.sousTraitant?.nom || 'MATEL'}`} disabled={busy} onClick={sendDoc}>
          <AtSign className="h-3.5 w-3.5 sm:mr-1.5" />
          <span className="hidden sm:inline">Envoyer à {data.sousTraitant?.nom || 'MATEL'}</span>
        </Button>
      </div>

      <SendEmailDialog
        open={emailOpen}
        onClose={() => setEmailOpen(false)}
        contextLabel={data.sousTraitant?.nom ?? undefined}
        queryKey={['etiquettes-sp-email', ligneId]}
        loadDefaults={() => apiFetch(`/etiquettes-sp/lignes/${ligneId}/etiquettes/email-defaults`)}
        pdfUrl={`${API_URL}${pdfPath}`}
        pdfAttachmentLabel="etiquettes.pdf"
        onSend={(p) => postEmail(`${API_URL}/etiquettes-sp/lignes/${ligneId}/etiquettes/email`, p, {
          includeAttachPdf: true,
          extraBody: { rolls: selection.selectedIds },
        })}
      />
    </>
  )
}
