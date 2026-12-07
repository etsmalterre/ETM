// Shared plumbing for the deploy scripts (preflight, deploy-api, deploy-web).
//
// The one rule that matters here: a REMOTE COMMAND IS NEVER BUILT BY STRING
// CONCATENATION WITH SHELL VARIABLES IN IT. It is a plain bash script fed to
// `ssh host 'bash -s'` on stdin. On 2026-09-07 a hand-typed
//   wsl bash -c "ssh … 'D=/x; cp -a $D $D.bak && tar … -C $D/; echo SHA > STAMP'"
// lost `$D` in the double quoting, the `&&` chain stopped before tar, and the
// `;`-separated stamp was written anyway — prod's DEPLOYED_SHA claimed a bundle
// that was never extracted. Nothing in that line could report the lie. With
// stdin there is nothing to escape, and the caller decides what runs after a
// failure (here: nothing — the stamp is written by a SEPARATE call, only after
// the served bundle has been verified).
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const API_HOST = 'debian@10.10.20.3'
export const WEB_HOST = 'debian@10.10.20.4'

// Resolve the MAIN checkouts, never a worktree (this file may live in one).
const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export function mainCheckout(start) {
  try {
    const common = execFileSync('git', ['-C', start, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      { encoding: 'utf8' }).trim()
    return path.dirname(common)
  } catch { return start }
}
export const ETM = mainCheckout(here)
export const TRM = path.resolve(ETM, '..', 'TRM')
// The Console Administration's repo (2026-10-27): builds against the ETM checkout (@etm).
export const ADMIN = path.resolve(ETM, '..', 'admin-malterre')
// Expe's repo (2026-11-23): its own screens on ETM's design system (@etm), same montage.
export const EXPE = path.resolve(ETM, '..', 'expe')

export const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim()
export const git = (repo, args) => { try { return sh('git', ['-C', repo, ...args]) } catch { return '' } }

export const short = (s) => (s && s !== 'none' ? s.slice(0, 7) : String(s))
export const red = (s) => `\u001b[31m${s}\u001b[0m`
export const green = (s) => `\u001b[32m${s}\u001b[0m`
export const yellow = (s) => `\u001b[33m${s}\u001b[0m`
export function die(msg, code = 1) { console.error(red('\u2718 ') + msg); process.exit(code) }
export const ok = (s) => console.log(green('\u2713 ') + s)
export const step = (s) => console.log('\n' + yellow('\u2192 ') + s)

// ── Transport ──────────────────────────────────────────────────────────────
// Three transports, picked by platform + file test, never by a failed probe:
//   Windows laptop (user malte): the key is Windows-side → System32 OpenSSH.
//   Windows factory PC (user vince): the key is WSL-side → `wsl bash -c "ssh …"`.
//   Linux workstation (Omarchy, 2026-09-16): the key is at the same ~/.ssh path →
//   the system ssh/scp directly. Before this branch, the Windows file test matched
//   the Linux key path and every run tried ssh.exe → "Cannot reach the servers".
const KEY = path.join(os.homedir(), '.ssh', 'claude_deploy', 'claude_deploy')
const IS_WIN = process.platform === 'win32'
export const useWin = IS_WIN && fs.existsSync(KEY)
export const useNative = !IS_WIN && fs.existsSync(KEY)
const WIN_SSH = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'
const WIN_SCP = 'C:\\Windows\\System32\\OpenSSH\\scp.exe'
const KEY_OPTS = ['-F', 'none', '-i', KEY, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
  '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new']
const WIN_OPTS = KEY_OPTS
const WSL_OPTS = '-i /home/vincent/.ssh/claude_deploy/claude_deploy -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=no'

// C:\Users\x\… → /mnt/c/Users/x/… (WSL scp can only read /mnt/c paths).
export const winToWsl = (p) => {
  const abs = path.resolve(p).replace(/\\/g, '/')
  const m = abs.match(/^([A-Za-z]):\/(.*)$/)
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2]}` : abs
}

// Run a bash SCRIPT (multi-line text) on the host. Returns { code, out }.
// `set -e` is prepended so the first failing line ends the script — the caller
// never gets a "success" with half the steps skipped.
export function remoteScript(host, script, { quiet = false } = {}) {
  const body = 'set -euo pipefail\n' + script
  const r = useWin
    ? spawnSync(WIN_SSH, [...WIN_OPTS, host, 'bash -s'], { input: body, encoding: 'utf8' })
    : useNative
      ? spawnSync('ssh', [...KEY_OPTS, host, 'bash -s'], { input: body, encoding: 'utf8' })
      : spawnSync('wsl', ['bash', '-c', `ssh ${WSL_OPTS} ${host} 'bash -s'`], { input: body, encoding: 'utf8' })
  const out = ((r.stdout || '') + (r.stderr || '')).trim()
  if (!quiet && out) console.log(out.split('\n').map((l) => '    ' + l).join('\n'))
  return { code: r.status ?? 1, out }
}
// One-liner convenience: returns stdout or null on failure.
export function remote(host, cmd) {
  const r = remoteScript(host, cmd, { quiet: true })
  return r.code === 0 ? r.out : null
}
export function scp(localPath, host, remotePath) {
  if (useWin) {
    sh(WIN_SCP, [...WIN_OPTS.filter((o) => o !== '-F' && o !== 'none'), localPath, `${host}:${remotePath}`])
  } else if (useNative) {
    sh('scp', [...KEY_OPTS.filter((o) => o !== '-F' && o !== 'none'), localPath, `${host}:${remotePath}`])
  } else {
    sh('wsl', ['bash', '-c', `scp ${WSL_OPTS} ${winToWsl(localPath)} ${host}:${remotePath}`])
  }
}
export function assertReachable(host) {
  const h = remote(host, 'hostname')
  if (h === null) die(`cannot reach ${host} — off the factory LAN/VPN, or the claude_deploy key is not enabled (Permission denied = ask the user to enable it).`, 2)
  return h
}

// ── HTTP probes (curl -sk: hosts are https with a private CA) ─────────────
export function httpCode(url) {
  try { return sh('curl', ['-sk', '-m', '20', '-o', os.devNull, '-w', '%{http_code}', url]) } catch { return '000' }
}
export function httpBody(url) {
  try { return sh('curl', ['-sk', '-m', '60', url], { maxBuffer: 64 * 1024 * 1024 }) } catch { return '' }
}

// ── Tree guard: the build reads THIS tree, the stamp names origin/master ───
export function guardTree(repo, label) {
  git(repo, ['fetch', '-q', 'origin'])
  const dirty = git(repo, ['status', '--porcelain'])
  const branch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const behind = Number(git(repo, ['rev-list', '--count', 'HEAD..origin/master']) || 0)
  const ahead = Number(git(repo, ['rev-list', '--count', 'origin/master..HEAD']) || 0)
  if (branch !== 'master') die(`${label} (${repo}) is on "${branch}", not master`)
  if (dirty) die(`${label} tree is DIRTY (${dirty.split('\n').length} file(s)) — the build would bake in uncommitted work`)
  if (ahead) die(`${label} master has ${ahead} local commit(s) not on origin/master — push them first`)
  if (behind) die(`${label} is ${behind} commit(s) BEHIND origin/master. Fix: git -C ${repo} merge --ff-only origin/master`)
  const sha = git(repo, ['rev-parse', 'HEAD'])
  ok(`${label} clean on master at origin/master (${short(sha)})`)
  return sha
}

// Staging dir for tarballs: must be Windows-visible (WSL scp reads /mnt/c only).
export function stagingDir() {
  const d = path.join(os.tmpdir(), 'mps-deploy')
  fs.mkdirSync(d, { recursive: true })
  return d
}

// GNU tar (git-bash's /usr/bin/tar, first on PATH under the Bash tool) reads
// "C:\…" as a REMOTE HOST and dies with "Cannot connect to C: resolve failed".
// Windows ships bsdtar in System32; pin it. Returns { status } like spawnSync.
export function tarCreate(tarball, cwd) {
  // Doubled backslashes: '\W' / '\S' are silently dropped by JS and '\t' is a TAB.
  const exe = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar'
  return spawnSync(exe, ['czf', tarball, '-C', cwd, '.'], { stdio: 'inherit' })
}

// ── What a shipped range still owes by hand ────────────────────────────────
// 2026-12-05: the API deploy shipped feat/charge-ops, whose merge-log entry ends
// with « ⚠️ Then ONCE on the API host: charge-ops-reprise.ts --write ». Nothing
// printed it: preflight only matched scripts NAMED seed|fix|backfill|migrate-*,
// and once the API is stamped the range is empty. These two helpers read the
// range itself, so deploy-api can say it right after the stamp and preflight
// before the deploy.
export const MERGE_LOG = 'claude_doc/worktree-merge-log.md'

// The « **Deploy… » text of every merge-log line ADDED in from..to, grouped under
// its entry's « ## <date> · <branch> » heading. Returns [{ heading, lines }], in
// the file's order (newest first). A Deploy sentence sometimes closes a paragraph
// instead of opening a line: the text is taken from « **Deploy » onwards.
export function mergeLogDeploys(repo, from, to) {
  if (!from || from === 'none' || !to) return []
  // The log passed 1 MB in 2026-12: execFileSync's default maxBuffer threw and
  // git() turned that into '' (an empty list, the very silence this fixes).
  const big = (args) => { try { return sh('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024 }) } catch { return '' } }
  const diff = big(['diff', '-U0', `${from}..${to}`, '--', MERGE_LOG])
  if (!diff) return []
  const added = new Set()
  let n = 0, inHunk = false
  for (const l of diff.split('\n')) {
    const h = l.match(/^@@ -\S+ \+(\d+)(?:,\d+)? @@/)
    if (h) { n = Number(h[1]); inHunk = true; continue }
    if (inHunk && l.startsWith('+')) { added.add(n); n++ }
  }
  const text = big(['show', `${to}:${MERGE_LOG}`])
  const out = []
  let heading = '(no heading)', cur = null
  text.split('\n').forEach((line, i) => {
    if (line.startsWith('## ')) { heading = line.slice(3).trim(); cur = null; return }
    const at = line.indexOf('**Deploy')
    if (at < 0 || !added.has(i + 1)) return
    if (!cur) { cur = { heading, lines: [] }; out.push(cur) }
    cur.lines.push(line.slice(at).trim())
  })
  return out
}

// Every file ADDED (not modified) under apps/api/src/scripts/ in from..to,
// whatever its name: a one-off the range may owe on the host.
export function newApiScripts(repo, from, to) {
  if (!from || from === 'none' || !to) return []
  const o = git(repo, ['diff', '--name-only', '--diff-filter=A', `${from}..${to}`, '--', 'apps/api/src/scripts/'])
  return o ? o.split('\n').filter(Boolean).map((f) => f.replace('apps/api/src/scripts/', '')) : []
}

// Both of the above as printable lines (no colour codes in the text itself; a
// line holding ⚠ is flagged `warn` so each caller colours it its own way).
export function owedByRange(repo, from, to) {
  const lines = []
  for (const e of mergeLogDeploys(repo, from, to)) {
    lines.push({ text: e.heading, head: true })
    for (const l of e.lines) lines.push({ text: l, warn: l.includes('⚠') })
  }
  const scripts = newApiScripts(repo, from, to)
  return { lines, scripts }
}

// Linked worktrees of a repo (never its main checkout) holding work that is not
// on origin/master: commits ahead of it, or uncommitted files. [{ name, path,
// ahead, dirty }]; a worktree at origin/master and clean is left out.
export function openWorktrees(repo) {
  const o = git(repo, ['worktree', 'list', '--porcelain'])
  if (!o) return []
  const paths = o.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))
  const res = []
  for (const p of paths.slice(1)) { // the first entry is the main checkout
    if (!fs.existsSync(p)) continue
    const ahead = Number(git(p, ['rev-list', '--count', 'origin/master..HEAD']) || 0)
    const st = git(p, ['status', '--porcelain'])
    const dirty = st ? st.split('\n').filter(Boolean).length : 0
    if (!ahead && !dirty) continue
    const base = path.basename(p), main = path.basename(repo)
    const name = base.startsWith(main + '-') ? base.slice(main.length + 1) : base
    res.push({ name, path: p, ahead, dirty })
  }
  return res
}

// owedByRange as coloured lines ready to print, each prefixed by `indent`. Empty
// when the range owes nothing. A ⚠ line is bold yellow: a step still to do by hand.
export function formatOwed(repo, from, to, indent = '  ') {
  if (!from || from === 'none') return [`${indent}${yellow('⚠')} previous stamp unknown: cannot list what the range owes; read ${MERGE_LOG} by hand`]
  const { lines, scripts } = owedByRange(repo, from, to)
  const out = []
  if (lines.length) {
    out.push(`${indent}Merge-log « Deploy » lines of ${short(from)}..${short(to)} (read each; a ${yellow('⚠')} is a step still to do by hand):`)
    for (const l of lines) {
      if (l.head) out.push(`${indent}  ## ${l.text}`)
      else out.push(`${indent}    ` + (l.warn ? `\u001b[1;33m⚠ ${l.text}\u001b[0m` : l.text))
    }
  }
  if (scripts.length) {
    out.push(`${indent}${scripts.length} new script(s) under apps/api/src/scripts/ in this range: check whether each still needs running on the host:`)
    for (const s of scripts) out.push(`${indent}    ${s}`)
    out.push(`${indent}  (node --env-file=.env --import tsx src/scripts/<x>.ts, dry run first; restart after one that writes data/*.json)`)
  }
  return out
}
