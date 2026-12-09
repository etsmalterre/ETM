// Paramètres › Utilisateurs — admin-only page managing the app's users: the
// ONE screen of both apps, shared with TRM through `@etm` (TRM's router mounts
// it with its own props). Built on the canonical 3-panel MasterDetailLayout:
// searchable user list on the left in three sections (Personnes / Postes /
// Appareils d'atelier — `type_compte`), a header + a Classeur-style
// master-tabbed centre (Profil = email / photo / signature cards, Écrans,
// Permissions, Notifications, Appareils), the account (password, sessions,
// apps) on the right. A station account shows only what applies to it:
// Écrans, Permissions, Appareils — no profile, no password, no e-mails. An
// « appareils » account (phones, pointeuses running their own app) shows the
// Appareils tab alone: it belongs to no app and holds no right.
//
// Each company has its own users (API lib/utilisateur-apps.ts): the list shows
// the members of the app this bundle is (`useAppCode()`, set by AuthGate) —
// plus, in TRM only, every « appareils » account: it is a member of neither
// app, but its devices (atelier phones, pointeuses, TRS) are all TRM's, so
// ETM's list never shows it (2026-10-01 — it was noise there, and a phone
// could be revoked from the wrong app);
// the Compte panel adds or removes an account from either app, « + Nouveau »
// creates one in this app or brings in an account of the other.
//
// Per-app differences are PROPS, defaulting to ETM (TRM CLAUDE.md § Shared
// screens): the permission catalog + store (`permissionsPath`), the
// Notifications tab, extra tabs. Appareils (PCs, phones, pointeuses enrolled
// under an account) is built in since 2026-09-30 — an extra tab with a
// built-in key is ignored, so TRM's old one cannot show twice. `@/` imports
// resolve to the host app's src — navigation (Écrans tab), PermissionsContext — while the
// account components are imported relatively, from ETM.
//
// Permissions are toggled inline (no edit mode). Each toggle immediately PUTs
// the new grant set to <permissionsPath>/users/:id and refreshes the list.

import { useState, useMemo, useEffect, useRef, useCallback, type ComponentType, type ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Search, Loader2, AlertCircle, Shield, Check, Mail, Save, Bell,
  Image as ImageIcon, PenLine, Trash2, User as UserIcon, ChevronDown,
  Monitor, MonitorSmartphone, Smartphone, Copy, Plus, type LucideIcon,
} from 'lucide-react'
import { apiFetch, API_URL } from '@/lib/api'
import { useAppCode, useUser, type AppCode } from '@/contexts/UserContext'
import { usePermissions } from '@/contexts/PermissionsContext'
import { MasterDetailLayout } from '@/components/layout/MasterDetailLayout'
import { useAutoSelectFirst } from '@/hooks/useAutoSelectFirst'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Avatar } from '@/components/ui/avatar'
import { SignaturePreview } from '@/components/ui/signature-preview'
import { SearchableCombobox } from '@/components/ui/popover-select'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { menuAccessKey, screenAccessMenus, screenHideKey, type MainMenuItem } from '@/config/navigation'
import { cn } from '@/lib/utils'
// Relative on purpose: TRM mounts this file, and its `@/` has no comptes/.
import { CompteSidebar, COMPTES_KEY, type Compte, type TypeCompte } from '../components/comptes/CompteSidebar'
import { NouveauCompteDialog } from '../components/comptes/NouveauCompteDialog'
import { AppareilsTab } from '../components/comptes/AppareilsTab'

// ── Types ──────────────────────────────────────────────

interface PermissionUser {
  IDutilisateur: number
  prenom: string | null
  nom: string | null
  roleHint: string | null
  granted: string[]
}

interface UserEmailRow {
  IDutilisateur: number
  prenom: string | null
  nom: string | null
  email: string | null
}

interface SignatureFields {
  displayName: string
  fonction: string
  telFixe: string
  email: string
}

const EMPTY_SIGNATURE: SignatureFields = {
  displayName: '',
  fonction: '',
  telFixe: '',
  email: '',
}

interface UserProfileRow {
  IDutilisateur: number
  prenom: string | null
  nom: string | null
  /** Structured signature fields (null when none saved yet) */
  signature: SignatureFields | null
  /** True when the user still has an old pasted-HTML signature */
  hasLegacySignature: boolean
  /** Rendered signature HTML (template, data-URI logo) or legacy HTML */
  signatureHtml: string | null
  hasPhoto: boolean
  photoVersion: number | null
}

export interface PermissionKeyDef {
  key: string
  label: string
  description: string
  category: string
  /** Sub-permission: rendered indented under its parent toggle, visible only
   *  while the parent is granted. */
  parent?: string
  /** false → not granted when its parent is toggled on (a sensitive child). */
  cascade?: boolean
}

/** Notification catalog entries share PermissionKeyDef's shape (minus `parent`)
 *  so the Notifications tab reuses CategorySection as-is. */
interface NotificationSubscriptionRow {
  IDutilisateur: number
  subscribed: string[]
}

/** What the Notifications tab receives — ETM's own by default, TRM injects
 *  its reports tab (preview, test send, subscriptions requiring a right). */
export interface NotificationsTabProps {
  user: { IDutilisateur: number; prenom: string | null; nom: string | null }
  currentEmail: string
  /** The selected user is an administrator (every right, no toggle). */
  isVin: boolean
  /** The selected user's stored keys in this app (permissions + écrans). */
  grantedSet: Set<string>
  permissionKeys: PermissionKeyDef[]
}

/** A master tab one app adds after the built-in ones. */
export interface ExtraTab {
  key: string
  label: string
  icon: LucideIcon
  render: (user: { IDutilisateur: number; name: string }) => ReactNode
}

export interface SettingsUtilisateursProps {
  /** Permission catalog + store of this app: `/permissions` (ETM), `/permissions-trm`. */
  permissionsPath?: string
  /** null: no Notifications tab (TRM since 2026-10-02 — its report e-mails are
   *  chosen in each automate's « Destinataires » tab). */
  NotificationsTab?: ComponentType<NotificationsTabProps> | null
  extraTabs?: ExtraTab[]
  /** The Écrans tree of this app. Default: the importing app's own navigation
   *  (`screenAccessMenus`). The Console Administration passes each company's
   *  tree read from the API manifest (GET /permissions[-trm]/screens), since
   *  it cannot import TRM's navigation. */
  ecrans?: EcransArbre
  /** Console Administration (Vincent 2026-12-09): ONE screen for every app,
   *  outside the entity selector. The list is every account of an app (or of
   *  a device); Écrans and Permissions show the rights of one of the person's
   *  apps, picked in a sub-tab row above them. `permissionsPath` stays the
   *  base: the identities and ETM's Notifications. */
  droitsParApp?: readonly DroitsApp[]
}

/** One app whose rights the console's single screen edits. */
export interface DroitsApp {
  /** An app, or the Console Administration itself (its own rights, API
   *  lib/console-droits.ts: which entity and sections a member opens). */
  code: AppCode | 'admin'
  nom: string
  permissionsPath: string
  ecrans: EcransArbre
  /** No action key of its own (the console): absent from Permissions. */
  ecransSeulement?: true
}

/** The Écrans tab's tree and the menus « Tout » never grants (given person by
 *  person: `seed: false` in the API manifest). */
export interface EcransArbre {
  menus: MainMenuItem[]
  personneParPersonne: ReadonlySet<string>
}

function userPhotoUrl(userId: number, photoVersion: number | null): string {
  return `${API_URL}/user-profiles/users/${userId}/photo?v=${photoVersion ?? 0}`
}

// Maps the lowercase pc value to a human-readable role label (same as picker).
const ROLE_LABELS: Array<{ test: (pc: string) => boolean; label: string }> = [
  { test: (pc) => pc.includes('visitage'), label: 'Inspection qualité' },
  { test: (pc) => pc.includes('regleur'), label: 'Réglage machines' },
  { test: (pc) => pc === 'accueil-pc', label: 'Accueil' },
]

function roleLabel(roleHint: string | null): string | null {
  if (!roleHint) return null
  for (const r of ROLE_LABELS) if (r.test(roleHint)) return r.label
  return null
}

function initials(u: PermissionUser): string {
  const p = (u.prenom?.trim() ?? '')[0] ?? ''
  const n = (u.nom?.trim() ?? '')[0] ?? ''
  return (`${p}${n}`.toUpperCase()) || '?'
}

function displayName(u: PermissionUser): string {
  const p = u.prenom?.trim() ?? ''
  const n = u.nom?.trim() ?? ''
  return [p, n].filter(Boolean).join(' ') || '—'
}

function isVincent(u: PermissionUser): boolean {
  return (
    (u.prenom?.trim().toLowerCase() === 'vincent') &&
    (u.nom?.trim().toLowerCase() === 'malterre')
  )
}

/** Whether this app's screen lists an appareils account: under the company
 *  its devices work for, in both while it has none (API `appsAppareils`). */
function listeAppareils(c: Compte, app: string): boolean {
  // Expe runs no device: its list shows its members only.
  if (app === 'expe') return false
  const apps = c.appsAppareils ?? []
  return apps.length === 0 || (apps as string[]).includes(app)
}

// ── Page ───────────────────────────────────────────────

export function SettingsUtilisateurs({
  permissionsPath = '/permissions',
  NotificationsTab = EtmNotificationsTab,
  extraTabs = [],
  ecrans = ECRANS_PAR_DEFAUT,
  droitsParApp,
}: SettingsUtilisateursProps = {}) {
  const { user } = useUser()
  const appHote = useAppCode()
  // The console's single screen: the app whose rights are shown, among the
  // selected person's (kept from a person to the next when they have it).
  const [appChoisie, setAppChoisie] = useState<AppCode | 'admin' | null>(null)
  // Only EFFECTIVE admins (admin acting as themselves) can access this page.
  // When an admin impersonates another user, this drops to false and the
  // route guard below redirects to /. The admin must switch back to
  // themselves first via the header avatar to regain access.
  const { isEffectiveAdmin: viewerIsAdmin, isLoading: permsLoading } = usePermissions()
  const queryClient = useQueryClient()
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [filtreEtat, setFiltreEtat] = useState<FiltreEtat>('actifs')
  const [copyOpen, setCopyOpen] = useState(false)
  const [nouveauOpen, setNouveauOpen] = useState(false)

  // ── Data ───────────────────────────────────────
  const { data: allUsers, isLoading: usersLoading, isError, error } = useQuery<PermissionUser[]>({
    queryKey: ['perm-users', permissionsPath],
    queryFn: () => apiFetch<PermissionUser[]>(`${permissionsPath}/users`),
    enabled: viewerIsAdmin,
  })

  // Accounts (identifiant, password, active, apps…) — the right panel, the
  // list badges, and which accounts are this app's members.
  const { data: comptes, isLoading: comptesLoading } = useQuery<Compte[]>({
    queryKey: COMPTES_KEY,
    queryFn: () => apiFetch<Compte[]>('/comptes'),
    enabled: viewerIsAdmin,
  })
  const compteById = useMemo(() => new Map((comptes ?? []).map((c) => [c.IDutilisateur, c])), [comptes])
  const isLoading = usersLoading || comptesLoading

  // This app's members only — the other company's users live in its own
  // screen. Appareils accounts belong to no app: each is listed under the
  // company of its devices (phones / pointeuses → TRM, lab tablet → ETM), and
  // in both while it has none — so it stays visible where it was created.
  // The console's single screen lists every account that belongs to an app,
  // and every appareils account.
  const users = useMemo(
    () => (allUsers ?? []).filter((u) => {
      const c = compteById.get(u.IDutilisateur)
      if (!c) return false
      if (droitsParApp) return c.typeCompte === 'appareils' || droitsParApp.some((d) => c.apps.includes(d.code))
      return c.apps.includes(appHote) || (c.typeCompte === 'appareils' && listeAppareils(c, appHote))
    }),
    [allUsers, compteById, appHote, droitsParApp],
  )

  // Whose rights are shown: the host app's, or on the console's screen the
  // app picked among the selected person's.
  const compteChoisi = selectedId !== null ? compteById.get(selectedId) ?? null : null
  const appsDuCompte = useMemo(
    () => (droitsParApp ?? []).filter((d) => compteChoisi?.apps.includes(d.code)),
    [droitsParApp, compteChoisi],
  )
  const droits = appsDuCompte.find((d) => d.code === appChoisie) ?? appsDuCompte[0] ?? null
  // The app a new account joins, whose members « Copier les droits de… »
  // offers: the console's rights are copied among its members too.
  const app: AppCode = droits && droits.code !== 'admin' ? droits.code : appHote
  const appDroits: AppCode | 'admin' = droits?.code ?? appHote
  const droitsPath = droits?.permissionsPath ?? permissionsPath
  const droitsEcrans = droits?.ecrans ?? ecrans
  const { data: droitsUsers } = useQuery<PermissionUser[]>({
    queryKey: ['perm-users', droitsPath],
    queryFn: () => apiFetch<PermissionUser[]>(`${droitsPath}/users`),
    enabled: viewerIsAdmin,
  })

  const { data: keys } = useQuery<PermissionKeyDef[]>({
    queryKey: ['perm-keys', droitsPath],
    queryFn: () => apiFetch<PermissionKeyDef[]>(`${droitsPath}/keys`),
    staleTime: Infinity,
  })

  // Fetched in parallel with the permissions list; used to pre-fill the
  // email editor card in the detail view.
  const { data: emails } = useQuery<UserEmailRow[]>({
    queryKey: ['user-emails'],
    queryFn: () => apiFetch<UserEmailRow[]>('/user-emails/users'),
    enabled: viewerIsAdmin,
  })

  const emailByUserId = useMemo(() => {
    const map = new Map<number, string>()
    if (emails) for (const e of emails) map.set(e.IDutilisateur, e.email ?? '')
    return map
  }, [emails])

  // Per-user photo + HTML signature (admin-managed, JSON side-store).
  const { data: profiles } = useQuery<UserProfileRow[]>({
    queryKey: ['user-profiles'],
    queryFn: () => apiFetch<UserProfileRow[]>('/user-profiles/users'),
    enabled: viewerIsAdmin,
  })

  const profileByUserId = useMemo(() => {
    const map = new Map<number, UserProfileRow>()
    if (profiles) for (const p of profiles) map.set(p.IDutilisateur, p)
    return map
  }, [profiles])

  const setEmailMut = useMutation({
    mutationFn: ({ id, email }: { id: number; email: string }) =>
      apiFetch<{ IDutilisateur: number; email: string | null }>(
        `/user-emails/users/${id}`,
        { method: 'PUT', body: JSON.stringify({ email }) },
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-emails'] })
    },
  })

  // In the order the list renders it: people, then postes, then appareils.
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const actif = (u: PermissionUser) => compteById.get(u.IDutilisateur)?.actif ?? true
    const hits = users.filter((u) =>
      (filtreEtat === 'tous' || actif(u) === (filtreEtat === 'actifs'))
      && (!q || displayName(u).toLowerCase().includes(q)))
    const type = (u: PermissionUser) => compteById.get(u.IDutilisateur)?.typeCompte ?? 'personne'
    return SECTIONS.flatMap((section) => hits.filter((u) => type(u) === section.type))
  }, [users, searchQuery, filtreEtat, compteById])

  // Keep the selection valid against the search-filtered list: narrowing the
  // search re-targets the top row instead of leaving the previous user on screen.
  useAutoSelectFirst({
    rows: filtered,
    selectedId,
    getId: (u) => u.IDutilisateur,
    select: setSelectedId,
  })

  // ── Mutation: toggle a permission key ─────────
  const updateMut = useMutation({
    mutationFn: ({ id, granted }: { id: number; granted: string[] }) =>
      apiFetch<{ IDutilisateur: number; granted: string[] }>(
        `${droitsPath}/users/${id}`,
        { method: 'PUT', body: JSON.stringify({ granted }) },
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['perm-users', droitsPath] })
    },
  })

  // The selected person, with their grants in the app whose rights are shown.
  const droitsById = useMemo(() => new Map((droitsUsers ?? []).map((u) => [u.IDutilisateur, u.granted])), [droitsUsers])
  const selected = useMemo(() => {
    if (selectedId === null) return null
    const u = users.find((x) => x.IDutilisateur === selectedId)
    return u ? { ...u, granted: droitsById.get(u.IDutilisateur) ?? [] } : null
  }, [users, selectedId, droitsById])

  // Screen access needs to add/remove several keys at once (granting a menu
  // also clears its screens' hide keys), so it edits the whole set rather than
  // going through the single-key `onToggle` above.
  const applyGranted = useCallback(
    (mutateSet: (s: Set<string>) => void) => {
      if (!selected) return
      const next = new Set(selected.granted)
      mutateSet(next)
      updateMut.mutate({ id: selected.IDutilisateur, granted: Array.from(next) })
    },
    [selected, updateMut],
  )

  // ── Admin guard (belt-and-suspenders) ──────────
  // Sidebar already hides the link, but a direct URL hit needs page-level
  // protection too. Wait until BOTH the user context and the permission fetch
  // have settled before deciding: /permissions/me resolves after /auth/me, and
  // deciding on the intermediate state redirected the admin to / on every cold
  // load of this URL (a bookmark, a page refresh) — the link only worked when
  // reached by clicking through the sidebar, with permissions already in hand.
  if (!user || permsLoading) return null
  if (!viewerIsAdmin) return <Navigate to="/" replace />

  // ── Render ─────────────────────────────────────
  return (
    <>
    <MasterDetailLayout
      hasSelection={selectedId !== null}
      onBack={() => setSelectedId(null)}
      sidebarTitle="Compte"
      sidebar={selected ? <CompteSidebar userId={selected.IDutilisateur} /> : null}
      list={
        <UserList
          rows={filtered}
          isLoading={isLoading}
          isError={isError}
          error={error as Error | null}
          selectedId={selectedId}
          onSelect={setSelectedId}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          filtre={filtreEtat}
          onFiltreChange={setFiltreEtat}
          compteById={compteById}
          onNouveau={() => setNouveauOpen(true)}
        />
      }
      detailHeader={<DetailHeader user={selected} compte={selected ? compteById.get(selected.IDutilisateur) ?? null : null} />}
      detail={
        <DetailBody
          user={selected}
          compte={selected ? compteById.get(selected.IDutilisateur) ?? null : null}
          profile={selected ? profileByUserId.get(selected.IDutilisateur) ?? null : null}
          currentEmail={selected ? emailByUserId.get(selected.IDutilisateur) ?? '' : ''}
          onSaveEmail={(email) => {
            if (!selected) return
            setEmailMut.mutate({ id: selected.IDutilisateur, email })
          }}
          isSavingEmail={setEmailMut.isPending}
          emailSaveError={
            setEmailMut.error instanceof Error
              ? ((setEmailMut.error as Error & { body?: { message?: string } }).body?.message ?? setEmailMut.error.message)
              : null
          }
          keys={keys ?? []}
          NotificationsTab={NotificationsTab}
          extraTabs={extraTabs}
          ecrans={droitsEcrans}
          appsDroits={droitsParApp && droits ? {
            items: appsDuCompte.map((d) => ({ cle: d.code, nom: d.nom, ecransSeulement: d.ecransSeulement })),
            actif: droits.code,
            onChange: (c) => setAppChoisie(c as AppCode | 'admin'),
          } : undefined}
          isUpdating={updateMut.isPending}
          onToggle={(key, nextValue) => {
            if (!selected) return
            const current = new Set(selected.granted)
            // Toggling a parent cascades to its sub-permissions: ON grants
            // every child (the admin can then narrow) except a `cascade: false`
            // one, ticked on its own; OFF removes them all.
            const childDefs = (keys ?? []).filter((k) => k.parent === key)
            const children = childDefs.map((k) => k.key)
            if (nextValue) {
              current.add(key)
              for (const c of childDefs) if (c.cascade !== false) current.add(c.key)
            } else {
              current.delete(key)
              for (const c of children) current.delete(c)
            }
            updateMut.mutate({ id: selected.IDutilisateur, granted: Array.from(current) })
          }}
          onGrantedChange={applyGranted}
          onCopyRights={() => setCopyOpen(true)}
        />
      }
    />

    {/* Copy every right from another user — the pragmatic stand-in for roles
        on a small team: no shared object to drift, just a starting point the
        admin then adjusts. */}
    <NouveauCompteDialog
      open={nouveauOpen}
      app={app}
      comptes={comptes ?? []}
      onClose={() => setNouveauOpen(false)}
      onCreated={(c) => {
        setNouveauOpen(false)
        queryClient.invalidateQueries({ queryKey: ['perm-users', droitsPath] })
        queryClient.invalidateQueries({ queryKey: COMPTES_KEY })
        setSelectedId(c.IDutilisateur)
      }}
    />

    <CopyRightsDialog
      open={copyOpen}
      onClose={() => setCopyOpen(false)}
      target={selected}
      users={users
        .filter((u) => { const c = compteById.get(u.IDutilisateur); return !!c && c.typeCompte !== 'appareils' && c.apps.includes(appDroits) })
        .map((u) => ({ ...u, granted: droitsById.get(u.IDutilisateur) ?? [] }))}
      isSaving={updateMut.isPending}
      onConfirm={(source) => {
        if (!selected) return
        updateMut.mutate(
          { id: selected.IDutilisateur, granted: [...source.granted] },
          { onSuccess: () => setCopyOpen(false) },
        )
      }}
    />
    </>
  )
}

// ── Left Panel: List ───────────────────────────────────

// The three kinds of account, listed apart: who works, the PCs they work
// from, and the devices that run their own app (no ERP access).
const SECTIONS: Array<{ type: TypeCompte; label: string; icon: LucideIcon }> = [
  { type: 'personne', label: 'Personnes', icon: UserIcon },
  { type: 'poste', label: 'Postes', icon: MonitorSmartphone },
  { type: 'appareils', label: 'Appareils d’atelier', icon: Smartphone },
]

/** The round avatar of a non-person account: its kind's icon. */
function IconeCompte({ type, taille }: { type: 'poste' | 'appareils'; taille: 'sm' | 'lg' }) {
  const Icone = type === 'appareils' ? Smartphone : MonitorSmartphone
  return (
    <div className={cn(
      'rounded-full flex items-center justify-center flex-shrink-0',
      taille === 'sm' ? 'h-8 w-8' : 'h-12 w-12 shadow-sm',
      type === 'appareils' ? 'bg-zinc-200 text-zinc-600' : 'bg-primary/10 text-primary',
    )}>
      <Icone className={taille === 'sm' ? 'h-4 w-4' : 'h-6 w-6'} />
    </div>
  )
}

// A departed person's account is deactivated, never deleted (their history
// keeps its author): the list opens on the active accounts (Vincent 2026-12-09).
type FiltreEtat = 'actifs' | 'desactives' | 'tous'
const FILTRES_ETAT: { key: FiltreEtat; label: string }[] = [
  { key: 'actifs', label: 'Actifs' },
  { key: 'desactives', label: 'Désactivés' },
  { key: 'tous', label: 'Tous' },
]

function UserList({
  rows, isLoading, isError, error,
  selectedId, onSelect,
  searchQuery, onSearchChange,
  filtre, onFiltreChange,
  compteById, onNouveau,
}: {
  rows: PermissionUser[]
  isLoading: boolean
  isError: boolean
  error: Error | null
  selectedId: number | null
  onSelect: (id: number) => void
  searchQuery: string
  onSearchChange: (q: string) => void
  filtre: FiltreEtat
  onFiltreChange: (f: FiltreEtat) => void
  compteById: Map<number, Compte>
  onNouveau: () => void
}) {
  return (
    <div className="flex flex-col h-full rounded-lg border shadow-sm bg-zinc-100/80">
      {/* Search header */}
      <div className="p-3 border-b rounded-t-lg bg-zinc-200/50 space-y-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Rechercher un utilisateur..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            autoComplete="off"
            className="w-full h-9 pl-9 pr-3 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        {/* mps_designer § 5, the left-list filter group (same row as RH › Employés). */}
        <div className="flex flex-wrap gap-1">
          {FILTRES_ETAT.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onFiltreChange(opt.key)}
              className={cn(
                'px-2 py-1 text-xs rounded-md transition-colors flex-grow basis-[calc(33.333%-0.25rem)]',
                filtre === opt.key ? 'bg-accent text-accent-foreground shadow-sm font-medium' : 'text-muted-foreground hover:bg-accent/10',
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* List body */}
      <div className="flex-1 overflow-auto p-3 space-y-2 scrollbar-transparent">
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-accent" />
          </div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center py-8 text-destructive">
            <AlertCircle className="h-6 w-6 mb-2" />
            <p className="text-sm">{error?.message || 'Erreur'}</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
            <p className="text-sm">{filtre === 'desactives' ? 'Aucun compte désactivé' : 'Aucun utilisateur'}</p>
          </div>
        ) : SECTIONS.map((section) => {
          const inSection = rows.filter((u) => (compteById.get(u.IDutilisateur)?.typeCompte ?? 'personne') === section.type)
          if (inSection.length === 0) return null
          const SectionIcon = section.icon
          return (
            <div key={section.type} className="space-y-2">
              <p className="px-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
                <SectionIcon className="h-3 w-3" />{section.label}
                <span className="ml-auto tabular-nums">{inSection.length}</span>
              </p>
              {inSection.map((u) => {
          const isSelected = selectedId === u.IDutilisateur
          const role = roleLabel(u.roleHint)
          const compte = compteById.get(u.IDutilisateur)
          const isAdmin = compte ? compte.estAdmin : isVincent(u)
          const inactif = compte ? !compte.actif : false
          return (
            <div
              key={u.IDutilisateur}
              onClick={() => onSelect(u.IDutilisateur)}
              className={cn(
                'p-3 border rounded-lg cursor-pointer transition-all bg-white flex items-center gap-3',
                inactif && 'opacity-60',
                isSelected
                  ? 'border-accent ring-1 ring-accent'
                  : 'border-border hover:border-accent/50'
              )}
            >
              {compte && compte.typeCompte !== 'personne' ? (
                <IconeCompte type={compte.typeCompte} taille="sm" />
              ) : (
                <div className="h-8 w-8 rounded-full bg-gold flex items-center justify-center text-gold-foreground text-xs font-bold flex-shrink-0">
                  {initials(u)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="text-sm font-medium truncate">{displayName(u)}</p>
                  {isAdmin && (
                    <Shield className="h-3 w-3 text-accent flex-shrink-0" />
                  )}
                </div>
                {(inactif || role || (compte && compte.typeCompte !== 'personne')) && (
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wide truncate">
                    {inactif ? 'Désactivé' : compte?.typeCompte === 'appareils' ? 'Aucun accès à l’ERP' : role ?? 'Poste d’atelier'}
                    {!inactif && compte && compte.typeCompte !== 'personne' && ` · ${compte.appareils} appareil${compte.appareils > 1 ? 's' : ''}`}
                  </p>
                )}
              </div>
              {u.granted.length > 0 && (
                <span className="text-[10px] text-muted-foreground tabular-nums flex-shrink-0">
                  {u.granted.length}
                </span>
              )}
            </div>
          )
              })}
            </div>
          )
        })}
      </div>

      {/* Footer: count + Nouveau (§5 — no edit mode on this screen, so always shown) */}
      <div className="p-3 border-t text-xs text-muted-foreground flex items-center justify-between rounded-b-lg bg-zinc-200/50">
        <span>{rows.length} utilisateur{rows.length !== 1 ? 's' : ''}</span>
        <Button size="sm" variant="ghost" className="text-accent hover:text-accent hover:bg-accent/10" onClick={onNouveau}>
          <Plus className="h-3.5 w-3.5 mr-1" />Nouveau
        </Button>
      </div>
    </div>
  )
}

// ── Center: Detail Header ──────────────────────────────

function DetailHeader({ user, compte }: { user: PermissionUser | null; compte: Compte | null }) {
  if (!user) return null
  const isVin = isVincent(user)
  const estPoste = compte?.typeCompte === 'poste'
  return (
    <div className="flex-shrink-0 pt-0.5">
      <div className="flex items-center gap-3">
        {compte && compte.typeCompte !== 'personne' ? (
          <IconeCompte type={compte.typeCompte} taille="lg" />
        ) : (
          <div className="h-12 w-12 rounded-full bg-gold flex items-center justify-center text-gold-foreground font-heading font-bold shadow-sm">
            {initials(user)}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-heading font-bold tracking-tight truncate">
              {displayName(user)}
            </h1>
            {isVin && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-accent/15 text-accent text-[10px] font-bold uppercase tracking-wide">
                <Shield className="h-3 w-3" />
                Administrateur
              </span>
            )}
          </div>
          {compte?.typeCompte === 'appareils' ? (
            <p className="text-xs text-muted-foreground mt-1">Appareils d’atelier — aucun accès à l’ERP</p>
          ) : estPoste ? (
            <p className="text-xs text-muted-foreground mt-1">
              Poste{roleLabel(user.roleHint) ? ` — ${roleLabel(user.roleHint)}` : ''}
            </p>
          ) : user.roleHint && (
            <p className="text-xs text-muted-foreground mt-1">{user.roleHint}</p>
          )}
        </div>
      </div>
      <div className="h-1 w-24 mt-3 rounded-full bg-gradient-to-r from-accent via-accent to-accent/30" />
    </div>
  )
}

// ── Center: Detail Body (Profil / Permissions master tabs) ──────────

// Écrans sits before Permissions: which screens exist for this user is the
// question you answer first — an action permission on a screen they can't open
// is dead weight.
// Appareils closes the row: what is enrolled under the account (PCs, phones,
// pointeuses). A station account has no profile and receives no e-mail, so it
// shows Écrans, Permissions, Appareils only; an appareils account holds no
// right at all, so it shows Appareils alone; a person shows Appareils when
// something can be enrolled under them (a TRM member) or already is.
const MAIN_TABS: Array<{ key: string; label: string; icon: LucideIcon }> = [
  { key: 'profil', label: 'Profil', icon: UserIcon },
  { key: 'ecrans', label: 'Écrans', icon: Monitor },
  { key: 'permissions', label: 'Permissions', icon: Shield },
  { key: 'notifications', label: 'Notifications', icon: Bell },
  { key: 'appareils', label: 'Appareils', icon: Smartphone },
]

function tabsDuCompte(compte: Compte | null, avecNotifications = true): string[] {
  if (compte?.typeCompte === 'appareils') return ['appareils']
  if (compte?.typeCompte === 'poste') return ['ecrans', 'permissions', 'appareils']
  const avecAppareils = !!compte && (compte.apps.includes('trm') || compte.appareils > 0)
  return ['profil', 'ecrans', 'permissions', ...(avecNotifications ? ['notifications'] : []), ...(avecAppareils ? ['appareils'] : [])]
}

function DetailBody({
  user, compte, profile, currentEmail, onSaveEmail, isSavingEmail, emailSaveError,
  keys, isUpdating, onToggle,
  NotificationsTab, extraTabs, ecrans, appsDroits,
  onGrantedChange, onCopyRights,
}: {
  user: PermissionUser | null
  compte: Compte | null
  profile: UserProfileRow | null
  currentEmail: string
  onSaveEmail: (email: string) => void
  isSavingEmail: boolean
  emailSaveError: string | null
  keys: PermissionKeyDef[]
  isUpdating: boolean
  onToggle: (key: string, nextValue: boolean) => void
  NotificationsTab: ComponentType<NotificationsTabProps> | null
  extraTabs: ExtraTab[]
  ecrans: EcransArbre
  /** The console's single screen: the person's apps, whose rights Écrans and
   *  Permissions show one at a time. */
  appsDroits?: { items: ReadonlyArray<{ cle: string; nom: string; ecransSeulement?: true }>; actif: string; onChange: (cle: string) => void }
  onGrantedChange: (mutateSet: (s: Set<string>) => void) => void
  onCopyRights: () => void
}) {
  const visibles = tabsDuCompte(compte, !!NotificationsTab)
  const tabs = [
    ...MAIN_TABS.filter((t) => visibles.includes(t.key)),
    // An appareils account holds nothing an app's extra tab could edit.
    ...(compte?.typeCompte === 'appareils' ? [] : extraTabs.filter((t) => !MAIN_TABS.some((m) => m.key === t.key))),
  ]
  const [tabChoisi, setActiveTab] = useState(visibles[0])
  // A tab the selected account does not have falls back to its first one.
  const activeTab = tabs.some((t) => t.key === tabChoisi) ? tabChoisi : visibles[0]

  // Permissions lists the apps with action keys only (not the console): one
  // without them, picked in Écrans, gives way to the first that has some.
  const appsPermissions = appsDroits?.items.filter((i) => !i.ecransSeulement) ?? []
  const appSansPermissions = activeTab === 'permissions' && !!appsDroits && !appsPermissions.some((i) => i.cle === appsDroits.actif)
  useEffect(() => {
    if (appSansPermissions && appsPermissions[0]) appsDroits!.onChange(appsPermissions[0].cle)
  }, [appSansPermissions]) // eslint-disable-line react-hooks/exhaustive-deps

  // Land back on the main-info tab whenever the selection changes.
  useEffect(() => { setActiveTab(tabsDuCompte(compte, !!NotificationsTab)[0]) }, [user?.IDutilisateur]) // eslint-disable-line react-hooks/exhaustive-deps

  // Group keys by category. Hooks must run before the early return below,
  // so this useMemo lives here even though `user` may be null.
  const grouped = useMemo(() => {
    const g = new Map<string, PermissionKeyDef[]>()
    for (const k of keys) {
      const cat = k.category || 'Général'
      if (!g.has(cat)) g.set(cat, [])
      g.get(cat)!.push(k)
    }
    return Array.from(g.entries())
  }, [keys])

  if (!user) return (
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center space-y-3">
        <div className="icon-box-gold h-16 w-16 mx-auto"><Shield className="h-8 w-8" /></div>
        <p className="text-muted-foreground text-sm">Sélectionnez un utilisateur dans la liste</p>
      </div>
    </div>
  )

  const isVin = isVincent(user)
  const grantedSet = new Set(user.granted)

  // The "Tableau de bord" section leads the permission list, then all other
  // permission categories.
  const dashboardGroup = grouped.find(([cat]) => cat === 'Tableau de bord')
  const otherGroups = grouped.filter(([cat]) => cat !== 'Tableau de bord')

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Master tabs — header-submenu style pills on the natural background */}
      <div className="flex-shrink-0 flex items-center gap-1 border-b border-border/60 pb-2">
        {tabs.map((t) => {
          const Icon = t.icon
          const active = activeTab === t.key
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setActiveTab(t.key)}
              className={cn(
                'flex items-center gap-1.5 px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap',
                active
                  ? 'bg-accent text-accent-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-accent/10 hover:text-accent',
              )}
            >
              <Icon className="h-3.5 w-3.5" />{t.label}
            </button>
          )
        })}
        {/* Copies profil-independent rights (écrans + permissions) from
            another user — applies whatever tab is open, hence its place in
            the tab strip rather than inside one tab. Icon only: with
            Appareils the five tabs fill the centre panel at 1400–1800 px. */}
        {!isVin && (
          <Button
            variant="outline"
            size="icon"
            className="ml-auto h-8 w-8 flex-shrink-0"
            title="Copier les droits de… — tous les droits d’un autre utilisateur"
            onClick={onCopyRights}
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>

      {/* px-1/pb-1 keep focus rings and hover borders clear of the overflow clip */}
      <div className="flex-1 min-h-0 overflow-auto space-y-4 pt-3 px-1 pb-1 scrollbar-transparent">
        {activeTab === 'profil' && (
          <>
            <EmailEditor
              userId={user.IDutilisateur}
              currentEmail={currentEmail}
              onSave={onSaveEmail}
              isSaving={isSavingEmail}
              saveError={emailSaveError}
            />

            <PhotoEditor user={user} profile={profile} />

            <SignatureEditor
              user={user}
              profile={profile}
              currentEmail={currentEmail}
            />
          </>
        )}

        {appsDroits && activeTab === 'ecrans' && <SousOngletsApps {...appsDroits} />}
        {appsDroits && activeTab === 'permissions' && appsPermissions.length > 0 && (
          <SousOngletsApps {...appsDroits} items={appsPermissions} />
        )}

        {activeTab === 'ecrans' && (
          <EcransTab
            ecrans={ecrans}
            isVin={isVin}
            isUpdating={isUpdating}
            grantedSet={grantedSet}
            onGrantedChange={onGrantedChange}
          />
        )}

        {activeTab === 'permissions' && (
          <>
            {isVin && (
              <div className="flex items-start gap-3 p-3 rounded-lg border border-accent/40 bg-accent/[0.06]">
                <Shield className="h-4 w-4 text-accent flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-primary">Cet utilisateur est administrateur</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Les administrateurs disposent automatiquement de toutes les permissions, indépendamment des
                    cases ci-dessous. Aucun toggle ne peut leur retirer un droit.
                  </p>
                </div>
              </div>
            )}

            {dashboardGroup && (
              <CategorySection
                category={dashboardGroup[0]}
                items={dashboardGroup[1]}
                isVin={isVin}
                isUpdating={isUpdating}
                grantedSet={grantedSet}
                onToggle={onToggle}
              />
            )}

            {otherGroups.map(([category, items]) => (
              <CategorySection
                key={category}
                category={category}
                items={items}
                isVin={isVin}
                isUpdating={isUpdating}
                grantedSet={grantedSet}
                onToggle={onToggle}
              />
            ))}
          </>
        )}

        {activeTab === 'notifications' && NotificationsTab && (
          <NotificationsTab
            user={user}
            currentEmail={currentEmail}
            isVin={isVin}
            grantedSet={grantedSet}
            permissionKeys={keys}
          />
        )}

        {activeTab === 'appareils' && compte && <AppareilsTab compte={compte} />}

        {extraTabs.filter((t) => !MAIN_TABS.some((m) => m.key === t.key)).map((t) => activeTab === t.key && (
          <div key={t.key}>{t.render({ IDutilisateur: user.IDutilisateur, name: displayName(user) })}</div>
        ))}
      </div>
    </div>
  )
}

/** Which app's rights Écrans and Permissions show (the console's single
 *  screen): the sub-tabs of a card, as Agents IA's prompt card shows one per
 *  dyer. Shown even for one app, so the rights always say whose they are. */
function SousOngletsApps({ items, actif, onChange }: {
  items: ReadonlyArray<{ cle: string; nom: string }>; actif: string; onChange: (cle: string) => void
}) {
  return (
    <div role="tablist" className="inline-flex items-center gap-0.5 rounded-lg bg-zinc-200/70 p-0.5">
      {items.map((it) => (
        <button key={it.cle} type="button" role="tab" aria-selected={it.cle === actif} onClick={() => onChange(it.cle)}
          className={cn('rounded-md px-3 py-1 text-xs font-medium transition-colors',
            it.cle === actif ? 'bg-white text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
          {it.nom}
        </button>
      ))}
    </div>
  )
}

// ── Notifications tab (ETM) ─────────────────────────────
// ETM's email subscriptions — same shape as permissions, separate store (see
// api/src/lib/notification-keys.ts for why they aren't permissions). Opt-in
// for everyone: no admin bypass, hence isVin={false} on the sections.

function EtmNotificationsTab({ user, currentEmail }: NotificationsTabProps) {
  const queryClient = useQueryClient()
  const { data: notifKeys } = useQuery<PermissionKeyDef[]>({
    queryKey: ['notif-keys'],
    queryFn: () => apiFetch<PermissionKeyDef[]>('/notifications/keys'),
    staleTime: Infinity,
  })
  const { data: notifRows } = useQuery<NotificationSubscriptionRow[]>({
    queryKey: ['notif-users'],
    queryFn: () => apiFetch<NotificationSubscriptionRow[]>('/notifications/users'),
  })
  const subscribed = useMemo(
    () => notifRows?.find((r) => r.IDutilisateur === user.IDutilisateur)?.subscribed ?? [],
    [notifRows, user.IDutilisateur],
  )
  const updateMut = useMutation({
    mutationFn: (next: string[]) =>
      apiFetch<{ IDutilisateur: number; subscribed: string[] }>(
        `/notifications/users/${user.IDutilisateur}`,
        { method: 'PUT', body: JSON.stringify({ subscribed: next }) },
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notif-users'] })
    },
  })

  const notifGrouped = useMemo(() => {
    const g = new Map<string, PermissionKeyDef[]>()
    for (const k of notifKeys ?? []) {
      const cat = k.category || 'Général'
      if (!g.has(cat)) g.set(cat, [])
      g.get(cat)!.push(k)
    }
    return Array.from(g.entries())
  }, [notifKeys])

  return (
    <>
      <div className="flex items-start gap-3 p-3 rounded-lg border border-border/60 bg-white shadow-sm">
        <Bell className="h-4 w-4 text-accent flex-shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-semibold">Notifications par email</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Cet utilisateur reçoit un email à chaque évènement activé ci-dessous, à l’adresse
            définie dans l’onglet « Profil ». Les administrateurs ne sont pas abonnés
            automatiquement.
          </p>
        </div>
      </div>

      {subscribed.length > 0 && !currentEmail.trim() && (
        <div className="flex items-start gap-3 p-3 rounded-lg border border-amber-500/30 bg-amber-500/10">
          <AlertCircle className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-amber-800">Aucune adresse email définie</p>
            <p className="text-xs text-amber-800/80 mt-0.5">
              Les notifications activées ci-dessous ne seront envoyées à personne tant qu’une
              adresse n’est pas renseignée dans l’onglet « Profil ».
            </p>
          </div>
        </div>
      )}

      {notifGrouped.map(([category, items]) => (
        <CategorySection
          key={category}
          category={category}
          items={items}
          isVin={false}
          isUpdating={updateMut.isPending}
          grantedSet={new Set(subscribed)}
          onToggle={(key, nextValue) => {
            const next = new Set(subscribed)
            if (nextValue) next.add(key)
            else next.delete(key)
            updateMut.mutate(Array.from(next))
          }}
        />
      ))}
    </>
  )
}

// ── Écrans tab: the navigation tree as a checkbox tree ─────────────────
//
// By default built from the app's own navigation (`screenAccessMenus`), so it
// can never drift from the real nav (and the menu icons come for free); the
// Console Administration passes each company's tree from the API manifest
// (`ecrans` prop). Admin-only entries are left out: ticking them could open
// nothing. « Tout » never grants the menus given person by person (`seed:
// false` in apps/api/src/lib/screen-keys.ts: RH).
// Storage runs in two directions — a menu
// is a grant, a screen is a hide — but the UI shows plain "visible" checkboxes
// in both cases, so the admin never has to think about it. See the header
// comment of apps/api/src/lib/screen-keys.ts for why.

const ECRANS_PAR_DEFAUT: EcransArbre = {
  menus: screenAccessMenus(),
  // TRM's Paramètres still sits in its navigation until it moves to the console.
  personneParPersonne: new Set(['/rh', '/settings']),
}

function EcransTab({
  ecrans, isVin, isUpdating, grantedSet, onGrantedChange,
}: {
  ecrans: EcransArbre
  isVin: boolean
  isUpdating: boolean
  grantedSet: Set<string>
  onGrantedChange: (mutateSet: (s: Set<string>) => void) => void
}) {
  const ECRANS_MENUS = useMemo(
    () => ecrans.menus.map((m) => ({ ...m, submenus: m.submenus.filter((s) => !s.adminOnly) })),
    [ecrans.menus],
  )
  const menuOn = (href: string) => isVin || grantedSet.has(menuAccessKey(href))
  const screenOn = (href: string) => isVin || !grantedSet.has(screenHideKey(href))

  const grantedMenus = ECRANS_MENUS.filter((m) => menuOn(m.href)).length

  // Granting a menu means "the whole menu": any leftover per-screen hides are
  // cleared, so re-granting never resurrects an invisible exclusion the admin
  // set months ago. Revoking clears them too — inert keys just clutter the file.
  const toggleMenu = (href: string, next: boolean) => {
    const item = ECRANS_MENUS.find((m) => m.href === href)
    onGrantedChange((s) => {
      if (next) s.add(menuAccessKey(href))
      else s.delete(menuAccessKey(href))
      for (const sub of item?.submenus ?? []) s.delete(screenHideKey(sub.href))
    })
  }

  const toggleScreen = (href: string, next: boolean) => {
    onGrantedChange((s) => {
      if (next) s.delete(screenHideKey(href))
      else s.add(screenHideKey(href))
    })
  }

  const setAllMenus = (next: boolean) => {
    onGrantedChange((s) => {
      for (const m of next ? ECRANS_MENUS.filter((x) => !ecrans.personneParPersonne.has(x.href)) : ECRANS_MENUS) {
        if (next) s.add(menuAccessKey(m.href))
        else s.delete(menuAccessKey(m.href))
        for (const sub of m.submenus) s.delete(screenHideKey(sub.href))
      }
    })
  }

  return (
    <>
      {isVin && (
        <div className="flex items-start gap-3 p-3 rounded-lg border border-accent/40 bg-accent/[0.06]">
          <Shield className="h-4 w-4 text-accent flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-primary">Cet utilisateur est administrateur</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Les administrateurs voient tous les menus et tous les écrans, indépendamment des
              cases ci-dessous.
            </p>
          </div>
        </div>
      )}

      {/* Bulk row — no card frame: it acts on the cards below rather than
          being one of them. */}
      <div className="flex items-center gap-2 px-1">
        <p className="text-xs text-muted-foreground">
          {grantedMenus} menu{grantedMenus !== 1 ? 's' : ''} sur {ECRANS_MENUS.length}
        </p>
        {!isVin && (
          <div className="flex items-center gap-1 ml-auto">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs text-accent hover:text-accent hover:bg-accent/10"
              disabled={isUpdating}
              onClick={() => setAllMenus(true)}
            >
              Tout
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs text-muted-foreground"
              disabled={isUpdating}
              onClick={() => setAllMenus(false)}
            >
              Aucun
            </Button>
          </div>
        )}
      </div>

      {/* One card per menu, read like the permission category cards of the
          neighbouring tab — except the disclosure IS the menu toggle: a menu
          that isn't granted has no screens to show. */}
      {ECRANS_MENUS.map((item) => {
        const Icon = item.icon
        const on = menuOn(item.href)
        const visibleScreens = on ? item.submenus.filter((s) => screenOn(s.href)).length : 0
        return (
          <div key={item.id} className="rounded-lg border border-border/60 bg-white shadow-sm">
            <label
              className={cn(
                'w-full flex items-center gap-3 px-4 py-2.5 bg-zinc-100/80 transition-colors',
                on ? 'border-b border-border/60 rounded-t-lg' : 'rounded-lg',
                isVin || isUpdating ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-zinc-200/60',
              )}
            >
              <ToggleSwitch
                checked={on}
                disabled={isVin || isUpdating}
                onChange={(next) => toggleMenu(item.href, next)}
              />
              <Icon className="h-4 w-4 text-primary flex-shrink-0" />
              <p className="text-xs font-bold text-primary uppercase tracking-wide">{item.title}</p>
              <Badge variant="secondary" className="text-xs ml-auto tabular-nums">
                {visibleScreens}/{item.submenus.length}
              </Badge>
            </label>
            {on && item.submenus.length > 0 && (
              <div className="divide-y divide-border/60">
                {item.submenus.map((sub) => (
                  <label
                    key={sub.href}
                    // pl-11 sets the screen toggles in from the menu toggle
                    // above, so the tree reads as one level of nesting.
                    className={cn(
                      'flex items-center gap-3 pl-11 pr-4 py-2.5 transition-colors',
                      isVin || isUpdating ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-zinc-50',
                    )}
                  >
                    <ToggleSwitch
                      checked={screenOn(sub.href)}
                      disabled={isVin || isUpdating}
                      onChange={(next) => toggleScreen(sub.href, next)}
                    />
                    <p className="flex-1 min-w-0 text-sm font-medium text-foreground truncate">
                      {sub.title}
                    </p>
                    {/* An entry with its own permission key stays gated by it
                        even when the screen is visible here. */}
                    {sub.permission && (
                      <Badge variant="outline" className="text-[10px] py-0 flex-shrink-0">
                        droit dédié
                      </Badge>
                    )}
                  </label>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

// ── "Copier les droits de…" dialog ────────────────────────────────────
// Overwrites the target's whole key set with the source's. Deliberately not a
// role: nothing links the two users afterwards, so a later change to one never
// silently changes the other.

function CopyRightsDialog({
  open, onClose, target, users, isSaving, onConfirm,
}: {
  open: boolean
  onClose: () => void
  target: PermissionUser | null
  users: PermissionUser[]
  isSaving: boolean
  onConfirm: (source: PermissionUser) => void
}) {
  const [sourceId, setSourceId] = useState(0)

  // Reset the picker each time the dialog opens or the target changes, so a
  // previous choice can't be applied to the wrong person.
  useEffect(() => { setSourceId(0) }, [open, target?.IDutilisateur])

  const candidates = useMemo(
    () => users.filter((u) => u.IDutilisateur !== target?.IDutilisateur && !isVincent(u)),
    [users, target?.IDutilisateur],
  )
  const source = candidates.find((u) => u.IDutilisateur === sourceId) ?? null

  if (!target) return null

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="max-w-md" onClose={onClose}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Copy className="h-5 w-5 text-accent" />
            Copier les droits
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Copier depuis</label>
            <SearchableCombobox
              options={candidates}
              value={sourceId}
              onChange={setSourceId}
              getId={(u) => u.IDutilisateur}
              getPrimary={(u) => displayName(u)}
              getSecondary={(u) => roleLabel(u.roleHint) ?? undefined}
              placeholder="Rechercher un utilisateur"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Les écrans, les permissions et les droits du tableau de bord de{' '}
            {source ? <strong>{displayName(source)}</strong> : 'l’utilisateur choisi'} seront
            recopiés sur <strong>{displayName(target)}</strong>. Les deux comptes restent
            indépendants ensuite : modifier l’un ne modifiera pas l’autre.
          </p>
          <div className="flex items-start gap-2 p-2.5 rounded-md border border-amber-500/30 bg-amber-500/10">
            <AlertCircle className="h-3.5 w-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-amber-800">
              Les droits actuels de {displayName(target)} seront remplacés
              {target.granted.length > 0 ? ` (${target.granted.length} actuellement)` : ''}.
              Le profil (email, photo, signature) et les abonnements aux notifications ne sont
              pas concernés.
            </p>
          </div>
        </div>
        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose} disabled={isSaving}>Annuler</Button>
          <Button
            onClick={() => { if (source) onConfirm(source) }}
            disabled={!source || isSaving}
          >
            {isSaving ? (
              <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Copie…</>
            ) : (
              <><Copy className="h-3.5 w-3.5 mr-1.5" />Copier les droits</>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ── A single permission category card (header + toggle rows) ───────────

function CategorySection({
  category, items, isVin, isUpdating, grantedSet, onToggle,
}: {
  category: string
  items: PermissionKeyDef[]
  isVin: boolean
  isUpdating: boolean
  grantedSet: Set<string>
  onToggle: (key: string, nextValue: boolean) => void
}) {
  // Collapsed by default so the tab reads as a compact section index — the
  // admin expands only the section they came to check (§23 collapsible cards).
  const [open, setOpen] = useState(false)

  // Sub-permissions render indented under their parent row, and only while
  // the parent is granted (toggling the parent on auto-grants them all).
  const topLevel = items.filter((k) => !k.parent)
  const childrenOf = (parentKey: string) => items.filter((k) => k.parent === parentKey)

  const grantedCount = items.filter((k) => isVin || grantedSet.has(k.key)).length

  return (
    <div className="rounded-lg border border-border/60 bg-white shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'w-full flex items-center gap-2 px-4 py-2.5 bg-zinc-100/80 cursor-pointer select-none transition-colors hover:bg-zinc-200/60',
          open ? 'border-b border-border/60 rounded-t-lg' : 'rounded-lg',
        )}
      >
        <p className="text-xs font-bold text-primary uppercase tracking-wide">{category}</p>
        <Badge variant="secondary" className="text-xs ml-auto tabular-nums">
          {grantedCount}/{items.length}
        </Badge>
        <ChevronDown
          className={cn('h-4 w-4 text-muted-foreground transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && (
      <div className="divide-y divide-border/60">
        {topLevel.map((k) => {
          const checked = isVin || grantedSet.has(k.key)
          const children = childrenOf(k.key)
          return (
            <div key={k.key}>
              <label
                className={cn(
                  'flex items-center gap-3 px-4 py-3 transition-colors',
                  isVin || isUpdating ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-zinc-50',
                )}
              >
                <ToggleSwitch
                  checked={checked}
                  disabled={isVin || isUpdating}
                  onChange={(next) => onToggle(k.key, next)}
                />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground">{k.label}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{k.description}</p>
                </div>
              </label>
              {checked && children.length > 0 && (
                <div className="ml-12 mr-4 mb-3 border-l-2 border-accent/25 pl-3 space-y-0.5">
                  {children.map((c) => {
                    const childChecked = isVin || grantedSet.has(c.key)
                    return (
                      <label
                        key={c.key}
                        className={cn(
                          'flex items-center gap-3 py-1.5 rounded-md transition-colors',
                          isVin || isUpdating ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-zinc-50',
                        )}
                      >
                        <ToggleSwitch
                          checked={childChecked}
                          disabled={isVin || isUpdating}
                          onChange={(next) => onToggle(c.key, next)}
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-foreground">{c.label}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">{c.description}</p>
                        </div>
                      </label>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
      )}
    </div>
  )
}

// ── Email editor card ─────────────────────────────────
// Local draft state so the user can type freely; Enregistrer is enabled
// only when the draft differs from the persisted value. Empty string
// clears the mapping.

function EmailEditor({
  userId, currentEmail, onSave, isSaving, saveError,
}: {
  userId: number
  currentEmail: string
  onSave: (email: string) => void
  isSaving: boolean
  saveError: string | null
}) {
  const [draft, setDraft] = useState(currentEmail)

  // Reset draft whenever the selected user changes, OR when the persisted
  // value changes after a save. Keyed on userId + currentEmail so both
  // cases trigger the reset.
  useEffect(() => {
    setDraft(currentEmail)
  }, [userId, currentEmail])

  const trimmed = draft.trim()
  const isDirty = trimmed !== (currentEmail ?? '').trim()
  const looksValid = trimmed === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)

  return (
    <div className="rounded-lg border border-border/60 bg-white shadow-sm">
      <div className="px-4 py-2 border-b border-border/60 bg-zinc-100/80 rounded-t-lg flex items-center gap-2">
        <Mail className="h-3.5 w-3.5 text-accent" />
        <p className="text-xs font-bold text-primary uppercase tracking-wide">Adresse email</p>
      </div>
      <div className="p-4 space-y-2">
        <div className="flex items-center gap-2">
          <input
            type="email"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="prenom.nom@etsmalterre.com"
            autoComplete="off"
            className="flex-1 h-9 px-2.5 text-sm rounded-md border border-input bg-white focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <Button
            size="sm"
            onClick={() => onSave(trimmed)}
            disabled={!isDirty || !looksValid || isSaving}
          >
            {isSaving ? (
              <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Enregistrement…</>
            ) : (
              <><Save className="h-3.5 w-3.5 mr-1.5" />Enregistrer</>
            )}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Adresse utilisée pour envoyer les emails (bons de commande, avis d'expédition…) depuis l'application.
          Laisser vide pour désactiver l'envoi d'email par cet utilisateur.
        </p>
        {!looksValid && trimmed !== '' && (
          <p className="text-xs text-destructive flex items-center gap-1">
            <AlertCircle className="h-3 w-3" />
            Adresse email invalide
          </p>
        )}
        {saveError && (
          <p className="text-xs text-destructive flex items-center gap-1">
            <AlertCircle className="h-3 w-3" />
            {saveError}
          </p>
        )}
      </div>
    </div>
  )
}

// ── Photo editor card ─────────────────────────────────
// Admin picks an image file → immediate upload (multipart, raw fetch — the
// shared apiFetch forces a JSON Content-Type). Photo is stored on disk
// server-side; the ?v=<photoVersion> query string busts caches after upload.

const MAX_PHOTO_BYTES = 5 * 1024 * 1024

function PhotoEditor({ user, profile }: { user: PermissionUser; profile: UserProfileRow | null }) {
  const { user: viewer } = useUser()
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)

  const userId = user.IDutilisateur
  const hasPhoto = profile?.hasPhoto ?? false

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['user-profiles'] })
    // Editing one's own photo must refresh the header avatar too.
    if (viewer && viewer.IDutilisateur === userId) {
      queryClient.invalidateQueries({ queryKey: ['user-profile-me'] })
    }
  }

  const uploadMut = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData()
      fd.append('photo', file)
      const res = await fetch(`${API_URL}/user-profiles/users/${userId}/photo`, {
        method: 'PUT',
        body: fd,
        credentials: 'include',
      })
      if (!res.ok) throw new Error(`Erreur HTTP ${res.status}`)
      return res.json()
    },
    onSuccess: invalidate,
    onError: (err) => setUploadError(err instanceof Error ? err.message : 'Erreur'),
  })

  const deleteMut = useMutation({
    mutationFn: () => apiFetch(`/user-profiles/users/${userId}/photo`, { method: 'DELETE' }),
    onSuccess: invalidate,
  })

  const handlePick = (file: File | undefined) => {
    if (!file) return
    setUploadError(null)
    if (file.size > MAX_PHOTO_BYTES) {
      setUploadError("L'image dépasse la limite de 5 Mo.")
      return
    }
    uploadMut.mutate(file)
  }

  return (
    <div className="rounded-lg border border-border/60 bg-white shadow-sm">
      <div className="px-4 py-2 border-b border-border/60 bg-zinc-100/80 rounded-t-lg flex items-center gap-2">
        <ImageIcon className="h-3.5 w-3.5 text-accent" />
        <p className="text-xs font-bold text-primary uppercase tracking-wide">Photo</p>
      </div>
      <div className="p-4 space-y-2">
        <div className="flex items-center gap-4">
          <Avatar
            className="h-16 w-16 text-lg"
            src={hasPhoto ? userPhotoUrl(userId, profile?.photoVersion ?? null) : undefined}
            alt={displayName(user)}
            fallback={initials(user)}
          />
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="hidden"
              onClick={(e) => { (e.target as HTMLInputElement).value = '' }}
              onChange={(e) => handlePick(e.target.files?.[0])}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={uploadMut.isPending}
              onClick={() => fileRef.current?.click()}
            >
              {uploadMut.isPending ? (
                <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Envoi…</>
              ) : (
                <><ImageIcon className="h-3.5 w-3.5 mr-1.5" />Choisir une photo…</>
              )}
            </Button>
            {hasPhoto && (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                disabled={deleteMut.isPending}
                onClick={() => deleteMut.mutate()}
              >
                {deleteMut.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                )}
                Supprimer la photo
              </Button>
            )}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Affichée dans l'en-tête de l'application et dans « Mon profil ». Formats acceptés : JPG, PNG, WebP, GIF (5 Mo max).
        </p>
        {uploadError && (
          <p className="text-xs text-destructive flex items-center gap-1">
            <AlertCircle className="h-3 w-3" />
            {uploadError}
          </p>
        )}
      </div>
    </div>
  )
}

// ── Signature editor card ─────────────────────────────
// The signature is generated server-side from a company template — the admin
// only fills a handful of fields (nom, fonction, téléphone, email). A live
// preview renders the exact template via POST /signature-preview (debounced).
// Same draft-state pattern as EmailEditor: local draft, Enregistrer enabled
// only when dirty. Saving all-empty fields clears the signature.

// Company switchboard — default landline prefill for a fresh signature.
const COMPANY_TEL = '03 22 35 36 66'

function sigFieldsEqual(a: SignatureFields, b: SignatureFields): boolean {
  return (
    a.displayName.trim() === b.displayName.trim() &&
    a.fonction.trim() === b.fonction.trim() &&
    a.telFixe.trim() === b.telFixe.trim() &&
    a.email.trim() === b.email.trim()
  )
}

function sigHasContent(f: SignatureFields): boolean {
  return Object.values(f).some((v) => v.trim() !== '')
}

function SignatureEditor({
  user, profile, currentEmail,
}: {
  user: PermissionUser
  profile: UserProfileRow | null
  currentEmail: string
}) {
  const { user: viewer } = useUser()
  const queryClient = useQueryClient()
  const userId = user.IDutilisateur

  const stored = profile?.signature ?? null
  const storedKey = JSON.stringify(stored)

  // Prefill source for users without a saved signature. Read through a ref
  // so the reset effect below doesn't need name/email in its deps (which
  // would clobber in-progress edits whenever the email card saves).
  const prefillRef = useRef({ name: '', email: '' })
  prefillRef.current = { name: displayName(user), email: currentEmail }

  const initialDraft = (): SignatureFields =>
    stored ?? {
      displayName: prefillRef.current.name === '—' ? '' : prefillRef.current.name,
      fonction: '',
      telFixe: COMPANY_TEL,
      email: prefillRef.current.email,
    }

  const [draft, setDraft] = useState<SignatureFields>(initialDraft)

  // Reset draft whenever the selected user changes, OR when the persisted
  // value changes after a save.
  useEffect(() => {
    setDraft(initialDraft())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, storedKey])

  // The email mapping loads in parallel — if it arrives after the initial
  // prefill, fill the still-empty email field (never overwrite typed input).
  useEffect(() => {
    if (!stored && currentEmail) {
      setDraft((d) => (d.email === '' ? { ...d, email: currentEmail } : d))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEmail])

  const isDirty = !sigFieldsEqual(draft, stored ?? EMPTY_SIGNATURE)

  // Debounce the draft, then render the preview through the server template.
  const [debouncedDraft, setDebouncedDraft] = useState(draft)
  useEffect(() => {
    const t = setTimeout(() => setDebouncedDraft(draft), 350)
    return () => clearTimeout(t)
  }, [draft])

  const { data: preview } = useQuery<{ html: string }>({
    queryKey: ['signature-preview', debouncedDraft],
    queryFn: () =>
      apiFetch<{ html: string }>('/user-profiles/signature-preview', {
        method: 'POST',
        body: JSON.stringify({ signature: debouncedDraft }),
      }),
    enabled: sigHasContent(debouncedDraft),
    staleTime: 5 * 60 * 1000,
    placeholderData: (prev) => prev,
  })

  const saveMut = useMutation({
    mutationFn: (fields: SignatureFields) =>
      apiFetch(`/user-profiles/users/${userId}/signature`, {
        method: 'PUT',
        body: JSON.stringify({ signature: fields }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-profiles'] })
      if (viewer && viewer.IDutilisateur === userId) {
        queryClient.invalidateQueries({ queryKey: ['user-profile-me'] })
      }
    },
  })

  const setField = (key: keyof SignatureFields) => (value: string) =>
    setDraft((d) => ({ ...d, [key]: value }))

  const showPreview = sigHasContent(draft) && !!preview?.html

  return (
    <div className="rounded-lg border border-border/60 bg-white shadow-sm">
      <div className="px-4 py-2 border-b border-border/60 bg-zinc-100/80 rounded-t-lg flex items-center gap-2">
        <PenLine className="h-3.5 w-3.5 text-accent" />
        <p className="text-xs font-bold text-primary uppercase tracking-wide">Signature email</p>
        <div className="ml-auto flex items-center gap-1.5">
          {stored !== null && (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={saveMut.isPending}
              onClick={() => saveMut.mutate(EMPTY_SIGNATURE)}
              title="Supprimer la signature de cet utilisateur"
            >
              <Trash2 className="h-3.5 w-3.5 mr-1.5" />
              Effacer
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => saveMut.mutate(draft)}
            disabled={!isDirty || saveMut.isPending}
          >
            {saveMut.isPending ? (
              <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Enregistrement…</>
            ) : (
              <><Save className="h-3.5 w-3.5 mr-1.5" />Enregistrer</>
            )}
          </Button>
        </div>
      </div>
      <div className="p-4 space-y-3">
        <p className="text-xs text-muted-foreground">
          La signature est générée automatiquement au format Malterre à partir des champs
          ci-dessous. Le logo est intégré directement dans l'email envoyé (affichage immédiat
          chez le destinataire, sans téléchargement).
        </p>
        {profile?.hasLegacySignature && (
          <p className="text-xs text-amber-700 flex items-start gap-1.5 p-2 rounded-md border border-amber-300/60 bg-amber-50">
            <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
            <span>
              Cet utilisateur utilise encore une ancienne signature HTML collée. Elle restera
              utilisée pour les envois tant que les champs ci-dessous ne sont pas enregistrés.
            </span>
          </p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <SigField label="Nom affiché" value={draft.displayName} onChange={setField('displayName')} placeholder="Prénom Nom" />
          <SigField label="Fonction" value={draft.fonction} onChange={setField('fonction')} placeholder="Gérant, Comptabilité…" />
          <SigField label="Téléphone" value={draft.telFixe} onChange={setField('telFixe')} placeholder={COMPANY_TEL} />
          <SigField
            label="Email affiché"
            value={draft.email}
            onChange={setField('email')}
            placeholder="prenom.nom@etsmalterre.com"
          />
        </div>
        <div className="space-y-1">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">Aperçu</p>
          {showPreview ? (
            <SignaturePreview html={preview.html} className="min-h-[150px]" />
          ) : (
            <p className="text-sm text-muted-foreground italic">Aucune signature</p>
          )}
        </div>
        {saveMut.error instanceof Error && (
          <p className="text-xs text-destructive flex items-center gap-1">
            <AlertCircle className="h-3 w-3" />
            {saveMut.error.message}
          </p>
        )}
      </div>
    </div>
  )
}

// ── Small labeled text input used by the signature form ─

function SigField({
  label, value, onChange, placeholder, className,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
}) {
  return (
    <div className={cn('space-y-1', className)}>
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="w-full h-8 px-2.5 text-sm rounded-md border border-input bg-background focus:outline-none focus:ring-2 focus:ring-ring"
      />
    </div>
  )
}

// ── Toggle switch (styled checkbox) ───────────────────

export function ToggleSwitch({
  checked, disabled, onChange,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={(e) => { e.preventDefault(); onChange(!checked) }}
      className={cn(
        'relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors',
        checked ? 'bg-gold' : 'bg-zinc-300',
        disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer',
      )}
    >
      <span
        className={cn(
          'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-4' : 'translate-x-0.5',
        )}
      />
      {checked && (
        <Check className="absolute left-0.5 top-1/2 -translate-y-1/2 h-2.5 w-2.5 text-gold-foreground/70" />
      )}
    </button>
  )
}
