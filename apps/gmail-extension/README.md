# Tricobot — extension Chrome pour Gmail

Panneau latéral Chrome qui montre, pour la conversation ouverte dans Gmail (contact@), ce que
Tricobot en a fait, et permet de le corriger sans quitter Gmail. Même principe que l'extension
Vector de MFProd (`MFPROD/apps/gmail-extension`), dont elle reprend la structure.

- **Triage** : catégories, sous-catégorie (MATEL…), raisonnement, organisation reconnue, à quel
  agent le mail a été transmis et ce qu'il en a fait. Une pastille de catégorie se clique pour
  corriger (bonnes catégories + pourquoi) : même route qu'Agents IA › Exécutions
  (`PUT /agents-ia/triage/runs/:id/categories`, droit « Corriger le Triage » `corriger_triage` — Isabelle pour l’instant — ou `edit_agents_ia`). En mode actif, la
  correction remplace les libellés Tricobot/… et transmet le mail au nouvel agent.
- **BL ennoblisseur** : pièces lues (poids, Ml, observations), contrôles, lien vers la commande.
  « Marquer vérifié… » et « Tricobot s'est trompé ? » (pilote, `edit_agents_ia`). Le score
  habituel du BL reste donné à la réception des rouleaux.
  **Tricobot est sur le mail d'un BL** (Vincent 2026-12-15 : « à chaque fois que Tricobot fait
  une action, il faut que ce soit clair et net et qu'on voie Tricobot apparaître sur l'email ») :
  voir « Tricobot sur le mail » plus bas.
- **Facture ennoblisseur** : lignes et verdict de Tricobot ; « C'est conforme… », « Signaler un
  écart… », « Mauvaise raison… » tant que la facture n'est pas close — les mêmes gestes que
  Sous-traitants › Factures (`PUT /factures-sst/lignes/:id/avis`, écran Factures).

- **Achats divers** (agent « Achats › Divers », boîte d'Isabelle, 2026-12-14) : ce que Tricobot a lu dans un mail d'achat
  (« Switch PoE : expédié le 13/12/2026 », marchand, commande, colis) et ce qu'il en est advenu.
  En supervisé, **Tricobot vient par-dessus le mail** (voir plus bas) ; la carte « Achat » du
  panneau garde la trace, avec « Tricobot s'est trompé ? » sur une information enregistrée (elle
  est retirée de l'achat dans ETM et le mail revient dans la boîte). Réponses :
  `POST /tricobot/achats/:id/reponse`, réservées aux lecteurs de la boîte.

- **Onglet Conversation** (barre du bas) : le fil lu en direct dans Gmail (`GET /api/tricobot/fil`), en bulles façon Messages — le groupe Malterre à droite, l’extérieur à gauche, l’historique cité retiré, les lignes coupées à 76 colonnes recollées, chaque pièce jointe sur le premier mail qui la porte (hors logos de signature). Seulement un fil que Tricobot a traité : la route n’ouvre jamais la boîte au hasard.

Pas de bouton « juste » : un mail non corrigé compte comme une réussite (doctrine Agents IA).

La lecture passe par `GET /api/tricobot/conversation` (`apps/api/src/lib/tricobot-conversation.ts`).

## Fonctionnement

- `content.ts` lit dans Gmail les ID de la conversation ouverte (`data-legacy-thread-id`,
  `data-legacy-message-id` = ID de l'API Gmail stockés dans `run.message`) et la boîte du
  compte (titre de l'onglet), et affiche une pastille « Tricobot · … » à côté de l'objet.
  Un clic ouvre le panneau.
- **La pastille ne paraît que là où Tricobot a traité le mail en tant qu'agent** (Vincent
  2026-12-14) : un BL, une facture, un achat. Un mail seulement trié n'en a pas (sa catégorie est
  dans le panneau et dans son libellé Gmail), et il n'y a plus de pastille « connexion requise »
  ni « ETM injoignable » sur chaque mail : un « ! » sur l'icône de l'extension dit qu'il faut se
  connecter (`badgeSummary` dans `format.ts`, `refreshBadge` dans `background.ts`).
- **Tricobot par-dessus le mail** (`overlay.ts`, styles dans `static/content.css`) : quand il
  attend la réponse de la personne sur un mail d'achat, le mail se voile et Tricobot parle dans
  sa bulle, en bas à gauche, avec une question par mesure (Vincent 2026-12-14). Sans doute :
  l'information qu'il a prise dans le mail et « Est-ce correct ? » Oui / Non ; Non demande ce
  qui n'est pas correct (obligatoire : c'est la matière de la version suivante) : c'est sa
  fiabilité. Avec un doute : « En autonomie, je ne l'aurais pas traité sans toi », ce qui le
  fait douter, ce qu'il lit, et « J'aurais bien fait ? » Oui / Non (Non dit ce qui lui aurait
  permis de décider seul ; après un Oui, il propose d'expliquer pourquoi, sans l'exiger) : c'est son discernement ; puis « Je l'enregistre dans ETM et
  j'archive ce mail ? », les deux réponses partent ensemble. Un
  clic sur le fond (ou Échap) laisse lire le mail : il attend dans une pastille « Tricobot attend
  ta réponse · Reprendre ». Après un Oui, le mail est archivé par l'API et Gmail revient à la
  boîte de réception. C'est le cadre d'ETM (`apps/web/src/components/tricobot/TricobotParDessus.tsx`)
  refait en DOM simple ; la réponse passe par le worker (`achat-reponse`), le script de page
  n'appelle jamais l'API. Les raccourcis clavier de Gmail ne reçoivent rien de ce qui est tapé
  dans la bulle.
- **Tricobot sur le mail** (`presence.ts`, Vincent 2026-12-15) : sur tout mail dont il a traité
  un BL, dans l'une de deux formes, selon ce que dit l'API (`presence` du message) :
  - *une réception attend quelqu'un qui peut la valider* (écran Sous-traitants › Ennoblissement) :
    il vient **par-dessus le mail**, dans le même cadre que pour un achat, dit ce qu'il a préparé
    (« J'ai préparé la réception du BL 109401A sur la commande 9040 : 12 rouleaux, lot … ») et
    offre UN bouton, « Ouvrir la commande 9040 », qui mène à la commande dans ETM où il attend avec
    sa proposition. **Pas de bouton « Compris »** : c'est la validation dans ETM qui ferme la
    boucle, et l'API archive alors le mail (un « Compris » archiverait un mail dont la réception
    attend encore, or « archivé = traité »). Clic sur le fond ou Échap : il attend dans sa
    pastille « Tricobot attend ta validation · Reprendre ». Un BL bloqué : « J'ai lu ce mail,
    mais j'ai besoin de toi », avec sa raison.
  - *rien à faire pour cette personne* (réception validée, BL réceptionné seul, ou quelqu'un
    d'autre doit valider) : il reste **à côté du mail, calme**, sans voile ni rouge : petit
    Tricobot et sa bulle en bas à gauche (« C'est bon, j'ai géré ce mail. BL … : 12 rouleaux
    réceptionnés sur la commande 9040, validé par … le 15/12. J'ai archivé ce mail. »), qui se
    réduit en pastille ronde (×), ou d'elle-même après 8 s sans souris dessus (Vincent
    2026-12-21 : une information ne doit rien cacher). Il y est aussi sur le mail archivé, et,
    depuis le 2026-12-21, sur un mail d'achat réglé (`achats/presence-mail.ts`).
  - Quand Gmail revient au premier plan pendant qu'il attend, la page redemande l'état (la
    réception a pu être validée dans ETM entre-temps) et il passe seul à la forme calme.
  - ⚠️ **Les phrases viennent de l'API**, jamais de l'extension
    (`apps/api/src/lib/agents/flux-ennoblisseur/presence-mail.ts`) : une mise à jour de
    l'extension attend la review du Chrome Web Store, l'API non. Un autre agent qui veut
    Tricobot sur ses mails renvoie la même forme (`Presence`), sans toucher à l'extension. Une
    API plus ancienne n'envoie rien : il ne paraît pas.
  - Un achat sur lequel il pose une question passe devant (un seul Tricobot à la fois).
- Les ID Gmail sont **propres à chaque boîte** : l'API ne cherche que parmi les agents qui
  lisent la boîte ouverte. Une autre boîte (isabelle@…) répond « Tricobot ne lit pas encore
  cette boîte » — l'y brancher = déclarer ses agents dans `agentsDeLaBoite()`.
- `background.ts` garde le contexte de chaque onglet dans `chrome.storage.session` et
  alimente la pastille.
- `sidepanel.ts` est le panneau ; il appelle l'API par l'entrée d'ETM
  (`https://etm.intra.etsmalterre.com/api`), autorisée par les `host_permissions`.
- Connexion avec le compte ETM : `POST /auth/login` avec `client: 'extension'` ouvre une
  session à part (« Extension Gmail Tricobot » dans la liste des sessions du compte), dont le
  jeton est envoyé en `Authorization: Bearer` — jamais le cookie d'ETM.

## Développement

```bash
cd apps/gmail-extension
pnpm build        # ou: pnpm watch
pnpm package      # zip pour le Chrome Web Store
pnpm publish-store  # envoi + soumission au store (store/STORE.md)
pnpm test
pnpm typecheck
```

1. `chrome://extensions` → Mode développeur → **Charger l'extension non empaquetée** →
   `apps/gmail-extension/dist`.
2. Réglages du panneau (⚙) : API `http://localhost:808N/api`, ETM `http://localhost:300N`
   (slot N du worktree). Par défaut, ce sont les URL de prod.
3. En dev, aucun agent n'a lu vos mails : copiez les `runs-*.json` de prod dans
   `apps/api/data/agents/` (gitignoré) et passez-les en essai
   (`sed -i 's/"mode": "actif"/"mode": "essai"/g' runs-*.json`). ⚠️ Sans ça, une correction de
   Triage en dev suit le mode **du run** et modifierait les libellés du vrai contact@.

Après un `pnpm build`, rechargez l'extension (↻ dans `chrome://extensions`) puis l'onglet Gmail.

## Essai de dev dans le vrai Gmail (agent Achats › Divers)

Vincent 2026-12-14 : « un faux agent de dev que je mets sur Gmail ». Sur une API de dev (jamais en
production : la route répond 404), chacun peut faire lire à l'agent **un mail de sa propre boîte**,
sur son clic, et voir Tricobot venir par-dessus ce mail dans le vrai Gmail. Un pilote
(`edit_agents_ia`) peut aussi le faire sur la **boîte partagée** contact@, où arrivent les mails de
commande de l'entreprise.

1. `pnpm build`, puis `chrome://extensions` › mode développeur › « Charger l'extension non
   empaquetée » › dossier `dist`. Un build qui n'est pas celui du store se reconnaît : son nom
   finit par « (dev) » et son icône porte un bandeau doré « DEV » (`static/icons/dev/`, posés
   par `build.mjs`). Désactiver l'extension du store le temps de l'essai (sinon deux
   Tricobot sur chaque mail).
2. Panneau Tricobot › Réglages : API `http://localhost:808N/api`, ETM `http://localhost:300N`
   (slot N du worktree), puis se connecter avec son compte ETM. L'en-tête du panneau dit alors
   « Dev · localhost:808N » au lieu de « Agents IA · ETM ».
3. Ouvrir dans Gmail un mail d'achat de sa boîte (Amazon, LDLC…) : le panneau montre la carte
   « Essai de dev » › « Lire ce mail ». L'agent lit le dernier mail de la conversation avec son
   vrai prompt (le texte part au modèle), comme en supervisé, et Tricobot pose sa question sur le
   mail. « Relire ce mail » oublie la lecture précédente et recommence.

Ce que l'essai ne fait pas : il n'archive jamais (une API de dev ne déplace aucun vrai mail), il ne
lit que la boîte de la personne connectée ou la boîte partagée (`boiteEssai` dans
`lib/agents/achats/constantes.ts`, `POST /tricobot/achats/essai`), jamais la boîte personnelle de
quelqu'un d'autre (celle d'Isabelle comprise), et ses exécutions sont hors score (`essai_manuel`).

## Essai de dev sur un mail de BL (boîte partagée)

Tricobot sur le mail d'un BL se voit dans le vrai Gmail de contact@ avec l'extension de dev
(étapes 1 et 2 ci-dessus), à deux conditions : les `runs-bl-ennoblisseur.json` et
`runs-triage.json` de prod copiés dans `apps/api/data/agents/` (le Triage passé en essai, voir
« Développement » ; **les exécutions du BL restent « actif »**, sinon il n'a rien à dire), et une
base de dev qui contient les points de ces mails (`saisie_agent` : un mail plus récent que la
copie de la base dit seulement « réception préparée »). Ouvrir alors un mail de BL : une
réception encore à valider dans la base de dev le fait venir par-dessus le mail ; la valider
dans l'ETM de dev (`http://localhost:300N`), revenir sur Gmail : il passe à « C'est bon, j'ai
géré ce mail ». **Une API de dev n'archive jamais** : elle écrit dans son journal « le mail …
serait archivé ».

## Distribution

Comme Vector : extension non répertoriée du Chrome Web Store (compte développeur
vincent@etsmalterre.com), installée d'office par la console d'administration Google. Pour une
mise à jour : augmenter `version` dans `package.json`, puis `pnpm publish-store` (zip
`release/tricobot-gmail-<version>.zip`, envoi et soumission à la review de Google par l'API du
store ; `--status` pour voir l'état). Les identifiants sont ceux de Vector
(`MFPROD/secrets.env`), rien à configurer si Vector publie déjà depuis ce poste. Configuration
initiale (`pnpm store-auth`), envoi manuel, fiche, confidentialité, images et réglages de la
console : `store/STORE.md`.
Seul Chrome desktop est pris en charge.
