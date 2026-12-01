// Shared API fetch helper. Centralized so every page sends cookies via
// `credentials: 'include'` (required for cross-origin cookie auth) and so we
// have one place to add global auth-error handling in the future.

export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3002/api'

// Who wants to know that a write succeeded (path without the API prefix). The bell and the menus'
// red bubbles recount the person's tasks after every save — handling a red order turns it neutral,
// and they used to keep it until a reload (LIVA #1412). One place, so no screen has to remember it.
type EcouteurEcriture = (path: string) => void
const ecouteursEcriture = new Set<EcouteurEcriture>()

/** Subscribe to successful writes (POST / PUT / PATCH / DELETE through `apiFetch`). Returns the unsubscribe. */
export function surEcriture(cb: EcouteurEcriture): () => void {
  ecouteursEcriture.add(cb)
  return () => { ecouteursEcriture.delete(cb) }
}

// Default return type is `any` so existing call sites that rely on implicit
// typing (from the previous per-page apiFetch) keep working. Call with an
// explicit type parameter (`apiFetch<Foo>(...)`) when you want proper typing.
export async function apiFetch<T = any>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  })
  if (!res.ok) {
    // Surface a machine-readable error so callers can distinguish
    // "not authenticated" (401) from generic failure. The JSON body
    // (`{ error, message }` on every 4xx of the MPS API) rides along as
    // `err.body` so a dialog can show the server's French reason instead
    // of a mute spinner (LIVA #1184).
    const err: Error & { status?: number; body?: unknown } = new Error(`API ${res.status}`)
    err.status = res.status
    try { err.body = await res.json() } catch { /* not JSON — leave body undefined */ }
    throw err
  }
  const methode = (options?.method ?? 'GET').toUpperCase()
  if (methode !== 'GET' && methode !== 'HEAD') {
    for (const cb of ecouteursEcriture) {
      try { cb(path) } catch { /* a listener never fails the write */ }
    }
  }
  // Some endpoints (logout) return 204 No Content, which has no body.
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}
