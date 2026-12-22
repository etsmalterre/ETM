// When a kept conversation was last used, as the history shows it.

const jour = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const ecart = (iso: string, maintenant: Date) => Math.round((jour(maintenant) - jour(new Date(iso))) / 86_400_000)

/** The hour today and yesterday, the day before that. */
export function quand(iso: string, maintenant: Date): string {
  const d = new Date(iso)
  return ecart(iso, maintenant) <= 1
    ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

export function groupesParJour<T extends { modifieLe: string }>(fils: readonly T[], maintenant: Date): { titre: string; fils: T[] }[] {
  const out: { titre: string; fils: T[] }[] = []
  for (const f of fils) {
    const n = ecart(f.modifieLe, maintenant)
    const titre = n <= 0 ? 'Aujourd’hui' : n === 1 ? 'Hier' : n < 7 ? 'Ces 7 derniers jours' : n < 30 ? 'Ces 30 derniers jours' : 'Plus ancien'
    if (out[out.length - 1]?.titre !== titre) out.push({ titre, fils: [] })
    out[out.length - 1].fils.push(f)
  }
  return out
}
