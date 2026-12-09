// Which clients are billed net of the rolls' bonification (LIVA #1449,
// lib/bonification.ts): `client.facture_net_bonification`, set on the ETM
// fiche (Clients › Gestion). An ETM switch: a TRM document never asks.

import { mpsPg } from './mps-pg.js'

/** The ids among `clientIds` billed net of bonification. */
export async function clientsNetBonification(clientIds: number[]): Promise<Set<number>> {
  const ids = [...new Set(clientIds.filter((x) => Number.isInteger(x) && x > 0))]
  if (ids.length === 0) return new Set()
  const rows = await mpsPg()<{ idclient: number }[]>`
    SELECT idclient FROM client WHERE idclient IN ${mpsPg()(ids)} AND facture_net_bonification = 1`
  return new Set(rows.map((r) => Number(r.idclient)))
}

/** Whether one client is billed net of bonification. */
export async function clientNetBonification(clientId: number): Promise<boolean> {
  return (await clientsNetBonification([clientId])).has(clientId)
}
