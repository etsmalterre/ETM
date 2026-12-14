// Send the current version to the Chrome Web Store and submit it for review:
//   pnpm publish-store              package (if needed) → upload → publish
//   pnpm publish-store --status     only show what the store has
//   pnpm publish-store --replace    cancel a submission still in review first
//
// Google still reviews every version; once approved, force-installed copies
// update by themselves. Credentials: see store-api.mjs and store/STORE.md.
// Ported from Vector (MFPROD/apps/gmail-extension/publish.mjs).

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import {
  accessToken,
  compareVersions,
  describeRevision,
  readSecrets,
  requireSecrets,
  storeClient,
} from './store-api.mjs'

const args = new Set(process.argv.slice(2))
const { env, path } = readSecrets()
requireSecrets(env, ['CWS_CLIENT_ID', 'CWS_CLIENT_SECRET', 'CWS_REFRESH_TOKEN', 'CWS_PUBLISHER_ID'], path)

const store = storeClient(await accessToken(env), env.CWS_PUBLISHER_ID)
const sleep = ms => new Promise(r => setTimeout(r, ms))

const status = await store.fetchStatus()
console.log(`Store, version publiée : ${describeRevision(status.publishedItemRevisionStatus)}`)
console.log(`Store, version soumise : ${describeRevision(status.submittedItemRevisionStatus)}`)
if (status.takenDown || status.warned) console.log(`⚠ takenDown=${status.takenDown} warned=${status.warned}`)
if (args.has('--status')) process.exit(0)

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const storeVersions = [status.publishedItemRevisionStatus, status.submittedItemRevisionStatus]
  .flatMap(rev => rev?.distributionChannels ?? [])
  .map(c => c.crxVersion)
  .filter(Boolean)
const newest = storeVersions.sort(compareVersions).at(-1)
if (newest && compareVersions(version, newest) <= 0) {
  console.error(`\nVersion locale ${version} ≤ ${newest} déjà sur le store : augmente "version" dans package.json.`)
  process.exit(1)
}

if (status.submittedItemRevisionStatus?.state === 'PENDING_REVIEW') {
  if (!args.has('--replace')) {
    console.error('\nUne version est encore en review. Attends la décision, ou relance avec --replace pour l’annuler et la remplacer.')
    process.exit(1)
  }
  console.log('Annulation de la soumission en review…')
  await store.cancelSubmission()
}

const zip = `release/tricobot-gmail-${version}.zip`
if (!existsSync(zip)) execFileSync(process.execPath, ['package.mjs'], { stdio: 'inherit' })

console.log(`\nEnvoi de ${zip}…`)
let upload = await store.upload(readFileSync(zip))
for (let i = 0; /IN_PROGRESS/.test(upload.uploadState) && i < 30; i++) {
  await sleep(2000)
  const s = await store.fetchStatus()
  upload = { ...upload, uploadState: s.lastAsyncUploadState }
}
if (upload.uploadState !== 'SUCCEEDED') {
  console.error(`Envoi non abouti : ${upload.uploadState}`)
  process.exit(1)
}
console.log(`Paquet ${upload.crxVersion ?? version} envoyé.`)

const published = await store.publish()
for (const w of published.warningInfo?.warnings ?? []) console.log(`⚠ ${w.reason}: ${w.description}`)
console.log(`Soumis : ${published.state}. Les postes se mettront à jour seuls après l’approbation de Google.`)
