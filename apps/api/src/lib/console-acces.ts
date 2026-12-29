// The gate of the Console Administration (admin.intra.etsmalterre.com,
// repo admin-malterre): the routes only the console calls answer members of 'admin'
// only (table `utilisateur_app`, lib/utilisateur-apps.ts). Membership is the
// whole right to enter; inside, each section keeps its own locks: RH its Écrans
// grant (lib/rh-acces.ts), Utilisateurs the admin (est_admin), every write
// its company's action key (edit_agents_ia…).
//
// A route an ERP screen still calls stays outside: the Superviseur points are
// handled from the dashboard Notifications widget (`/:slug/points/*`).

import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { isEffectiveAdmin } from './auth.js'
import { estMembreConsole } from './utilisateur-apps.js'
import { droitsConsole, menuConsoleOuvert, type EntiteConsole, type MenuGlobalConsole, type SectionConsole } from './console-droits.js'

/** 401 without a session, 404 for a non-member (the console does not exist
 *  for them, like RH). `sauf`: paths of the router left open. `section`: the
 *  entity and the sections the router serves (Vincent 2026-12-09,
 *  lib/console-droits.ts): one of them opened, or 404. Automates and Tâches
 *  planifiées share a router, so either opens it. */
export function exigerConsole(sauf?: RegExp, section?: readonly [EntiteConsole, ...SectionConsole[]]): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (sauf?.test(req.path)) { next(); return }
    if (req.userId === undefined) {
      res.status(401).json({ error: 'non_connecte' })
      return
    }
    try {
      const admin = isEffectiveAdmin(req)
      if (await estMembreConsole(req.userId, admin)) {
        if (!section) { next(); return }
        const [entite, ...sections] = section
        const ouvre = await droitsConsole(req.userId, admin)
        if (sections.some((s) => ouvre(entite, s))) { next(); return }
      }
      res.status(404).json({ error: 'not found' })
    } catch (err) {
      next(err)
    }
  }
}

/** The same gate for a menu of no entity (Usine, Vincent 2026-12-29): a member
 *  of the console holding the menu's grant, or 404. */
export function exigerMenuConsole(menu: MenuGlobalConsole): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.userId === undefined) {
      res.status(401).json({ error: 'non_connecte' })
      return
    }
    try {
      const admin = isEffectiveAdmin(req)
      if (await estMembreConsole(req.userId, admin) && await menuConsoleOuvert(req.userId, admin, menu)) { next(); return }
      res.status(404).json({ error: 'not found' })
    } catch (err) {
      next(err)
    }
  }
}

/** The Superviseur points, handled from the ERP dashboard. */
export const POINTS_TABLEAU_DE_BORD = /^\/[^/]+\/points\//
