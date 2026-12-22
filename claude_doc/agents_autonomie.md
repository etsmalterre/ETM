# Doctrine — compétences, supervision et autonomie des agents IA

Décidé avec Vincent le 2026-11-05 (chantier « Flux Ennoblisseur »). S'applique à
tout agent IA de Malterre, pas seulement à Flux Ennoblisseur. Code :
`apps/api/src/lib/agents/competences.ts` (règles pures, testées) ; l'agent
« Flux Ennoblisseur » en est le premier client.

> **Retrait du 2026-11-27 (Vincent).** Les compétences **Délais** et
> **Contrôles** de Flux Ennoblisseur (lecture des réponses au « Point du
> JJ/MM ») sont retirées, avec leur prompt par compétence, « Rejouer »,
> l'observation pilotée par les personnes et leur prise en main dans
> Sous-traitants › Ennoblissement et Qualité › Suivi lots : les ennoblisseurs
> saisissent eux-mêmes leurs délais et leurs mesures dans l'espace partenaire.
> Le « Point » lui-même (écran, automate) est retiré le même jour. Elles
> n'avaient tourné qu'en observation. Reste une compétence, **BL**, avec tout
> le modèle ci-dessous. Leurs exécutions et leurs points gardés (`competence`
> `delais` / `controles`) sont ignorés partout. Ce que ce document dit d'elles
> est de l'histoire, gardée pour la prochaine compétence.

## 0. Deux principes, pour tous les agents

**Le droit de ne pas savoir** (Vincent, 2026-11-05). Un agent a toujours le
droit de demander l'intervention d'une personne. Quand une valeur est absente,
ambiguë ou incertaine, il ne la devine pas : il la laisse vide, dit pourquoi,
et propose ce qu'il aurait fait quand il en a une idée (une **aide**, §3). Le
prompt de chaque agent le dit en toutes lettres, et son format de sortie le
permet (une valeur `null`, un `certain: false` avec sa raison) ; le code fait
d'un « je ne sais pas » une aide, jamais une saisie. Demander est ce qui rend
l'agent mesurable (§4) : **une autonomie basse n'est pas un défaut**, c'est un
agent qui a encore besoin d'informations et de l'expérience des personnes pour
mieux servir. Il progresse par les retours ; on le juge d'abord sur sa
fiabilité et son discernement. Le discernement est le contrepoids : le droit de
demander, mais une demande qui sert.

**Le modèle lit, le code vérifie** (Vincent, 2026-11-05). Lire un mail, un PDF,
une réponse rédigée par un partenaire, c'est le travail du modèle, guidé par
**un prompt par compétence** qui dit exactement ce qu'on attend (les délais,
les stabilités, le poids…, leurs unités et les règles de la maison) et le
format à rendre (un schéma JSON). Il le déduit de tout mail, quel que soit le
partenaire ou sa mise en forme. On n'écrit pas d'expressions régulières par
partenaire : un nouveau partenaire ou un format qui change ne demande pas de
développeur, seulement un prompt qui se spécialise au fil des retours, publié
depuis l'écran (Agents IA › Prompt, une version par compétence, rejouée sur les
exécutions passées avant d'être publiée). Le **code garde le dernier mot** sur
tout ce qui ne dépend pas du format : la citation doit se trouver dans le mail,
la valeur doit être lisible et vraisemblable (délai passé, à plus de 6 mois,
ligne déjà datée autrement, commande ou lot non demandé, lot introuvable ou
déjà validé), et quand une forme connue (« s 49 », « laize = 156 ») se relit
sans doute, le code la relit et un désaccord avec le modèle devient une aide.
Reste du travail de développeur : une nouvelle compétence, un nouveau champ à
écrire, une nouvelle règle de vérification, une nouvelle source.

## 1. On délègue à un agent comme à un nouvel employé

- Un agent a des **compétences** (Flux Ennoblisseur : BL ; Délais et Contrôles
  jusqu'au 2026-11-27).
  Chaque compétence a **son mode et ses mesures**. Le BL peut être bien rodé
  pendant que Délais démarre.
- Un nouvel agent, ou une nouvelle compétence, commence en **observation**,
  puis passe **supervisé** : jamais d'écriture sans qu'une personne la valide
  avant d'avoir des mesures.

## 2. Les modes d'une compétence

| Mode | Ce qu'il fait |
|---|---|
| `off` | Rien. |
| `essai`, affiché **« Observation »** | L'agent existe mais est **transparent** pour tout le monde (Vincent, 2026-11-05) : il n'écrit RIEN et ne montre rien dans ETM. **Il est jugé sur ce que les personnes font vraiment** (Vincent, 2026-11-09, voir « L'observation pilotée par les personnes » ci-dessous) : une réponse au Point n'est pas lue à son arrivée, elle attend qu'une personne y réagisse ; le passage horaire la lit alors **comme à son arrivée** et compare chaque point à ce que la personne a saisi. Même valeur = accord (validée), une autre = désaccord (corrigée), une valeur saisie que la lecture a manquée = omission ; une aide est tranchée par cette valeur. On mesure un accord avec la personne, pas la vérité. De la donnée métier sans aucun impact : la compétence arrive en supervisé avec ses mesures. |
| `supervise` | **Propose, n'écrit rien** : chaque exécution attend qu'une personne la valide, et c'est « Valider » qui écrit (révisé 2026-11-05 : rien ne change dans ETM — Point, couleurs, cycle — avant qu'une personne en ait pris la responsabilité). |
| `autonomie` X % / N exécutions, affiché **« Autonome »** | Sur chaque bloc de N exécutions, X % (arrondi) sont tirées **au hasard** pour être faites seules — **écrites tout de suite** —, les autres sont supervisées (proposées). 10 % / 10 = 1 exécution seule sur 10. |

### L'observation pilotée par les personnes (Vincent, 2026-11-09)

*Histoire : ne concernait que Délais et Contrôles, retirées le 2026-11-27 (code
supprimé, tables `observation_mail` et `observation_saisie` gardées, plus lues).
Le BL en observation reste lu à l'arrivée et comparé à la réception, toutes les
heures (`flux-ennoblisseur/observation.ts`, `bl-observation.ts`).*

Ce qui vaut d'être regardé en observation : **combien il a tourné, l'accord avec ce que les
personnes ont saisi, et les écarts**. Le Score montre en grand **Accord** (le critère pour
passer en supervisé, 90 % sur 30 comparés) et **Autonomie** (révisé le 2026-11-11, ci-dessous),
avec le nombre d'exécutions dessous et rien d'autre. La **Portée** (point 4 ci-dessous) reste
calculée mais n'est plus affichée : pas assez claire pour l'instant (Vincent, 2026-11-11). Puis
la liste des écarts (ce qu'il a lu face à ce qui a été saisi : la matière pour améliorer le
prompt).

**L'autonomie se lit aussi en observation, le discernement jamais** (Vincent, 2026-11-11, révise
le 2026-11-09). L'autonomie est un fait que l'agent enregistre de toute façon : pour chaque
point, il **aurait** saisi ou il **aurait** demandé. Elle explique un Accord qui ne se remplit
pas : l'Accord ne compte que les points où il aurait agi, donc une compétence qui demande tout
(Délais au 2026-11-11 : 5 points sur 5, « je lis s50 comme le 09/12, pas le 16/12 ») n'atteint
jamais ses 30 comparés. Le discernement est la réponse de la personne interrogée (§4) ; en
observation personne ne l'est, et un développeur n'est pas cette personne. L'estimation gardée
sur le point (sa proposition était-elle la valeur saisie ?) n'est pas une note. Dans Agents IA ›
Exécutions, une compétence en observation a donc deux colonnes : **Accord** et **Autonomie**
(`apportMesures`).

La donnée n'existe qu'une fois qu'une personne a réagi au mail, ce qui prend du temps. D'où :

1. **À l'arrivée**, une réponse au Point d'une compétence en observation (Délais, Contrôles) n'est
   pas lue : elle attend (`observation_mail`, migration 0066). Rien n'est dépensé pour un mail
   auquel personne ne réagit ; sans réaction en 14 jours, il n'est jamais lu (« sans réaction »).
2. **Quand une personne saisit** un délai sur une ligne, ou les mesures ennoblisseur d'un lot, d'un
   des ennoblisseurs de l'agent, la valeur est gardée avec la ligne / le lot tels qu'ils étaient
   juste avant (`observation_saisie`, depuis les routes de la ligne et de Suivi lots).
3. **Toutes les heures** (planificateur, production), chaque mail en attente auquel une personne a
   réagi est lu **comme à son arrivée** : la ligne / le lot d'avant la saisie, « aujourd'hui » = le
   jour du mail. Il ne voit jamais la réponse : sinon « la ligne a déjà un délai » ferait de chaque
   point une aide. La relecture d'un prompt (« Rejouer ») relit dans ce même contexte.
4. **Une valeur saisie est donnée à UN mail, une fois tous les mails en attente lus** (corrigé le
   2026-11-11, `mailExpliquant`). D'abord le mail le plus récent dont la lecture a un point sur
   cette ligne / ce lot : ce point est jugé par la valeur. À défaut, le plus récent qui en
   parlait (son Point le demandait) sans rien y lire : c'est une **omission**. Sinon la valeur
   est **hors de portée** (téléphone, autre boîte) : ce n'est pas l'erreur de l'agent, c'est la
   part du travail qu'il ne voit pas. Jamais mail par mail au fil de la lecture : le 10/11, une
   réponse sans mesures du 09/11, lue la première, avait pris la saisie du lot MA109651 que la
   réponse du 10/11 contenait ; la bonne lecture n'avait compté pour rien, et un faux oubli
   avait été noté.

Le **BL** reste lu à son arrivée (rien n'est encore réceptionné, donc rien ne fuit) ; sa
comparaison avec la réception passe dans le même passage horaire. Code :
`flux-ennoblisseur/observation.ts` (rapprochement pur et testé), `observation-attente.ts`.

- **Un seul interrupteur par compétence** (Vincent, 2026-11-05) : un agent à
  compétences n'a plus de mode à lui. Son mode stocké est déduit des leurs
  (`modeDerive` : « off » si toutes sont à l'arrêt, sinon en marche) et ne sert
  qu'à dire au relevé, au Triage et au planificateur « quelque chose tourne » ;
  ce qui s'écrit, chaque compétence en décide par son propre mode. Un ancien
  mode d'agent (essai, off) qui les bridait est reporté une fois sur chacune au
  premier changement (`changerModeCompetence`). La boîte est lue à partir de la
  première fois qu'une compétence sort de l'arrêt. Dans Agents IA, chaque
  compétence apparaît comme un agent, sous la carte de son groupe, avec son mode
  au pied de son panneau.
- Le **cycle d'autonomie** (N exécutions, X %) se règle dans le panneau de droite
  quel que soit le mode, et se garde (`reglerCycle`) : il s'applique au passage
  en Autonome. Couleurs : supervisé = ambre (une personne valide encore),
  autonome = vert.
- Le tirage est aléatoire : un « 1 sur 10 » fixe ferait toujours passer seuls
  les mêmes créneaux, donc les mêmes types de mails.
- **Un doute garde la priorité** : une exécution tirée « seule » où l'agent
  doute passe quand même la main.
- Une compétence déclare les modes qu'elle offre. Le BL offre l'autonomie
  depuis sa v5 (2026-11-27), **très progressivement** (Vincent, 2026-11-11) :
  il réceptionne alors seul les BL dont il est sûr, et le Journal du lot dit
  « réception … par Tricobot ». Ce que « sûr » veut dire pour un BL : §7.
- On ne vise pas 100 % d'autonomie. Rien dans le code ne l'interdit, mais on en
  reparlera.
- Monter d'un cran est la décision d'une personne. L'écran affiche le critère
  (§5) ; il ne monte jamais tout seul. Une erreur en autonomie **propose** de
  redescendre ; c'est aussi une personne qui décide.

## 3. Ce que l'agent décide, ce qu'une personne en dit

Une exécution produit des **points**. L'unité est le point, jamais le mail : un
« s 49 » qui répond pour 5 commandes donne 5 points. Pour chaque point,
l'agent prend une de ces trois décisions :

- **saisie** : il écrit une valeur (un délai sur une ligne) ;
- **rien** : il a lu et n'a rien trouvé à écrire (ce choix est jugé, lui aussi) ;
- **aide** : il n'écrit pas, explique pourquoi et **propose quand même une valeur**
  quand il en a une (« je pense le 02/12, mais… »). Ce qu'il n'a pas pu lire
  reste vide (« ? »), jamais un 0 ; « Appliquer ma proposition » n'est offert
  que pour une proposition complète.

Le doute vient du **modèle** (son « je ne sais pas » explicite, §0) et du
**code** (citation introuvable dans le mail, commande non demandée, délai
invraisemblable, désaccord avec une forme que le code relit…). Il ne vient jamais d'un score de confiance chiffré par le modèle : ce
score n'est pas calibré.

## 4. Les trois mesures

Elles se calculent par compétence, sur la version en cours, et se lisent
**ensemble** : un agent qui demande toujours de l'aide a 100 % de fiabilité, un
agent qui ne demande jamais a 100 % d'autonomie.

| Mesure | Question | Calcul |
|---|---|---|
| **Fiabilité** | Quand il agit, a-t-il raison ? | saisies et « rien » validés ÷ saisies et « rien » jugés (validé, corrigé, supprimé, omission) |
| **Autonomie** | Agit-il sans demander ? | (saisies + « rien ») ÷ tous les points |
| **Discernement** | Quand il demande, est-ce utile ? | aides que la personne dit justifiées ÷ aides tranchées. **Demandé à la personne**, jamais déduit de la valeur retenue (révisé 2026-11-05 : une proposition juste peut quand même valoir d'être demandée). |

Ce que fait la personne, et ce que ça compte :

| Geste | Fiabilité | Autonomie | Discernement |
|---|---|---|---|
| Valide la saisie telle quelle | 1/1 | 1/1 | — |
| Modifie ou supprime la saisie (avec pourquoi) | 0/1 | 1/1 | — |
| Confirme « rien à saisir » | 1/1 | 1/1 | — |
| **Omission** : « il y avait quelque chose dans ce mail » | 0/1 | 1/1 | — |
| Tranche une aide (appliquer sa proposition / saisir autre chose / ne rien saisir), puis « Avais-je raison de demander ton avis ? » **Oui** | non compté | 0/1 | 1/1 |
| … **Non**, avec pourquoi (obligatoire : ce qu'il apprend pour décider seul) | non compté | 0/1 | 0/1 |

- **L'omission est l'erreur la plus dangereuse**, parce qu'elle est invisible :
  pas de saisie, donc pas de carte rouge. Les mails « lus sans rien saisir »
  et les aides qui ne s'accrochent à aucune commande ni aucun lot se revoient
  côté pilote, dans la console Agents IA (exécutions « à vérifier ») — jamais
  par un second compteur sur l'écran de travail : le rouge suffit (Vincent,
  2026-11-05).
- Un point **autonome** n'attend personne. S'il est corrigé plus tard (la ligne
  modifiée à la main), c'est un échec de fiabilité. Tant que personne n'y touche,
  il est « non revu » : affiché à part, jamais compté comme une réussite.
  **Dans la console, Exécutions** (Vincent, 2026-12-14) : une exécution faite
  seule porte un éclair vert devant sa date (« Fait seul » au survol, le vert
  et l'éclair du mode Autonome), et le garde une fois jugée ; sa Fiabilité montre le jeton
  « non revu » (œil barré, gris plein) au lieu de l'horloge d'un point qui
  attend, puis −1 si un rouleau est corrigé. Une pastille « Faits seuls » les
  filtre. L'API donne le fait par exécution (`seul`, `faitSeul`) et le compte
  à part (`apport.fiabilite.nonRevu`, `apportMesures`) ; le BL le lit sur son
  run (`ecriture.seul`, `pointsBl`). Le « +1 Autonomie » ne dit pas cela : il
  veut dire « a agi sans demander », en supervisé aussi. Pas encore montré : le
  BL tiré seul et rendu à une personne parce qu'un contrôle s'est levé
  (`ecriture.seulRefuse`).
- **La note d'un pilote dans la console a le dernier mot sur le Score** (2026-12-21,
  BL, `pointSelonPilote`) : lue par-dessus le point au calcul, jamais écrite dans
  `saisie_agent`, dont le statut pilote aussi la réception et l'archivage du mail.
  Une correction faite ensuite dans ETM remplace la note et compte à nouveau.
- Modifier à la main une valeur que Tricobot a écrite et qui attendait sa
  validation compte comme une correction (« modifiée depuis la ligne »).
- Le score reste binaire par point, comme partout ailleurs (`retours.ts`) : un
  seul champ faux suffit pour un échec.

## 5. Monter, descendre

- **Proposer de monter d'un cran** : au moins `MONTEE_MIN_JUGES` points jugés sur
  la version (30), et une fiabilité ≥ `MONTEE_FIABILITE` (95 %) sur les 30
  derniers ; depuis l'observation, 90 % d'accord avec ce que les personnes ont
  saisi (`MONTEE_OBSERVATION`). Les crans sont : observation → supervisé → 10 %
  → 25 % → 50 % → 75 %.
- **Proposer de redescendre** : un échec de fiabilité sur un point autonome
  depuis le dernier changement de mode.
- Une nouvelle version (nouveau prompt ou nouveau comportement) repart de zéro,
  comme aujourd'hui.

## 6. Couleurs (règle rouge / ambre Malterre)

- Une saisie supervisée qui attend sa validation = **rouge** : c'est une action
  Malterre à faire maintenant. Sur la carte, Tricobot dans un rond cerclé de
  rouge prend la place de l'icône, à gauche du numéro et du sous-traitant ; la
  commande compte dans le **compteur rouge** à côté de la recherche, qui la
  fait apparaître (`computeUrgencyBuckets`). Le liseré de la carte garde sa
  propre urgence.
- **Tricobot est une entité qui vient par-dessus le logiciel** (Vincent,
  2026-11-05), pas un panneau de plus : en ouvrant la commande, le **détail** se
  voile (en-tête, lignes, colonne de droite) — la liste des cartes reste
  utilisable pour passer à une autre commande. Tricobot se tient en bas à
  gauche, en grand, et sa bulle sort de sa bouche, avec les gestes. À droite, à
  la place de la colonne Info, **le mail qu'il a lu**, les mots retenus surlignés
  (écran étroit : « Voir le mail » en dialogue). Pas de « Plus tard » : il reste
  là tant que la personne n'a pas répondu (elle peut ouvrir une autre carte).
  Rien n'est éclairé dans l'écran : la bulle nomme la valeur. **« Regarder le détail »**
  (Vincent, 2026-11-05) : un clic sur le voile (une indication le dit, en bas du voile) fait
  partir voile, bulle et mail ; Tricobot attend dans une pastille « Tricobot
  attend ta validation · Reprendre » en bas à gauche, et le détail se lit et
  défile librement, **en lecture seule** : tout geste qui écrirait (Modifier,
  une action en haut à droite, la pastille de statut, un champ) n'a pas lieu et
  Tricobot revient. Défiler, survoler et changer d'onglet restent libres (un
  bouton qui ne fait que lire se marque `data-tricobot-lecture`). Composant
  `TricobotPriseEnMain` ; l'écran marque la zone à ne pas voiler
  (`data-tricobot-liste`) et la valeur (`data-tricobot-cible="<id>"`, qui place
  la bulle juste en dessous). À réutiliser pour toute compétence qui écrit dans
  un écran.
- **Un raisonnement se vérifie, il ne se croit pas** (Vincent, 2026-11-05) :
  « s 49 » seul ne dit pas pourquoi la 9132. La bulle a une section « Mon
  raisonnement » en étapes numérotées, la chaîne que le code suit vraiment :
  ① la question (« réponse à notre Point du 02/11, qui demandait en section 5
  le délai de 5 commandes, dont la 9132 »), ② la réponse (« ne nomme aucune
  commande : elle vaut pour les 5 », ou « nomme la commande »), ③ la règle
  (« s 49 = mercredi 02/12 »). Le panneau de droite montre la conversation :
  notre Point (section 5, la commande concernée en rouge) puis la réponse (les
  mots retenus en rouge). Le Point vient d'ETM (`point_sst`), pas de Gmail.
  Toute compétence future expose ainsi sa question, sa réponse et sa règle.
- Une aide = rouge aussi (« Tricobot demande ton avis »).
- Un point autonome = **neutre**, avec une petite icône Tricobot : rien à faire,
  mais on voit qui a écrit, et on peut corriger.

## 7. Flux Ennoblisseur (premier agent sur ce modèle)

Ex-« BL Ennoblisseur ». Le slug `bl-ennoblisseur` est gardé (historique des
runs, libellés Gmail, notification `notif_agent_bl`) ; seul le nom change.

- **Le flux lui-même** (Vincent, 2026-11-11) : deux étages. Le Triage choisit
  le métier (ce mail va au Flux Ennoblisseur) ; le flux répartit entre ses
  compétences **par des règles, sans modèle** : chaque PDF au BL (jusqu'au
  2026-11-27, le texte d'une réponse au « Point du JJ/MM » allait à Délais et à
  Contrôles). Un même mail peut nourrir une compétence, ou aucune. Le flux n'a donc ni prompt, ni
  mode, ni mesures : rien à noter. Il se voit dans Agents IA sur la carte du
  groupe : les mails reçus et où chacun est parti (`flux-ennoblisseur/mails.ts`,
  `GET /agents-ia/:slug/mails`). Un mail qu'aucune compétence n'a eu (pas de
  PDF, réponse en attente d'une compétence en observation) n'appartient à
  aucune : il vit là, jamais dans les exécutions du BL (`SANS_COMPETENCE`).
  Un PDF que le BL a regardé et écarté (« Pas un BL ») reste au BL.
- **Factures, rangé dans le groupe** (Vincent, 2026-11-11) : l'agent des
  factures des ennoblisseurs (ex « Factures Ennoblisseur », slug
  `factures-ennoblisseur` gardé) s'appelle « Factures » et se voit sous la
  carte Flux Ennoblisseur, après ses compétences (`groupe` dans
  `catalog.ts`). **Présentation seulement** : ce n'est pas une compétence. Il
  garde son état, ses exécutions, son prompt, son mode (arrêt / essai / actif),
  son relevé et sa note par ligne de facture ; le Triage lui transmet toujours
  ses mails directement. Ses exécutions sont une colonne de plus dans les mails
  du flux (`MembreFlux`), et s'ouvrent sur son propre écran. Hors du groupe il
  se nomme « Flux Ennoblisseur › Factures ». En faire une vraie compétence
  (modes supervisé / autonomie, les trois mesures) reste à faire, voir §8.
- **BL** : depuis le 2026-11-11, un BL est un **point** comme un délai
  (`saisie_agent`, compétence `bl`, champ `reception`,
  `flux-ennoblisseur/reception-bl.ts`), plus seulement un run. Mesuré sur la
  copie de la prod : 100 des 104 BL MATEL écrits depuis le 24/09 sont
  réceptionnés le jour de leur lecture, donc l'arrivée du BL est bien une
  action à faire maintenant. La carte de la commande passe rouge (« Tricobot :
  réception à valider » / « Tricobot demande ton avis ») et, à l'ouverture, la
  même prise en main que les délais : sa bulle montre les rouleaux qu'il
  propose (pièce, poids, métrage, observation, lot), le panneau de droite le
  mail et **le PDF du BL**.
  - **BL écrit = saisie.** « Réceptionner N rouleaux » = Valider : la réception
    est faite **par le serveur**, par la règle de l'écran
    (`recevoirPiecesFini`, extraite de la route de réception : rouleau « En
    contrôle », lot dans Suivi lots, Journal), signée par la personne.
    « Modifier » ouvre la réception rouleau par rouleau, ses valeurs remplies :
    une valeur changée = corrigée, les écarts sont le pourquoi (`receptionFaite`,
    appelée par `PUT /tricobot/bl-reception` ; ce que la personne ajoute, coupe,
    commentaire, Ml non facturés, n'est pas une erreur). « Pas à réceptionner »
    = supprimée, avec pourquoi : le pré-remplissage est retiré, le PDF reste.
  - **BL bloqué = aide** (un contrôle bloquant : il dit lequel). Sa
    proposition = ce qu'il a lu. « Appliquer ma proposition » (offert quand
    chaque rouleau a son métrage, sur une ligne et un lot connus), « Modifier »
    (la même réception rouleau par rouleau, remplie avec ce qu'il a lu, jamais
    vide), « Ne rien réceptionner », puis toujours « Avais-je raison de
    demander ton avis ? » : le discernement du BL, jamais demandé avant.
  - Un point par BL (un seul champ faux = échec). Un BL qu'il ne sait accrocher
    à aucune commande reste côté pilote, comme pour les délais. Le
    pré-remplissage `data_bl_tricotbot` reste écrit : la réception « à
    l'ancienne » (cocher les tombés de métier, Réception) marche toujours et
    juge le même point.
  - **Les exécutions sans point** (toutes celles d'avant le 2026-11-11) sont
    relues sur l'historique, un point par exécution. Un run écrit = une saisie
    jugée à la réception : sa note est la **Fiabilité**. Un run « à vérifier »
    (ou vérifié depuis) = une aide : la note que le pilote lui donne dans
    Agents IA répond à « avais-je raison de demander ? », c'est le
    **Discernement** (Vincent, 2026-11-11 : réussite = le blocage était
    justifié, échec = il pouvait décider seul). Un score posé ou changé par le
    pilote dit toujours pourquoi : le commentaire est obligatoire, gardé avec
    le score et relu dans l'onglet Retours. Sans note, la demande attend une
    personne, même marquée « vérifié » : traiter le BL à la main n'est pas
    juger la demande.
  - **Une exécution qui a son point** est mesurée par lui : c'est la réponse
    de la personne dans la bulle qui compte, et chaque geste est recopié sur
    l'exécution (valider = réussite ; modifier, « pas à réceptionner » =
    échec ; « avais-je raison ? » oui = réussite, non = échec avec son
    pourquoi), pour que le dialogue d'une exécution dise la même chose. Dans
    ce dialogue, l'en-tête montre les trois mesures et le pilote ne règle que
    celle qui se juge ; l'Autonomie est un fait, jamais une note.
  - Jeux d'essai en dev : `scripts/seed-bl-tricobot-dev.ts` (un BL à valider,
    un BL à trancher).
  - **Le mail du BL dans Gmail** (Vincent, 2026-12-15 : « à chaque fois que
    Tricobot fait une action, il faut que ce soit clair et net et qu'on voie
    Tricobot apparaître sur l'email »). Deux choses, toutes deux dans l'API.
    - **Tricobot est sur le mail** (extension Gmail, `presence-mail.ts`) : tant
      que la réception attend, il vient par-dessus le mail pour qui peut la
      valider (« J'ai préparé la réception du BL … sur la commande … », un seul
      bouton « Ouvrir la commande … ») ; une fois jugée, ou faite seul, il reste
      à côté du mail, calme (« C'est bon, j'ai géré ce mail », qui a validé et
      quand). Il dit « préparé », jamais « enregistré » : en supervisé rien
      n'est réceptionné avant la validation. Les phrases sont faites par l'API
      (une mise à jour de l'extension attend la review du store).
    - **Dans Gmail, un mail ne porte un libellé « Tricobot/… » que si un agent l'a
      réellement traité** (Vincent 2026-12-21), et c'est cet agent qui le pose : « BL
      traité », « BL à vérifier », « Achat » (une fois l'achat enregistré dans ETM). Le
      Triage n'en pose **aucun** : le tri se lit dans la console, la recherche par
      catégorie dans Gmail est abandonnée. Les masquer (essayé le même jour) ne suffisait
      pas : un mail ouvert les montrait encore à côté du titre. Les anciens se retirent par
      `scripts/retirer-libelles-tri.ts` (à blanc par défaut).
    - **Le mail s'archive tout seul quand tout y est réglé**
      (`archivage-mail.ts`, `mailRegle`) : au geste qui juge le dernier point du
      mail dans ETM (valider, corriger à la réception, « pas à réceptionner »,
      trancher une aide), ou dès qu'il a réceptionné seul (appelé par le Triage,
      une fois son exécution enregistrée). **Jamais par un « Compris » dans
      Gmail** : il archiverait un mail dont la réception attend, or un mail
      archivé est un mail traité (Superviseur, Charge opérationnelle). La règle
      est stricte, et un doute laisse le mail en boîte : le Triage a classé ce
      mail en BL **et rien d'autre**, aucun autre agent ne l'a traité, chaque BL
      du mail a son point et aucun n'attend, Tricobot ne l'a pas déjà archivé
      (un mail remis en boîte par une personne y reste). Seul CE message sort :
      une réponse de l'ennoblisseur dans le même fil garde le fil en boîte. Le
      libellé passe à « BL traité » ; un mail traité seul est dit à la Charge
      opérationnelle (`marquerTraiteParTricobot`). Production seulement. Rejoué
      le 2026-12-15 sur les 63 mails de prod ayant un point : 60 seraient
      archivés, 3 attendent une personne, aucun retenu par les garde-fous. Rien
      n'est archivé rétroactivement.
  - **La v5 (2026-11-27, retours de la v4, prompt inchangé)** : sur les 55 BL
    écrits par la v4, aucune erreur de lecture. Trois choses changent, toutes
    dans le code.
    - **La commande par les pièces.** Quand le numéro de commande imprimé est
      inutilisable (illisible, inconnu, ou celui d'un autre sous-traitant), les
      pièces disent où va le BL (`commandeDesPieces`, `bl-diagnostics.ts`) :
      si TOUTES ses pièces sont sur UNE seule commande de cet ennoblisseur,
      c'est elle. Le BL est résolu dessus (ligne, lot, pièces), reste **bloqué**
      (« commande probable ») et sa demande s'accroche à cette commande, sa
      proposition prête : « Appliquer ma proposition » réceptionne. Une pièce
      ailleurs, affectée à aucune commande ou absente du stock = pas de
      réponse : il dit seulement où sont les pièces, sans deviner. Une commande
      d'un autre sous-traitant n'est plus jamais prise comme base (le BL
      Bontemps 3979 « commande 4501 » s'accrochait à la commande d'un tiers).
      **Les pièces disent où va le BL, le numéro imprimé les recoupe** (Vincent,
      2026-11-27) : la même règle vaut quand le numéro imprimé est une vraie
      commande de l'ennoblisseur mais que toutes les pièces sont sur une autre
      (le 109401A imprimait 9045, ses 12 pièces étaient sur la 9040). Le BL est
      alors « probablement mal numéroté », résolu sur la commande des pièces et
      sa demande s'y accroche, proposition prête. Avant la v5 il le disait mais
      restait accroché à la commande imprimée, et ne le disait que pour une même
      référence et un même coloris ; seules les pièces comptent désormais, une
      personne valide de toute façon. Quand ils concordent, rien ne change.
      Mesuré le numéro caché sur 113 BL écrits et validés : 110 fois la bonne
      commande, 2 fois pas de réponse, 1 fois une autre (une pièce réaffectée
      depuis à une surteinture, l'écart vient de la base d'aujourd'hui).
    - **Le commentaire de l'ennoblisseur.** MATEL imprime sur un BL sur cinq un
      « Commentaire » d'en-tête qui parle du lot entier (« MAL UNI », « Traces
      d'aiguilles », « Unisson limite, vu Gilles »), jamais lu jusque-là. Il est
      lu par le code sur le texte OCR (`commentaireMatel`, `bl-profils.ts`),
      **sans liste de mots inquiétants** : tout vrai texte compte. C'est un
      avertissement : la bulle le dit (« À savoir »), la décision ne change pas.
    - **L'autonomie.** En mode autonome, chaque BL écrit prend son tour dans le
      tirage (§2). Tiré « seul », il n'est réceptionné par Tricobot que s'il
      n'a levé **aucun contrôle, pas même un avertissement** (donc aucun
      commentaire), sur une commande, une ligne et un lot connus, et que ce
      n'est pas une reprise (`seulPossible`, `reception-bl.ts`). Sinon, ou si
      la réception est refusée, il attend une personne comme en supervisé. Un
      retraitement ou un PDF de test ne réceptionne jamais seul. Le point est
      « autonome » : rien à faire, non revu tant que personne n'y touche. Un
      rouleau de ce lot corrigé (« Corriger la réception ») ou retiré du stock
      le juge : corrigé, avec ce qui a changé (`rouleauCorrige`), et l'écran
      propose de redescendre (§5). Un rouleau qui revient de reprise n'est pas
      une correction.
    - Rejoué avant livraison sur toutes les exécutions gardées
      (`scripts/backtest-bl-v5.ts` : l'ancien et le nouveau code sur la même
      base, rien n'est écrit). Sur 166 BL : aucune décision ne change, 132
      identiques, 27 avec le commentaire en plus, 7 différents : les 4
      exécutions au numéro inutilisable, le 109401A mal numéroté, et deux BL
      (109256A, 109612A) dont les pièces ont été réaffectées depuis à une
      surteinture sur une autre commande (le rejeu lit la base d'aujourd'hui :
      le jour du BL, pièces et numéro concordaient). Un vieux BL relu après une
      telle réaffectation serait dit « probablement mal numéroté » à tort ; il
      reste bloqué. Avec les règles de la v5, 105 des 147 BL écrits
      auraient pu être réceptionnés seuls ; les 83 qu'une personne a jugés
      étaient tous justes, et les 3 BL écrits puis corrigés n'en font pas
      partie (commentaire, métrage suspect, poids incohérent).
      `scripts/essai-bl-v5-dev.ts` rejoue de vrais BL en dev par tout le
      pipeline.
  - **La v6 (2026-12-09, LIVA #1449 et retours de la v5) : les défauts de
    chaque rouleau.** Tricobot relève, rouleau par rouleau, les défauts que
    l'ennoblisseur écrit sur son BL : les ponctuels, et les longs avec leur
    longueur. ETM en tire la bonification par la charte
    (`bonificationDesDefauts`, `lib/bonification.ts`), jamais le modèle.
    - **La lecture du BL ne bouge pas.** Demander les défauts dans le même
      appel que le BL déplaçait ce que la v5 lisait juste (un métrage 28,6 lu
      25,5, un poids lu 0, « Tirelles » sorti d'une observation, à chaque
      essai). Le prompt de MATEL et celui de TAD lisent donc mot pour mot comme
      en v5, et un second appel, petit, compte les défauts des observations
      lues (`lireDefautsDesPieces`). Chaque prompt d'ennoblisseur porte ses deux
      parties, séparées par `=== DÉFAUTS ===` (`SEPARATEUR_DEFAUTS`,
      `bl-extraction.ts`) : sa lecture, puis comment cet ennoblisseur écrit ses
      défauts (MATEL « 1FC, aiguille/5m, 6 taches », « 2df », « 3ta » ; TAD ses
      codes et leur légende ; Bontemps en phrases). Une version sans cette
      partie ne compte rien (v2 à v5 lisent toujours exactement comme avant).
      Bontemps lit en plus la remarque qu'il imprime sur la ligne d'une pièce
      (« Traces noires début de pièce », « Marbrures »), jamais lue jusque-là.
    - **Qui lit quoi.** Le code lit chaque observation qu'il comprend en
      entier (un nombre et un défaut, une longueur, les codes TAD, « Tirelles » :
      `analyserDefauts`), soit 97 % des observations du rejeu ; le modèle ne reçoit que
      le reste (des mots, une partie qui commence par un mot, une forme
      inconnue). Interrogé sur tout, le modèle se trompait de temps en temps
      dans ses sommes (« 3V 2R » = 9) et chaque retouche du prompt déplaçait
      ses erreurs sans les réduire ; la règle ne se trompe pas sur ces formes.
      Plus de recoupement des deux (l'avertissement `defauts_relus`, retiré le
      2026-12-11) : le modèle ne reçoit que ce que le code ne lit pas en entier,
      la lecture partielle du code ne pouvait que le contredire, jamais le
      reprendre (« Tirelles, cassures*4 » : Tricobot 4, le code 0, Tricobot
      avait raison). Un nombre devant une longueur est une zone (« 2 aig sur
      1m50 » = 2 défauts, 1,50 m), un nombre fois une longueur des morceaux
      (« 3*2m » = 6 m) ; la consigne de la v6 stockée corrigée en place
      (`scripts/bl-v6-defauts-en-place.ts`, rejeu `backtest-defauts-bl.ts`). Des défauts signalés sans leur nombre (« Marbrures »,
      « Cassures ») : avertissement `defauts_a_compter`, une personne les compte.
      Jamais bloquant : la bonification se corrige à la réception, et une
      correction des défauts compte contre Tricobot (`correctionsRouleau`,
      `receptionFaite`).
    - **Les rouleaux combinés de TAD.** Sur son BL, TAD imprime les pièces d'un
      rouleau combiné à 0 m avec leur poids, la dernière portant la longueur du
      tout ; sa mise à disposition les détaille. Le code les reconnaît
      (`roulesCombinees`), les recoupe avec la mise à disposition et compare les
      pièces telles qu'elles y sont (`piecesComparees`) ; une longueur inconnue
      ou qui ne concorde pas bloque (`roule_combinee`). Le BL 346472, bloqué en
      v5 pour un « métrage suspect », est reconnu comme déjà importé.
    - **Le bordereau de livraison de TAD** reste rangé sans un mot dans la
      commande quand il concorde avec la mise à disposition (décision Vincent
      2026-12-09) : pas un point, il ne compte pas pour l'autonomie.
    - Rejoué avant livraison (`scripts/backtest-bl-v6.ts` : l'ancien et le
      nouveau code, la lecture stockée et la lecture v6, rien n'est écrit), sur
      les 174 BL gardés en production. Lecture : 171 identiques à la v5, les 3
      autres ne diffèrent que par l'observation (les remarques de Bontemps, une
      observation MATEL désormais lue comme l'OCR). Décisions : une seule
      change, le 346472. Défauts : sur 1 146 rouleaux à observation, le modèle
      et la règle ne divergent que sur 5, et le modèle a raison sur 4 (« tirelles
      1 tache », « 1TB, aiguille », la phrase de Bontemps). Face aux 18 rouleaux
      que MATEL a mesurés à la main et dont le BL est dans les exécutions,
      Tricobot est juste sur 17 ; le dernier est une incohérence de MATEL
      (« 4 taches, 2 salissures », tare 6, 0,4 m retenus). Coût des défauts :
      0,004 $ pour les 174 BL.
- **Délais** (**retirée le 2026-11-27**, histoire) : les réponses des teinturiers au « Point du JJ/MM ». Depuis la
  v2 (2026-11-05), le modèle lit la réponse entière avec son prompt
  (`flux-ennoblisseur/lecture.ts`) et la liste des commandes que le Point
  demandait : pour chacune, le passage qui y répond (cité mot pour mot), la
  date, s'il en est sûr et pourquoi. MATEL répond section par section et une
  réponse nue (« 5) s 49 ») vaut pour **toutes** les commandes de la section 5 ;
  un autre partenaire peut écrire autrement, c'est au prompt de le dire.
  « s N » = **le mercredi de la semaine ISO N** : c'est ce que Pierre-Emmanuel
  saisit (« s 47 » du 23/10 → 18/11, mesuré sur `delai_sst_evenement`). Le code
  vérifie ensuite (§0) : citation présente dans le mail, relecture des formes
  sûres (« s 49 », « 02/12 ») et désaccord → aide, puis les règles de la ligne.
  La v1 (regex MATEL) reste dans l'historique. La saisie écrit
  `date_livraison` de la ligne par les mêmes règles que l'écran
  (`sstDelaiSets`, `noterDelaiRecu` par Tricobot).
- **Contrôles** (**retirée le 2026-11-27**, histoire) : les mesures que l'ennoblisseur donne par lot (MATEL : section
  2, « lot 109579 laize = 156cm poids = 166g/m² stabs h = -3 l = -3 V = 4% »),
  lues par le modèle avec son propre prompt depuis la v2 ; le code relit la
  ligne citée quand elle a la forme MATEL et un écart devient une aide (« h »
  écrit deux fois reste une aide, jamais un choix). Le lot est retrouvé par son numéro
  (MA109579, jamais un numéro plus long). Saisie = laize, poids, stabilités et
  vrillage écrits côté ennoblisseur (`suivilot.*_sst`). Aide = lot introuvable,
  ou lot qui porte déjà d'autres mesures (jamais remplacées sans personne).
  « Résultats demain » = rien. Revue dans **Qualité › Suivi lots**, même prise
  en main que les délais (carte rouge « Tricobot : contrôles à valider »,
  compteur rouge, raisonnement : section 2 du Point → ligne de la réponse →
  mesures reportées). Des mesures retapées à la main sur le lot jugent la saisie
  (`lotModifie`). Livré en essai, comme Délais.
- Les sections 3 et 4 de la réponse (avancement : « cde 9094 métrages cet
  aprème ») ne sont pas des délais de ligne : non lues pour l'instant.

## 9. Transport (Expe), deuxième agent sur ce modèle

Décidé avec Vincent le 2026-12-11. L'agent « Transport » (`app: 'expe'`, slug
`factures-transport` gardé, « Factures transport » jusqu'au 2026-12-11) lit la facture
d'un transporteur ; sa compétence **Facturation** (clé `verification` gardée,
`COMPETENCE_VERIFICATION`, modes `off` / `supervise` / `autonomie` ; « Vérification »
jusqu'au 2026-12-11 : c'est la facturation transport en général, les tarifs y
viendront) rapproche chaque ligne de son transport et la vérifie au tarif
(`proposerVerification`, `lib/expe-factures.ts`).

- **Deux entrées, une séquence** (Vincent, 2026-12-11) : « Ajouter une facture » dans
  Expe › Transporteurs › Factures, et le **Triage** pour un mail de contact@ classé
  « Facture transport » (`factures-transport/recevoir.ts`, une entrée de
  `DESTINATAIRES` dans `triage/transmission.ts`). Le Triage reste le seul lecteur de
  contact@ ; la boîte de Laetitia n'est jamais lue (les transporteurs écrivent à
  contact@). Les deux passent par `deposer` de `lib/expe-factures.ts` (lire, enregistrer,
  rattacher le run, proposer la vérification).
- Le transporteur est celui que l'annuaire reconnaît dans l'expéditeur (`transporteur.mail`
  ou un contact Expe du transporteur, `transporteur_contact`) ; sinon pas de transmission,
  « transporteur inconnu » (`Destinataire.refus`). Le run porte `source: 'triage'` et le mail.
- Par le Triage seulement : un PDF où la lecture ne trouve ni numéro ni ligne (relance,
  relevé, CGV, lecture impossible) ne crée rien dans Expe (run « ignoré », ou « erreur »
  si la lecture a échoué) ; une facture déjà là (déposée à la main) est « déjà là »,
  run « ignoré » ; un mail sans PDF laisse un run « ignoré ». L'agent à l'arrêt : le
  Triage ne transmet rien (« Transport est à l'arrêt »), le mail reste dans contact@.

- **Un point par facture** (pas par ligne : d'autres transporteurs arrivent, le
  volume viendra). Écrit sur la facture elle-même (migration
  `0124_expe_facture_point`, `tricobot_*`), qui porte son transporteur : un point
  se relira par transporteur le jour où il y en aura plusieurs.
- **Saisie** = il l'aurait validée seul : chaque ligne rapprochée par son récépissé
  (jamais par la date) et conforme, le pied qui retombe, aucune remarque, un numéro
  (`doutesTricobot`, pur et testé). Sinon **aide**, avec ses doutes en phrases. Un
  écart est toujours une aide (il mène à un mail au transporteur).
- **Jugée à la validation** (« Valider la vérification de Tricobot ») : rien changé
  de son rapprochement, de ses verdicts ni de sa lecture = validée, sinon corrigée.
  Une aide pose « Ai-je bien fait de te demander ? » (le pourquoi obligatoire sur
  non) : le discernement. En autonomie, une saisie tirée seule passe conforme sans
  personne ; une personne qui la change ensuite la juge corrigée (`jugerAutonome`).
- Les points se lisent dans `factures-transport/points.ts` (`pointDeFacture`, pur
  et testé), par la version du run qui a lu la facture.
- L'écran : Tricobot par-dessus la fiche du transporteur (sa tête sur la carte, la
  fiche ouverte sur « Factures »), la facture lue à droite ; un clic sur la facture
  ouvre le détail (Expe `pages/transporteurs/TricobotFacture.tsx`).
- **Un seul cadre pour tous les agents** (Vincent, 2026-12-11) :
  `components/tricobot/TricobotParDessus.tsx` porte le voile mesuré après
  `[data-tricobot-liste]`, la mascotte et sa bulle, le panneau document
  (`PanneauDocument`), « Mon raisonnement » (`EtapesRaisonnement`), la pastille
  « Reprendre » (`PastilleTricobot`) et le retour de Tricobot sur un geste
  d'écriture. Le BL ennoblisseur (`TricobotPriseEnMain`) et Expe n'y mettent que
  leur contenu. Un nouvel agent part de là, jamais d'une copie.
- **Le silence vaut autonomie** (Vincent, 2026-12-11) : rien ne dit « je l'aurais
  fait seul ». Une aide se dit fort, en haut de ce qu'il propose : l'encadré rouge
  « Je ne l'aurais pas fait seul » et ses doutes (`DouteTricobot`). À la décision,
  « Ai-je bien fait de te demander ? » (`QuestionDiscernement`, le pourquoi
  obligatoire sur non). Les deux vivent dans `TricobotParDessus.tsx`, pour le BL
  comme pour les factures transport (agent Transport).
- Une compétence qui ne nomme pas la sienne sur ses runs prend la première de son
  agent (`competenceDuRun(r, defaut)`) ; les points par run (`pointsDuRun`) sont
  optionnels (le BL les a, les factures non).

## 10. Achats › Divers, troisième agent sur ce modèle

Décidé avec Vincent le 2026-12-14. Dans Agents IA c'est le groupe « **Achats** » et sa
compétence « **Divers** » (noms choisis par Vincent le 2026-12-14 : les achats de fil
viendront peut-être un jour sous « Achats », et ils n'ont « rien à voir » avec « les
achats du quotidien » suivis ici ; le slug `suivi-achats` et la clé `suivi` restent, le
widget d'ETM reste « Suivi des achats »). L'agent (`lib/agents/achats/`) suit les achats divers faits en ligne (Amazon, LDLC, fournitures :
hors fil et hors sous-traitance) à partir des mails des marchands. Il « prend
l'information » : il l'entre dans ETM (`achat_divers`, migration `0126`), puis archive
le mail. Le widget « Suivi des achats » du tableau de bord montre les achats en cours.

- **Une boîte à la fois, celle d'Isabelle d'abord** (`ACHATS_TRIAGES` dans
  `achats/constantes.ts`). Il ne lit pas la boîte lui-même : le **Triage** de cette
  boîte reste son seul lecteur (catégorie `achat`, prompt Triage v4, livré pour une
  boîte suivie seulement : contact@ reste en v3).
- **C'est le Triage qui le déclenche** (Vincent 2026-12-14, le jour même : « l'agent
  triage pourrait envoyer directement les emails de cette catégorie à l'agent achats
  divers, et lui pourrait traiter ça dans la foulée », plutôt qu'un réveil toutes les
  2 minutes). Le Triage d'une boîte suivie lui **transmet** chaque mail qu'il classe
  « Achat », aussitôt trié, comme celui de contact@ transmet un BL ou une facture
  (`triage/transmission.ts`, `recevoirAchat`). Chaque boîte ne transmet qu'à ses
  agents (`BoiteTriage.cibles` : contact@ vers BL, Factures, Transport ; isabelle@ vers
  Achats). L'agent n'a **ni relevé ni secours** (`declenchement: { type: 'triage' }`,
  pas de « Relever maintenant ») : un mail classé « Achat » pendant qu'il est à l'arrêt
  ne lui est pas transmis ; une lecture qui échoue reste une transmission en erreur du
  Triage, retentée à ses relevés suivants (3 fois au plus, sur 3 jours) ; corriger un
  mail vers « Achat » le lui transmet (mail de 7 jours au plus).
- **Quand le Triage ne lui passe rien, il le dit** (`achats/relais.ts`). Le 2026-12-14 la
  compétence a été mise en supervisé alors que le Triage d'Isabelle tournait encore sur
  son premier prompt : les mails Amazon partaient en « Indésirable » et rien ne disait
  pourquoi l'agent restait sans mail. Désormais, agent en service et Triage à l'arrêt,
  en essai, ou sur un prompt qui ne décrit pas « Achat » (`promptDecrit`) : sa carte
  dans Agents IA est **rouge** et dit quoi faire (mettre le Triage en service, publier
  la version livrée de son prompt). Agent à l'arrêt : c'est seulement écrit.
- **Le modèle lit, le code vérifie** (`lecture.ts`) : le marchand, le numéro de commande,
  les articles, l'étape (commande, expédition, en cours de livraison, livré, retard,
  annulation), les dates, le transporteur et le suivi, avec le passage du mail qui le dit.
  Le code refuse ce qui n'est pas dans le mail (numéro de commande, suivi, citation) et
  les dates impossibles : un doute fait un point « aide », jamais une écriture.
- **Un achat = une ligne suivie de mail en mail**, née au premier mail. Son état est
  RECALCULÉ depuis ses mails écrits (`etat.ts`, l'ordre d'arrivée ne compte pas, une
  étape ne recule jamais). Un mail est rattaché par le numéro de commande et le
  marchand, sinon par le numéro de suivi ; sinon il demande (`rapprocher`).
- **Une compétence, « Divers » (clé `suivi`), un point par mail** :
  - *observation* : il lit et note ce qu'il aurait fait ; rien dans ETM, rien dans
    Gmail, rien montré à la personne. Rien n'est saisi dans ETM à quoi comparer sa
    lecture : **un pilote qui lit la boîte dit, sur l'exécution, s'il a lu juste**
    (`bilanObservationAchats`, l'Accord du Score). Un mail où il aurait demandé n'est
    pas jugé.
  - *supervisé* : **Tricobot vient par-dessus le mail dans Gmail** (extension,
    `apps/gmail-extension/src/overlay.ts`, le cadre de `TricobotParDessus` refait pour
    Gmail), avec **une question par mesure** (Vincent 2026-12-14 : « comme ça, on a
    vraiment le scoring complet de cet agent ») :
    - *sans doute* (ce qu'il aurait traité seul en autonomie) : « J'ai lu ce mail. J'y
      ai pris cette information : … **Est-ce correct ?** » **Oui** : l'information entre
      dans ETM et le mail est archivé. **Non** : « Qu'est-ce qui n'est pas correct ? »
      (obligatoire), rien n'est enregistré, le mail reste, et la réponse est gardée pour
      la version suivante. C'est sa **Fiabilité**.
    - *avec un doute* : « J'ai lu ce mail. **En autonomie, je ne l'aurais pas traité
      sans toi.** » suivi de ce qui le fait douter et de ce qu'il lit, puis « **J'aurais
      bien fait ?** » Oui / Non ; Non dit ce qui lui aurait permis de décider seul
      (obligatoire) ; après un Oui, le pourquoi est proposé, facultatif (Vincent
      2026-12-21). C'est son **Discernement**. Vient ensuite « Je l'enregistre dans
      ETM et j'archive ce mail ? » Oui / « Non, laisse-le » ; les deux réponses partent
      ensemble (`appliquer` / `laisser` avec `justifie`).
    - la part des mails sans doute est son **Autonomie**.
    **Rien n'entre dans ETM avant la réponse.** C'est la personne de la boîte qui répond
    (Isabelle sur la sienne).
  - *autonomie* : la part tirée au sort des mails SANS doute est enregistrée et
    archivée seule ; un doute est toujours demandé.
- **Confidentialité** : la boîte d'Isabelle est personnelle. Ce qu'il y a lu (la
  lecture, ses doutes, la phrase, le mail, le pourquoi d'une réponse) appartient aux
  lecteurs de la boîte (`triage/acces.ts` : `lecteurAgent`, `masquerRunTriage`), dans
  Agents IA, dans l'extension et dans le widget. Un pilote qui ne lit pas la boîte voit
  les chiffres, l'expéditeur, l'objet et la date.
- **Une fois le mail réglé, il reste à côté, calme** (Vincent 2026-12-21, comme sur un BL ;
  `achats/presence-mail.ts`) : « C'est bon, j'ai géré ce mail », ce qu'il y a pris, qui l'a
  validé. Grand, voilé et rouge = à traiter ; petit et calme = pour information. La bulle
  calme se replie seule en une petite pastille ronde.
- **Le libellé « Tricobot/Achat »** est posé par l'agent quand l'achat est enregistré dans
  ETM (« Oui » de la personne, ou seul), retiré si l'information est reprise ; jamais sur
  un « Non » ni un mail laissé. En production seulement (Vincent 2026-12-21).
- **L'archivage** retire le mail de la boîte de réception (`archiverMessage`,
  `gmail-reader.ts`), **en production seulement** : une API de dev ne déplace jamais un
  vrai mail. Un mail qu'il n'a pas pu archiver reste en boîte, et il le dit.
- **Corriger après coup** : « Tricobot s'est trompé ? » dans le panneau de l'extension
  retire l'information de l'achat (son état est recalculé), remet le mail en boîte et
  compte un échec avec son pourquoi.
- **L'essai de dev** (Vincent 2026-12-14 : « un faux agent de dev que je mets sur Gmail ») :
  hors production seulement, une personne fait lire à l'agent UN mail de sa PROPRE boîte
  (ou, pour un pilote, de la boîte partagée contact@), sur son clic dans le panneau de l'extension (« Essai de dev », `POST
  /tricobot/achats/essai`, `essayerMail`) ; le mail est vraiment lu, comme en supervisé,
  et Tricobot vient dessus dans le vrai Gmail. Jamais d'archivage depuis le dev, jamais
  la boîte personnelle d'un autre, exécution hors score. Mode d'emploi : README de l'extension.
- **Dans Agents IA** : une exécution = un mail ; son statut ne passe jamais « à
  vérifier » (ce n'est la tâche d'aucun pilote : la question est posée à la personne,
  dans Gmail) ; le dialogue montre à gauche ce qu'il a lu et ce qu'il en a fait, à
  droite le mail.

## 11. Lecture facture, un agent pour deux sociétés

Décidé avec Vincent le 2026-12-22. Slug `lecture-factures`, `lib/agents/lecture-factures/`
(`lecture.ts` pur et testé, `agent.ts`). Il lit la facture, l'avoir ou le reçu (PDF ou
photo) déposé dans console › Comptabilité › Factures reçues, de n'importe quel fournisseur,
et remplit la fiche.

- **Un seul agent, listé dans deux menus** : `app: ['etm', 'trm']` au catalogue. Un état, une
  suite de versions, les mêmes runs et retours ; chaque run dit sa société. Qui peut piloter
  les agents d'une des deux sociétés le pilote.
- **Sans compétence ni autonomie** : modes `off` / `actif`. Mis en service, il lit dès le
  dépôt, en arrière-plan (`lancerLecture`, `lib/factures-recues.ts` ; trois à la fois).
  L'état est sur la facture : `lecture_statut` (`en_cours`, `echec`, `a_verifier`, `validee`),
  suivi par l'écran. À l'arrêt ou en échec, on saisit à la main.
- **La note se donne en validant** (« Valider ») : rien changé = réussite, sinon échec avec
  les changements relevés (`corrections`), et un pourquoi facultatif. La facture lue s'ouvre en
  modification et, au premier changement, sa bulle demande une fois pour toute la facture
  « Ah, je me suis trompé ! Explique-moi pourquoi » (Vincent, 2026-12-22) ; « Former Tricobot »
  l'ajoute après coup. Un champ qu'il avait laissé vide et que le compte fournisseur a rempli
  ne compte pas.
  Un compte Sage ou une note changés ne comptent pas : il ne les lit pas.
- **Le modèle recopie, le code décide** : les totaux viennent du tableau de TVA imprimé quand il
  retombe sur le TTC ; le compte fournisseur et la charge d'une facture précédente du même
  fournisseur, sinon du libellé Sage, et rien dans le doute (`compteDe`) ; une facture adressée
  à une autre société est signalée (`societeAdressee`).
- « Retraiter » et « Tester un PDF » relisent sans rien écrire sur la facture.
- La fenêtre d'une exécution reprend le dernier design du BL (Vincent, 2026-12-22), avec la seule
  Fiabilité. Tout nouvel agent aussi : console `CLAUDE.md`, « Every new agent takes the BL's screen ».
- Mesuré le 2026-12-22 (Mistral Medium) : 14 factures sur 16 entièrement justes (MATEL,
  Bontemps, Hetzner), 1 à 6 centimes de dollar par facture. Mistral Small perdait des lignes et
  des échéances.

## 8. Ce qui reste à faire

- (Retiré le 2026-11-27 avec Délais et Contrôles : plus de prompt par
  compétence ni de « Rejouer », une compétence suit le prompt de l'agent.)
  Fait le 2026-11-05 : une version de prompt par compétence. Le BL garde le
  prompt de l'agent ; Délais et Contrôles ont chacune le leur
  (`AgentState.promptsCompetences`), publié et réactivé depuis Agents IA ›
  Prompt, rejoué avant publication sur les dernières exécutions (« Rejouer »,
  rien n'est écrit). Dans Agents IA, la liste de gauche montre le groupe
  (Flux Ennoblisseur) et, dépliées dessous, ses compétences, chacune gérée comme
  un agent : son onglet **Score** (le premier : les trois mesures en grand, sur
  la version choisie, et le cran suivant), ses exécutions, ses retours, son
  prompt, ses coûts, et son mode au pied du panneau de droite.
- Étendre le modèle aux autres agents (Factures, Triage…), §0 en
  tête de chaque prompt.
- **Un prompt par ennoblisseur, un seul numéro de version** (Vincent,
  2026-11-11) : le BL lit avec un prompt par ennoblisseur (MATEL, TAD,
  Bontemps), choisi par le code d'après le texte du PDF (`detecterProfil`),
  jamais d'après l'adresse mail. C'est « un gros et même prompt », découpé
  parce que c'est plus sûr et plus simple à maintenir : une version les porte
  tous (`AgentVersion.promptsProfils`, MATEL restant dans `prompt`), et en
  changer un seul publie une nouvelle version de l'ensemble. Agents IA ›
  Prompt les montre en sous-onglets. Une version d'avant cette date ne stocke
  que celui de MATEL : les autres sont ceux livrés avec le code
  (`bl-profils.ts`, `promptDe`). Un nouvel ennoblisseur (France Teinture)
  = un profil de plus, donc un sous-onglet de plus.
- **La note d'une version de prompt** (Vincent, 2026-11-11) : une ou deux
  phrases courtes, ce qui change pour les personnes qui utilisent l'agent.
  Jamais les seuils, les exemples, ni ce qui est du code ou du prompt : ce
  détail vit dans le code et son historique. 240 caractères au plus, refusé
  au-delà par l'API et par le test des versions livrées
  (`lib/agents/notes-courtes.ts`). Les versions déjà publiées avec une note
  longue sont lues avec leur note courte (même fichier), et une version livrée
  prend sa note au même endroit : c'est ce qui la fait reconnaître comme déjà
  publiée (`estPublie`).
