// RH › Entretiens: the points of a part (the general one, or a participant's
// personal one). Read as they print, numbered; in edit mode a title and a text
// each, reordered with the arrows. Plain text on purpose: no rich-text editor.

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MAX_POINTS, MAX_TEXTE_POINT, MAX_TITRE_POINT, type PointEntretien } from '@/lib/rh-entretiens'

// § 11: the standard input, h-8.
const inputClass = 'w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring'

/** The points as on the printed document. */
export function PointsLecture({ points, vide }: { points: PointEntretien[]; vide: string }) {
  if (points.length === 0) return <p className="text-sm text-muted-foreground italic">{vide}</p>
  return (
    <ol className="space-y-3">
      {points.map((p, i) => (
        <li key={i} className="flex gap-2">
          <span className="w-5 flex-shrink-0 text-sm font-semibold text-accent tabular-nums">{i + 1}.</span>
          <div className="min-w-0 flex-1">
            {p.titre && <p className="text-sm font-medium">{p.titre}</p>}
            {p.texte && <p className="text-sm text-muted-foreground whitespace-pre-wrap">{p.texte}</p>}
          </div>
        </li>
      ))}
    </ol>
  )
}

/** Rows a text needs so that it is read whole without a scrollbar. */
function lignes(texte: string): number {
  const n = texte.split('\n').reduce((s, l) => s + Math.max(1, Math.ceil(l.length / 90)), 0)
  return Math.min(16, Math.max(3, n + 1))
}

export function PointsEdition({ points, onChange }: {
  points: PointEntretien[]
  onChange: (points: PointEntretien[]) => void
}) {
  const modifier = (i: number, champ: keyof PointEntretien, v: string) =>
    onChange(points.map((p, k) => (k === i ? { ...p, [champ]: v } : p)))
  const deplacer = (i: number, vers: number) => {
    const suite = [...points]
    const [p] = suite.splice(i, 1)
    suite.splice(vers, 0, p)
    onChange(suite)
  }
  const ajouter = () => onChange([...points, { titre: '', texte: '' }])
  return (
    <div className="space-y-2">
      {points.map((p, i) => (
        // Title then text are next to each other in the tab order: Tab goes
        // from one to the other, the arrows and the bin come after.
        <div key={i} className="group flex gap-2 rounded-lg border-l-4 border-l-accent/70 border border-border/60 bg-accent/[0.03] p-3">
          <span className="w-5 flex-shrink-0 pt-2 text-sm font-semibold text-accent tabular-nums">{i + 1}.</span>
          <div className="min-w-0 flex-1 space-y-2">
            <input
              className={inputClass}
              value={p.titre}
              maxLength={MAX_TITRE_POINT}
              onChange={(e) => modifier(i, 'titre', e.target.value)}
              placeholder="Titre du point"
              // A point just added: the title is typed first.
              autoFocus={p.titre === '' && p.texte === '' && i === points.length - 1}
            />
            <textarea
              className="block w-full px-2.5 py-2 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring resize-y"
              rows={lignes(p.texte)}
              value={p.texte}
              maxLength={MAX_TEXTE_POINT}
              onChange={(e) => modifier(i, 'texte', e.target.value)}
              placeholder="Texte"
            />
          </div>
          <div className="flex flex-col gap-0.5 flex-shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <Button variant="ghost" size="icon" className="h-6 w-6" title="Monter" disabled={i === 0} onClick={() => deplacer(i, i - 1)}>
              <ArrowUp className="h-3 w-3" />
            </Button>
            <Button variant="ghost" size="icon" className="h-6 w-6" title="Descendre" disabled={i === points.length - 1} onClick={() => deplacer(i, i + 1)}>
              <ArrowDown className="h-3 w-3" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-destructive hover:text-destructive"
              title="Supprimer le point"
              onClick={() => onChange(points.filter((_, k) => k !== i))}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        </div>
      ))}
      {/* The row-add of mps_designer § 7.1, classes fixed: centred under the
          empty message, or a dashed ghost button under the last point. */}
      {points.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
          <p className="text-sm">Aucun point</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={ajouter}>
            <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter un point
          </Button>
        </div>
      ) : points.length < MAX_POINTS && (
        <Button
          variant="ghost"
          size="sm"
          onClick={ajouter}
          className="w-full text-muted-foreground hover:text-accent hover:bg-accent/5 border border-dashed border-border/60 hover:border-accent/40"
        >
          <Plus className="h-3.5 w-3.5 mr-1.5" />Ajouter un point
        </Button>
      )}
    </div>
  )
}
