# Lecteur Sage

Lit les écritures de Sage 50 (ex Ciel) et les envoie à l'API (`/api/sage`). Il n'écrit jamais dans Sage.

- **Installer** : `installer.ps1 -Api <adresse> -Cle <SAGE_TOKEN>` ; sans argument pour recompiler ; `-Retirer`.
- **Autre PC** : `preparer-cle-usb.ps1 -Vers <dossier>` (contient la clé : à effacer après usage).
- **Sur le PC** : `%LOCALAPPDATA%\LecteurSage` (`config.txt`, `journal.txt`, `memoire-*.txt` = vraie comptabilité).
- **Essai sans envoi** : `LecteurSage.exe --essai "<dossier>" "<fichier.json>" tout|rapide`, puis
  `apps/api/src/scripts/check-sage-balance.ts <societe> <fichier.json>` contre la dernière balance.
- **Ajouter un dossier** : `DOSSIERS` ici et dans `apps/api/src/lib/sage-ecritures.ts`.

## Les documents (Sage Business Docs), `Ecran.cs`

- **Quand** : une fois par jour et par dossier, à l'ouverture de Sage (après les écritures), sur le dossier AFFICHÉ, si aucune
  fenêtre de travail n'est ouverte ; ou par le bouton « Récupérer les documents » (Vincent, 2026-12-24).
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
