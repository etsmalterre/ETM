# PDF Generation & Email Send

## PDF generation

Server-side PDF rendering for documents (`Bon de commande` shipped, `Devis` / `Facture` / `Bon de livraison` slot in next).

- **Library**: `@react-pdf/renderer` (pure Node, no Chromium). Lato fonts (Light/Regular/Bold/Black) bundled in `apps/api/src/assets/fonts/`. Logo bundled in `apps/api/src/assets/logo-malterre-wide.png`.
- **Reusable base**: `apps/api/src/lib/pdf/MalterreDocument.tsx` — every MPS PDF wraps content in this. Provides yellow Malterre header band (`#EFA633`) with logo + document title block (top-right, white text), thin dark-blue separator, content area, footer band with horizontal tricolore stripe + legal info.
- **Specific docs**: `apps/api/src/lib/pdf/CommandeFournisseurPdf.tsx` — line items table (framed, rounded), totals box, conditions de paiement metadata card, optional commentaire card, Adresse de Livraison card. Uses the reusable `AddressCard` and `MetadataCard` exported from `MalterreDocument.tsx` (which also exports inline icon SVGs: `MailIcon`, `CreditCardIcon`, `CalendarIcon`, `ClockIcon`, `TruckIcon`, `FactoryIcon`, `HashIcon`, `MapPinIcon`, `MessageSquareIcon`).
- **Endpoint**: `GET /api/commandes-fil/:id/pdf` — fetches the commande detail, renders via `renderToBuffer`, streams as `application/pdf` inline. The frontend Print button calls `window.open(${API_URL}/commandes-fil/${id}/pdf, '_blank')`.
- **Theme**: `apps/api/src/lib/pdf/theme.ts` — gold `#EFA633`, French blue `#002395`, plus `bgCream`, `bgFlagWhite`, etc. Company info (legal name, address, SIRET, TVA, capital, RCS, payment notice) lives here too.
- **Iframe-embedding requirement (mandatory for any PDF endpoint)**: helmet's default headers block cross-origin iframe embedding. In dev, web runs on `localhost:5174` and API on `localhost:3002` — different origins, so every PDF endpoint used by the `SendEmailDialog` viewer MUST strip the three restrictive headers before sending the buffer:
  ```ts
  res.removeHeader('X-Frame-Options')          // was SAMEORIGIN
  res.removeHeader('Content-Security-Policy')  // had frame-ancestors 'self'
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')  // was same-origin
  ```
  This is already applied in `commandes-fil.ts` `GET /:id/pdf`. Any new document screen that adds a PDF endpoint consumed by the email dialog must do the same, or the right-pane iframe will silently fall back to the empty state. Referenced in `mps_designer §21`.

### Critical gotchas

- **`Font.register` needs file path strings, not Buffers** — `tsx watch` + ESM hoists imports before `dotenv.config()`, so any auth/font loading that depends on env vars must read them lazily.
- **`textTransform: 'uppercase'` strips accents** in `@react-pdf/renderer` — pre-uppercase strings (`'RÉFÉRENCE'`) instead of relying on the CSS transform.
- **Stacking `<Text>` with very different font sizes overlaps** — wrap each in its own `<View>` with `width: '100%'` to force clean stacking.
- **`<Page paddingBottom>` is respected by the wrap engine; inner `<View paddingBottom>` is not** — for absolute footers, set padding on the Page so flow content stops before the footer area.
- **`textTransform` accent stripping affects every label** — the canonical pattern is to pre-uppercase strings + drop the `textTransform` style. See `MalterreDocument.tsx`.
- **An absolutely positioned `<Text>` collapses to a few points wide** — it shrink-wraps to
  nothing instead of to its content, so a filled pill printed as a black smudge in the corner.
  Put `position: absolute` on a wrapping `<View>` **with an explicit `width`** and leave the
  `<Text>` in normal flow inside it. (Found on the visitage Dymo tag, 2026-08-27; that badge
  has since moved back into the flow, but the trap is general.)
- **Which logo file at label scale**: `logo-malterre-wide.png` is the wide wordmark and needs
  ~2.5:1 of room; on a Dymo 89 × 36 the left band is tall and narrow, so it shrinks to fit the
  width and leaves the band half empty. Reach for the monogram there — and on a Dymo that means
  **`logo-m-mono.png`** (the script M alone, black on transparent), never the gold badge
  `logo-m-email.png`, which is for email and screen only: see the next bullet. Canonical:
  `EtiquetteEcruPdf.tsx`, whose left band is a single outlined "stamp" — the mono M above the
  métier code knocked out of a solid black cell (2026-09-11; its test rejects any stylesheet
  colour but `#000000` / `#FFFFFF`).
- ⚠️ **A Dymo label is BLACK AND WHITE** — the LabelWriter is a thermal printer: no colour at
  all, and anything not near-black dithers to grey. The client-facing ref_fini étiquette shipped
  its first cut with the gold M badge before the user pointed this out (2026-09-08); it now uses
  `assets/logo-m-mono.png` (the badge's non-gold pixels → ink) painted in the centre of the QR
  code, drawn at **level H** so the overlay is paid for (`QrCode.tsx` `level` prop). Any future
  label: no badge, no brand colour, solid black marks only. Canonical: `EtiquetteRefFiniPdf.tsx`.
- **react-pdf 4.4 has no `maxLines`** (neither in the types nor in `@react-pdf/layout`): clamp
  long text in JS before rendering (`clampDesignation()` in `EtiquetteRefFiniPdf.tsx`, word
  boundary + ellipsis). On a fixed-height page an unclamped extra line pushes everything below it
  off the sheet.
- **Care symbols** (wash / no bleach / no tumble dry / iron / dry clean P) live in
  `lib/pdf/care-symbols.tsx`, shared by the fiche technique and the étiquette — `size` / `stroke`
  / `glyphScale` per call, never a second drawing. A QR code is `lib/pdf/QrCode.tsx` (vector,
  `qrcode` matrix → one path of horizontal runs).

### Documents issued by a company OTHER than ETS Malterre

`MalterreDocument` takes an optional **`issuer: CompanyInfo`** (defaults to `company` in
`lib/pdf/theme.ts`), which drives the footer identity block (SIRET / NAF / TVA / capital) and
the PDF author. **Pass `companyTrm` on anything Tricotage Malterre signs** — its avis
d'expédition — because printing ETS Malterre's SIRET on another legal entity's delivery note
is wrong, not cosmetic. The *logo* is deliberately NOT switched: there is one artwork file
(`assets/logo-malterre-wide.png`) and no TRM version yet.

When one document serves both companies, put every difference in **one variant table**, never
in scattered booleans threaded through the JSX. Canonical: `BonLivraisonPdf.tsx`'s
`VARIANTS: Record<'etm' | 'trm', …>` — issuer, métrage column on/off, défauts column on/off,
lot-header wording, charte notice on/off. `data.variant` defaults to `'etm'`, so an untouched
call site reproduces the original document byte-for-byte; adding a variant must never change
the other one's output (verify by rendering one of each and diffing the extracted text).

### Pagination & page numbers (`MalterreDocument` `secondPage` / sst stock section)

Hard-won footguns from wiring "Page X/Y" + the multi-page stock section (commits `3ac2c3d`, `ce74df6`). See memory `project_reactpdf_pagenumber_lineheight.md`.

- **Repeating a section's identity on continuation pages = `fixed` on its block inside the section's `View`** (#1268, bon de transfert): react-pdf repeats a nested `fixed` node only on the pages its parent spans, so each page names the article it lists and a finished section never leaks onto the next page. The parent's children margins are NOT repeated — put the gap on the fixed block (`paddingBottom`), not on the following table's `marginTop`.
- **Never put `lineHeight` on the `Page` style.** It's inherited by the `fixed`+`render` page-number `Text`, whose layout-time content is empty (text comes from `render` at paint time); the box then stretches to full page height and the text paints off-screen behind the header — i.e. page numbers silently don't render. Put `lineHeight` on the body containers (`content` / `contentLean`) instead. Overriding `lineHeight` on the Text itself does NOT fix it.
- **An absolute `Text` with only `right` (no `left`/width) collapses to a zero-width box** and never paints. Use both `left` + `right` + `textAlign: 'right'` (mirrors the footer).
- **`wrap={false}` blocks spill a phantom/near-empty page when they end within ~25-30pt of the page-height boundary** — not just on true overflow. Symptoms seen: the stock-section title orphaned alone on a page with the first piece table bumped to the next; blank trailing pages after short lists; the front-page totals card on its own sparse page. Fixes: tighten content (piece-table rows use `paddingVertical: 4` + per-row `lineHeight: 1.2`, not the inherited 1.45 body leading — the biggest space lever); keep the page's bottom reserve modest (`paddingBottom: 80`, clears the ~66pt footer + page-number line); never bottom-pin a `wrap={false}` block with a `flexGrow` spacer or `marginTop: 'auto'` (let it flow). Test the boundary case: a single-line order with ~10-16 pieces.
- ⚠️ **A `marginBottom` on a wrapping block is part of its "presence" for the paginator — a table that fits page 1 by a few points but whose margin does not is pushed WHOLE to the next page, leaving page 1 blank under the cards** (LIVA #1148, facture 9228: six lines, table ending 3,5 pt above the reserve, `marginBottom: 16` → three pages, page 1 empty). The rule is `shouldBreak` in `@react-pdf/layout` 4.5: `!shouldSplit && endOfPresence > height && breakingImprovesPresence`, where `endOfPresence = top + height + marginBottom + minPresenceAhead` — so it never splits the rows, it moves the block. Doctrine: **no `marginBottom` on a lines table; the gap goes on the following block's `marginTop`** (facture, commande client, devis, commande fournisseur, commande sous-traitant — all five done 2026-09-11; `RapportFreintePdf` / `SoumissionLotPdf` still carry one, port when touched). Pinned by `FacturePdf.test.ts` (renders the 9228 shape, counts `/Type /Page` objects — pdfkit writes dictionaries uncompressed, only streams are deflated — expects 2 pages; 3 before the fix). Harness: `dump-facture-pdf.ts [out] [rasterDir]` writes the `-1148` variant. Diagnosing a pagination surprise: temporarily `console.error` in the `shouldBreak` branch of `splitNodes` in `node_modules/.pnpm/@react-pdf+layout@*/…/lib/index.js` (backup, run, restore) — it prints top / height / limit / endOfPresence per moved node in one run.
- ⚠️ **One block per sheet = one logical `Page` each (`MalterreDocument` `extraPages`), never `break` on a nested `View`** (#1418, BL divers « 1 carton par page »): inside the content `View` the paginator honoured `break` for the first 2–3 cartons then dropped the rest (7 cartons → 3 or 4 pages, with or without `wrap={false}` / `minPresenceAhead` / `fixed` headers / `flexGrow`). Each entry of `extraPages` is rendered as its own Page under the branded header, like `secondPage.withHeader`; « Page X/Y » counts across them.
- **`secondPage.withHeader` continuation pages need `paddingTop = HEADER_HEIGHT + ~10`** (`HEADER_PAGE_PADDING_TOP`), else flow content butts directly against the repeated branded header on every physical overflow page.
- ⚠️ **Accented CAPITALS and letter-spacing lose their accent** (react-pdf + the bundled Lato, every weight — the font does have the glyphs; seen 2026-09-25, #1213): « CARACTÉRISTIQUES » printed « CARACTERISTIQUES » on the old fiche technique, and `letterSpacing` pushes the acute of a lowercase é off its letter. Section titles go in sentence case with no letter-spacing; an uppercase + tracked label must be an accent-free word (POIDS, LAIZE UTILE). Seen in pdf.js rasters only — not re-checked in another viewer; the root cause is not fixed.
- **Rasterizing a PDF to verify output**: no poppler on the box (so `Read`ing a `.pdf` fails with "pdftoppm is not installed", and `pdftotext` isn't there either). Use the pure-JS `pdf-to-img` + `sharp` from a temp dir (`npm i` outside the workspace — `workspace:*` refs break in-repo installs). Harness: `apps/api/src/scripts/dump-sst-pdf.ts <id>`.
- **Dymo 89 × 36 tags — two centring doctrines, on purpose.** The LabelWriter's head stops printing ~234 pt in (≈ 82,5 mm of the 89; measured 2026-08-27, `EtiquetteEcruPdf.tsx`). The *internal* écru tag centres in the **printable band** (5 pt left / 26 pt right). The *client-facing* ref_fini tag (`EtiquetteRefFiniPdf.tsx`) centres on the **physical label** — equal padding both sides, content narrowed to 210 pt so the QR's right edge still clears the head limit; the first print read shifted left (user, 2026-09-08). Both invariants are pinned by `EtiquetteRefFiniPdf.test.ts` (`LAYOUT`). Do not "harmonise" one onto the other. Harness: `dump-etiquette-ref-fini.ts <id|longest> [outDir] [rasterDir]` (rasterDir = a temp dir holding `pdf-to-img`).
- **Asserting on PDF content in a guard script — walk the element tree, never the rendered bytes.** The output embeds subset fonts, so the text in the content streams is glyph indices: inflating the streams and regexing for `Tj` returns mojibake, not `"TOTAL HT"` (dead end, do not retry). The PDF components are plain functions with no hooks, so **call one directly and recurse through `props.children`**, collecting strings:
  ```ts
  function pdfStrings(node: unknown, out: string[] = []): string[] {
    if (node == null || node === false) return out
    if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
    if (Array.isArray(node)) { for (const c of node) pdfStrings(c, out); return out }
    const el = node as { type?: unknown; props?: { children?: unknown } }
    // A nested component (AddressCard, MetadataCard…) keeps its text behind
    // `props.data`, not `children`: invoke function-typed elements to descend
    // (the fournisseur order's delivery card was invisible without it, #1163).
    if (typeof el.type === 'function') return pdfStrings((el.type as (p: unknown) => unknown)(el.props), out)
    if (el.props?.children !== undefined) pdfStrings(el.props.children, out)
    return out
  }
  const strings = pdfStrings(CommandeClientPdf({ data }))   // no renderToBuffer needed
  ```
  Fast, dependency-free and deterministic — it asserts what the document *says* (rows present/absent, labels) rather than how it looks. Reference: `apps/api/src/scripts/check-tva-exoneration.ts`, which pins that an exonerated client's totals block has no TVA row and ends at `TOTAL HT`. Use rasterization (above) for layout/visual questions, this for content.

## Email send (Gmail API via domain-wide delegation)

Document-centric screens (bons de commande shipped; devis / facture / BL / expédition to follow) send email from within the app using a single Google service account with domain-wide delegation — no per-user OAuth flow. Full pattern documented in `.claude/skills/mps_designer/SKILL.md` §32.

- **GCP setup (one-time, already in place)**: project **MPS-Desktop**, service account **OAuth_Sender** (`oauth-sender@mps-desktop.iam.gserviceaccount.com`), domain-wide delegation authorised in Google Workspace Admin Console (Client ID `106332337770635660405`) for scope `https://www.googleapis.com/auth/gmail.send`. The service account has no mailbox — every send specifies the impersonated subject.
- **Env var**: `GOOGLE_SERVICE_ACCOUNT_KEY_FILE` in `apps/api/.env.{development,production}` — absolute path to the JSON key. Read lazily inside `gmail.ts` because dotenv runs inside `index.ts` and ESM imports hoist before `dotenv.config()`. Key file lives in `apps/api/secrets/` locally (gitignored via `secrets/` rule) and `/home/debian/mps_api/secrets/oauth-sender.json` on the prod API server.
- **Lib**: `apps/api/src/lib/gmail.ts` exports `sendMail({ from, fromName, to, cc, bcc, subject, body, attachments })`. Builds an RFC 2822 multipart/mixed MIME message manually (text part + base64-wrapped attachments), base64url-encodes it, and sends via `google.gmail('v1').users.messages.send()`. One `JWT` instance cached per impersonated email (`clientCache`) so each user's access token is reused. MIME encoded-word for non-ASCII headers via `encodeHeader`.
- **User → email mapping**: `apps/api/src/lib/user-emails.ts` + `apps/api/data/user-emails.json` (gitignored). JSON-file backed, mirrors `permissions.ts` shape. ⚠️ **TODO migration**: move to a real DB column on `utilisateur` (or a dedicated table) once the data migration phase completes.
- **Admin routes**: `apps/api/src/routes/user-emails.ts` — `GET /me` (current user's mapped email), admin-gated `GET /users` (every deduped user + email) and `PUT /users/:id` (set/clear one user's email with regex validation).
- **Per-document endpoints** (template to follow for every document screen):
  - `GET /:id/email-defaults` returns `{ recipients: { selected, suggestions }, subject, body, ...contextFields }`. `selected` = contacts whose relevant `envoi_*` flag = 1 (or `est_defaut` = 1 for entreprises, which have no `envoi_*` flags). `suggestions` = remaining visible contacts with a valid email. Each recipient is `{ email, name?, source: 'contact', contactId }`. Filter: `est_visible != 0`, email passes `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`, deduped lowercase. Display names built from `prenom + nom`.
  - `POST /:id/email` body: `{ to: string[], cc?: string[], subject, body, attach_pdf?: boolean, extra_attachments?: [{ filename, content_base64, content_type }] }`. Validates via Zod, looks up the acting user's mapped email (400 `no_sender_email` with user-facing French message if missing), re-renders the server PDF via the shared helper (if `attach_pdf !== false`), decodes each `extra_attachments[].content_base64` to a Buffer, merges both into one `attachments` array, and calls `sendMail`. From header is formatted as `"Prénom Nom — ETS Malterre" <email>` using `utilisateur.prenom + nom`.
  - **Express body limit**: `apps/api/src/index.ts` sets `express.json({ limit: '25mb' })` — required because user-uploaded attachments travel inline as base64. Gmail's hard ceiling per message is 25 MB raw, and base64 inflates by ~33 %, so the frontend caps total user-attachment bytes at 18 MB via `MAX_TOTAL_ATTACHMENT_BYTES` in `apps/web/src/lib/email.ts`.
- **Who sent (2026-12-05, console › Charge opérationnelle)**: a mail the code sends with NO person composing it passes `expediteur: 'application'` to `sendMail` (`'tricobot'` for an agent that writes and sends by itself); a route sending what the dialog composed passes nothing. It is not a header: `lib/charge-ops/envois.ts` marks the mail's row in `mail_flux` for the four followed mailboxes, never throws, and writes nothing elsewhere. Guard `lib/charge-ops/envois.test.ts`; `screen_notes.md` § 13 « Charge opérationnelle ».
- **Rich-text message (2026-10-07)**: the dialog's message is a TipTap editor (`RichEmailEditor.tsx`) with a deliberately short toolbar — bold, italic, underline, « titre », lists, four colours. It sends `body` as HTML behind the marker `<!--mps:html-->` (`CORPS_RICHE`); `sendMail()` recognises it and renders through `lib/email-riche.ts` (sanitize-html against the same list, inline mail styles, text/plain alternative) — so the ~20 email routes pass `body` through unchanged. ⚠️ A route that STORES the body as text must call `corpsEnTexte()` (réclamation history in `factures-sst.ts`). Endpoints still pre-fill plain text: the dialog converts it (`texteVersHtml`: blank lines = paragraphs, « - » = list, `**gras**`). A new colour = both `RICH_COLORS` (web) and `COULEURS_EMAIL` (API).
- **PDF helper refactor (mandatory pattern)**: every document type that gains email endpoints must split its PDF rendering into `buildXxxPdfData(id)` + `renderXxxPdfBuffer(data)` helpers so both `/pdf` and `/email` reuse the same pipeline. See `commandes-fil.ts` for the reference.
- **Shared frontend dialog**: `apps/web/src/components/email/SendEmailDialog.tsx` is the single reusable component used by every email button in the app. Replaces the earlier per-screen-fork pattern (`EmailCommandeDialog` etc.) — deleted April 2026 once there were 2 call sites and a third (sous-traitants/client docs) on the way. Props:
  ```ts
  interface SendEmailDialogProps {
    open: boolean
    onClose: () => void
    contextLabel?: string              // shown in header, e.g. fournisseur name
    queryKey: readonly unknown[]       // react-query cache key for defaults fetch
    loadDefaults: () => Promise<EmailDefaults>
    onSend: (payload: SendPayload) => Promise<void>
    pdfUrl?: string                    // optional; if omitted the right pane shows empty state
    pdfAttachmentLabel?: string        // filename-like label for the server PDF chip
  }
  ```
  Layout: `max-w-6xl w-[92vw] h-[85vh]`, two-pane 50/50 split inside `flex p-0`. **Left pane** (form): column with À chip picker (selected chips + suggestion chips + manual entry regex-validated), Cc text, Objet, Message textarea. Top three blocks are `flex-shrink-0`, the Message is `flex-1 min-h-0 resize-none` so it fills the remaining vertical space anchored to the left-pane footer. Footer holds the error/success banners and the Annuler/Envoyer buttons — Envoyer uses the default (blue) variant per `mps_designer §12`, NOT gold. **Right pane**: viewer area (flex-1) + attachment strip (flex-shrink-0, `bg-white/70`, leading `Paperclip` icon).
- **Attachment strip UX**: the strip shows clickable pills — (1) the server-rendered PDF chip when `pdfUrl` is set and still included, (2) one pill per user-uploaded file, (3) a dashed `+ Ajouter un fichier` button that opens a hidden multi-file `<input type="file">`. Clicking a pill body calls `selectPreview(id)` which sets `previewedId`, and the viewer switches to render that file. Clicking the inner ✕ removes the attachment (server PDF: `setAttachPdf(false)`; user file: `URL.revokeObjectURL` + filter) and falls through the preview to the next remaining attachment → server PDF → null. Active pill has `border-accent ring-2 ring-accent/60` (gold ring). Pills are `<div role="button">` because HTML forbids nested `<button>`s — the inner ✕ uses `stopPropagation()`.
- **Viewer render kinds** (tagged union resolved by an `activePreview` `useMemo`): `server-pdf` / `user-pdf` → `<iframe src={url + '#view=FitH'}>`; `user-image` → centered `<img object-contain>`; `user-unsupported` (anything that isn't `application/pdf` or `image/*`) → `FileText h-12 w-12 opacity-30` + "Aperçu non disponible pour ce type de fichier" + filename; `empty` → default empty state.
- **User attachment state** (internal to the dialog): `UserAttachment[] = { id, file, blobUrl }` where `id = ${Date.now()}-${random}` and `blobUrl = URL.createObjectURL(file)`. Blob URLs are revoked on remove AND on dialog close cleanup — the close effect `setUserAttachments(prev => { prev.forEach(a => URL.revokeObjectURL(a.blobUrl)); return [] })`. Public `SendPayload.userAttachments` is plain `File[]` — `handleSend` calls `userAttachments.map(a => a.file)` before handing off.
- **`postEmail` helper** in `apps/web/src/lib/email.ts` wraps raw `fetch` (NOT `apiFetch`) because `apiFetch` discards the response body on non-2xx, and we need the server's French `no_sender_email` message surfaced to the user in the error banner. Serializes user files to base64 via a binary-safe chunked `Uint8Array` → `btoa` loop, packages them as `extra_attachments: [{ filename, content_base64, content_type }]`, and sends.
- **Admin UI for the mapping**: `SettingsUtilisateurs.tsx` has an `EmailEditor` card above the permission list — draft state, client-side regex check, Enregistrer disabled when the draft equals the persisted value or is invalid. Non-admins don't see Settings at all.
- **Contact flag → document map**: `envoi_commande` → commande_fil, `envoi_facture` → facture, `envoi_bl` → bon de livraison, `envoi_soumission` → devis. Entreprise contacts have NO `envoi_*` flag — the entreprise endpoint splits by `est_defaut=1` instead.

- ⚠️ **`break={false}` on a react-pdf `View` still forces a page break** — spread the prop only when true (`{...(p > 0 ? { break: true } : {})}`). And react-pdf never flows text between columns: the two-column CGV fills them from an estimate and `lib/cgv.ts` re-renders until the page count matches the plan (`CgvPdf.tsx`, 2026-09-28).
