// Chrome Web Store API v2, shared by publish.mjs and store-auth.mjs.
// Ported from Vector (MFPROD/apps/gmail-extension/store-api.mjs).
//
// Tricobot and Vector are published by the same developer account, so they
// share ONE set of credentials: MFProd's gitignored secrets.env, at the root of
// the MFPROD checkout that sits next to the ETM main checkout.
//   CWS_CLIENT_ID / CWS_CLIENT_SECRET  OAuth client ("Desktop app") of the Google Cloud project
//   CWS_REFRESH_TOKEN                  written by `pnpm store-auth`
//   CWS_PUBLISHER_ID                   developer dashboard → Publisher → Settings
// CWS_SECRETS_FILE (environment) points to another file when MFPROD is not there.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export const ITEM_ID = 'lbnbhccnpolklobhddgpmnipjhgdgkpj'
export const SCOPE = 'https://www.googleapis.com/auth/chromewebstore'
const API = 'https://chromewebstore.googleapis.com'

// The ETM main checkout is the parent of the common .git dir (same answer from
// any worktree); MFPROD is its sibling folder.
export function secretsPath() {
  if (process.env.CWS_SECRETS_FILE) return resolve(process.env.CWS_SECRETS_FILE)
  const gitDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim()
  return resolve(dirname(gitDir), '..', 'MFPROD', 'secrets.env')
}

export function parseEnv(text) {
  const env = {}
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return env
}

// Replace KEY=… in place, or append it.
export function setEnvValue(text, key, value) {
  const line = `${key}=${value}`
  const re = new RegExp(`^\\s*${key}\\s*=.*$`, 'm')
  if (re.test(text)) return text.replace(re, line)
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`
}

export function readSecrets() {
  const path = secretsPath()
  return { path, env: existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {} }
}

export function writeSecret(key, value) {
  const path = secretsPath()
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  writeFileSync(path, setEnvValue(text, key, value))
}

export function requireSecrets(env, keys, path) {
  const missing = keys.filter(k => !env[k])
  if (missing.length) {
    console.error(`Missing in ${path}: ${missing.join(', ')} (see store/STORE.md « Command-line publication, one-time setup »).`)
    process.exit(1)
  }
}

// -1 / 0 / 1 on dotted numeric versions ("1.0.10" > "1.0.9").
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return Math.sign(d)
  }
  return 0
}

export async function accessToken(env) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: env.CWS_CLIENT_ID,
      client_secret: env.CWS_CLIENT_SECRET,
      refresh_token: env.CWS_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  })
  const json = await res.json()
  if (!res.ok) throw new Error(`OAuth token refresh failed (${json.error}: ${json.error_description ?? ''}): rerun \`pnpm store-auth\`.`)
  return json.access_token
}

export function storeClient(token, publisherId) {
  const item = `publishers/${publisherId}/items/${ITEM_ID}`
  async function call(method, url, body, contentType) {
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(contentType ? { 'Content-Type': contentType } : {}) },
      body,
    })
    const text = await res.text()
    const json = text ? JSON.parse(text) : {}
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status}\n${JSON.stringify(json.error ?? json, null, 2)}`)
    return json
  }
  return {
    fetchStatus: () => call('GET', `${API}/v2/${item}:fetchStatus`),
    upload: zip => call('POST', `${API}/upload/v2/${item}:upload`, zip, 'application/zip'),
    publish: () => call('POST', `${API}/v2/${item}:publish`, JSON.stringify({}), 'application/json'),
    cancelSubmission: () => call('POST', `${API}/v2/${item}:cancelSubmission`, JSON.stringify({}), 'application/json'),
  }
}

export function describeRevision(rev) {
  if (!rev) return 'aucune'
  const versions = (rev.distributionChannels ?? []).map(c => c.crxVersion).filter(Boolean)
  return `${versions.join(', ') || '?'} (${rev.state})`
}
