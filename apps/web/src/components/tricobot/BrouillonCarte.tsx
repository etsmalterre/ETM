// A draft the Tricobot chatbot wrote in a mailbox, under its answer: what it
// says and where to open it. Nothing is sent from here.

import { ExternalLink, FileText, Mail } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export interface Brouillon {
  id: string
  boite: string
  conversation: string
  a: string[]
  cc: string[]
  objet: string
  corps: string
  lien: string
}

export function BrouillonCarte({ b }: { b: Brouillon }) {
  const lignes: [string, string][] = [
    ['De', b.boite],
    ['À', b.a.join(', ') || 'à compléter dans Gmail'],
    ...(b.cc.length ? [['Cc', b.cc.join(', ')] as [string, string]] : []),
    ['Objet', b.objet],
  ]
  return (
    <div className="rounded-lg border border-border/60 bg-card text-sm shadow-sm">
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <Mail className="h-4 w-4 flex-shrink-0 text-accent" />
        <span className="min-w-0 flex-1 truncate font-medium">Brouillon, pas encore envoyé</span>
        <a href={b.lien} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'h-8')}>
          <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
          Ouvrir dans Gmail
        </a>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-3 pt-2 text-xs">
        {lignes.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="whitespace-pre-wrap px-3 py-2">{b.corps.replace(/\*\*([^*]+)\*\*/g, '$1')}</p>
    </div>
  )
}

export function PuceFichier({ nom, children }: { nom: string; children?: React.ReactNode }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/60 bg-white px-2 py-1 text-xs text-foreground">
      <FileText className="h-3.5 w-3.5 flex-shrink-0 text-accent" />
      <span className="truncate">{nom}</span>
      {children}
    </span>
  )
}
