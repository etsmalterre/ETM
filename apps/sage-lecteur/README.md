# Lecteur Sage

Lit les écritures et les documents de Sage 50 (ex Ciel) et les envoie à l'API (`/api/sage`). Il n'écrit jamais dans Sage.

## Quand : une récupération par jour, devant la personne (Vincent, 2026-12-29)

- **Déclencheur** : un dossier de `DOSSIERS` affiché dans Sage, à l'accueil, sans fenêtre de travail, et quelqu'un au clavier
  (jamais devant un poste vide : Sage resté ouvert la nuit attend le matin).
- **Ce qui part** : les écritures de TOUS les dossiers (`ecritures.txt`), puis les documents du dossier AFFICHÉ
  (`documents-<nom>.txt`), chacun une fois par jour. Ouvrir l'autre dossier dans la journée ne prend que ses documents.
  Plus de relecture toutes les 30 minutes.
- **Échec** : un seul autre essai, une heure plus tard ; sans écritures réussies, pas de documents.
- **Le panneau** (`Panneau`, en bas à droite de l'écran de Sage, Tricobot, couleurs de Malterre) dit de ne pas toucher à Sage,
  coche chaque étape, annonce la fin et se ferme seul. Un échec ne demande rien à la personne : ni rouge, ni alarme.
  Le voir sans Sage ni ETM : `LecteurSage.exe --apercu [echec]`.
- **Icône près de l'horloge** : celle de Sage, prise dans son programme sur le poste (Vincent : « c'est un connecteur Sage ») ; dernière récupération de chaque chose, « Récupérer maintenant » (tout, sans attendre demain).
- Durées mesurées sur le PC de Vincent : écritures 100 s en relecture complète (une par jour), 15 s sinon ; documents 50 s.

- **Installer** : `installer.ps1 -Api <adresse> -Cle <SAGE_TOKEN>` ; sans argument pour recompiler ; `-Retirer`.
- **Autre PC** : `preparer-cle-usb.ps1 -Vers <dossier>` (contient la clé : à effacer après usage).
- **Sur le PC** : `%LOCALAPPDATA%\LecteurSage` (`config.txt`, `journal.txt`, `memoire-*.txt` = vraie comptabilité).
- **Essai sans envoi** : `LecteurSage.exe --essai "<dossier>" "<fichier.json>" tout|rapide`, puis
  `apps/api/src/scripts/check-sage-balance.ts <societe> <fichier.json>` contre la dernière balance.
- **Ajouter un dossier** : `DOSSIERS` ici et dans `apps/api/src/lib/sage-ecritures.ts`.

## Les documents (Sage Business Docs), `Ecran.cs`

- **Quand** : voir plus haut ; toujours sur le dossier AFFICHÉ, après les écritures.
- **Comment** : Sage n'a que son écran. On appuie ses boutons par leur nom ou leur identifiant, sans souris :
  Services Connectés > Sage Business Docs > Gérer le service > Récupérer mes fichiers, puis le zip seul (il contient l'index).
- **Le lien** : colonne « Liens » de l'index, `NumMvt|<n>` ; sans lui, le document est en « bannette », pas encore saisi.
- **Essai** : `LecteurSage.exe --documents "<dossier>" [sans-refaire]`.
- ⚠️ « Supprimer mes fichiers » est dans la même fenêtre : seuls les boutons de `PERMIS` s'appuient.
- ⚠️ Une seule demande de fermeture par fenêtre : répétée chaque seconde, elle a sans doute figé Sage le 24/12/2026.
- ⚠️ Sage n'enregistre que le PREMIER fichier téléchargé après l'ouverture de la fenêtre et annonce quand même la réussite.
- Au-delà de 65 Mo, Sage coupe l'archive en plusieurs zips : pas encore prévu, le programme s'arrête et le dit.

## À savoir

- Il faut qu'un dossier soit ouvert dans Sage, n'importe lequel ; sinon « Commande en cours d'utilisation ou interdite ».

- L'objet COM `CielGestionCommerciale.Application` est CRÉÉ pendant que Sage tourne ; `OpenFile` rend un dossier
  sans changer l'écran. Son chemin vient de l'alias que Sage écrit à la première ouverture du dossier sur ce PC.
- Les lignes sont triées par numéro de mouvement ; `DtLastUpd` du mouvement dit ce qui a bougé.
- ⚠️ Appel par numéro de case dans la table COM : ne jamais nommer celles qui écrivent (25-31, 48-51).
- ⚠️ Ne jamais mettre un dossier en lecture seule : LIVA y est resté bloqué le 23/12/2026.
- `HasLinkedDocs` répond toujours 0 par COM : inutilisable.
