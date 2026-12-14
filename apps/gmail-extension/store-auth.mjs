// One-time: authorize `pnpm publish-store` on the developer account.
//   pnpm store-auth
// Opens Google's consent page, catches the redirect on a loopback port and
// writes CWS_REFRESH_TOKEN into the shared secrets.env (the one Vector uses,
// see store-api.mjs). Needs CWS_CLIENT_ID / CWS_CLIENT_SECRET of a "Desktop app"
// OAuth client (store/STORE.md). Not needed when Vector already publishes from
// this machine: the token is the account's, not the extension's.
// Ported from Vector (MFPROD/apps/gmail-extension/store-auth.mjs).

import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { readSecrets, requireSecrets, SCOPE, writeSecret } from './store-api.mjs'

const { env, path } = readSecrets()
requireSecrets(env, ['CWS_CLIENT_ID', 'CWS_CLIENT_SECRET'], path)

const server = createServer()
await new Promise(r => server.listen(0, '127.0.0.1', r))
const redirectUri = `http://127.0.0.1:${server.address().port}`

const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: env.CWS_CLIENT_ID,
  redirect_uri: redirectUri,
  response_type: 'code',
  scope: SCOPE,
  access_type: 'offline',
  prompt: 'consent',
  login_hint: 'vincent@etsmalterre.com',
})}`

const code = await new Promise((resolveCode, reject) => {
  server.on('request', (req, res) => {
    const params = new URL(req.url, redirectUri).searchParams
    if (!params.has('code') && !params.has('error')) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(params.has('code') ? 'Autorisation reçue : vous pouvez fermer cet onglet.' : `Refusé : ${params.get('error')}`)
    server.close()
    params.has('code') ? resolveCode(params.get('code')) : reject(new Error(params.get('error')))
  })
  console.log(`Ouvre (si le navigateur ne s'ouvre pas) :\n${authUrl}\n`)
  if (process.platform === 'win32') execFile('cmd', ['/c', 'start', '', authUrl.replace(/&/g, '^&')])
  else execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [authUrl])
})

const res = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  body: new URLSearchParams({
    code,
    client_id: env.CWS_CLIENT_ID,
    client_secret: env.CWS_CLIENT_SECRET,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  }),
})
const json = await res.json()
if (!res.ok || !json.refresh_token) {
  console.error(`Échange du code refusé : ${JSON.stringify(json)}`)
  process.exit(1)
}
writeSecret('CWS_REFRESH_TOKEN', json.refresh_token)
console.log(`CWS_REFRESH_TOKEN enregistré dans ${path}. Vérifie avec : pnpm publish-store --status`)
