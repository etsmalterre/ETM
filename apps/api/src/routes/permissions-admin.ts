// Console Administration permissions routes (Vincent 2026-12-09): which
// entity and which of its sections a member of the console may open
// (lib/console-droits.ts), managed from the console's Utilisateurs › Écrans,
// sub-tab « Console Administration ». Same shape as routes/permissions-expe.ts,
// over the console's store. A write inside a section keeps its company's action
// key; the console's own permissions are the tabs of RH › Employés (2026-12-10),
// shown in Utilisateurs › Permissions, sub-tab « Console Administration ».
//
// Endpoints (mounted at /api/permissions-admin):
//   GET  /me         — current user's granted console keys + admin flags
//   GET  /keys       — the console permissions (the tabs of RH › Employés)
//   GET  /screens    — the console's entities and their sections
//   GET  /users      — admin only, all users + their console grants
//   PUT  /users/:id  — admin only, replace a user's console grants

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import { z } from 'zod'
import { query, fixEncoding } from '../lib/hfsql-auto.js'
import { requireAdmin, isEffectiveAdmin } from '../lib/auth.js'
import {
  CONSOLE_SCREEN_MENUS,
  CONSOLE_PERMISSION_KEYS,
  getAllConsolePermissions,
  getConsolePermissions,
  isConsoleKey,
  setConsolePermissions,
  tousLesMenus,
} from '../lib/console-droits.js'

export const permissionsAdminRouter: RouterType = Router()

interface Utilisateur {
  IDutilisateur: number
  pc: string | null
  prenom: string | null
  nom: string | null
}

const TEXT_FIELDS = ['pc', 'prenom', 'nom']

const putBody = z.object({
  granted: z.array(z.string()),
})

// ── GET /api/permissions-admin/me ───────────────────────
permissionsAdminRouter.get('/me', async (req: Request, res: Response) => {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return
  }
  const isAdmin = req.adminId !== undefined
  const effective = isEffectiveAdmin(req)
  const granted: string[] = effective
    ? tousLesMenus()
    : await getConsolePermissions(req.userId)
  res.json({ isAdmin, isEffectiveAdmin: effective, granted })
})

// ── GET /api/permissions-admin/screens ──────────────────
permissionsAdminRouter.get('/screens', (_req: Request, res: Response) => {
  res.json(CONSOLE_SCREEN_MENUS)
})

// ── GET /api/permissions-admin/keys ─────────────────────
// The console's own permissions (lib/console-droits.ts): the tabs of RH ›
// Employés, per company.
permissionsAdminRouter.get('/keys', (_req: Request, res: Response) => {
  res.json(CONSOLE_PERMISSION_KEYS)
})

// ── GET /api/permissions-admin/users ────────────────────
permissionsAdminRouter.get('/users', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return
  try {
    const rows = await query<Utilisateur>(
      'SELECT IDutilisateur, pc, prenom, nom FROM utilisateur ORDER BY IDutilisateur'
    )
    const fixed = await fixEncoding(rows, 'utilisateur', 'IDutilisateur', TEXT_FIELDS)

    const seen = new Map<string, {
      IDutilisateur: number
      prenom: string | null
      nom: string | null
      roleHint: string | null
    }>()
    for (const u of fixed as any[]) {
      const prenom = (u.prenom ?? '').toString()
      const nom = (u.nom ?? '').toString()
      const key = `${prenom.trim().toLowerCase()}|${nom.trim().toLowerCase()}`
      if (seen.has(key)) continue
      seen.set(key, {
        IDutilisateur: Number(u.IDutilisateur),
        prenom: prenom || null,
        nom: nom || null,
        roleHint: typeof u.pc === 'string' ? u.pc.toLowerCase() : null,
      })
    }

    const allPerms = await getAllConsolePermissions()
    const payload = Array.from(seen.values())
      .map((u) => ({
        ...u,
        granted: allPerms[u.IDutilisateur] ?? [],
      }))
      .sort((a, b) => {
        const an = (a.nom ?? '').localeCompare(b.nom ?? '', 'fr')
        if (an !== 0) return an
        return (a.prenom ?? '').localeCompare(b.prenom ?? '', 'fr')
      })

    res.json(payload)
  } catch (err) {
    console.error('Error fetching utilisateur console permissions list:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── PUT /api/permissions-admin/users/:id ────────────────
permissionsAdminRouter.put('/users/:id', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return
  const id = parseInt(req.params.id, 10)
  if (isNaN(id) || id <= 0) {
    res.status(400).json({ error: 'invalid id' })
    return
  }
  const parsed = putBody.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid body', details: parsed.error.issues })
    return
  }
  try {
    await setConsolePermissions(id, parsed.data.granted.filter(isConsoleKey))
    res.json({ IDutilisateur: id, granted: await getConsolePermissions(id) })
  } catch (err) {
    console.error('Error updating user console permissions:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})
