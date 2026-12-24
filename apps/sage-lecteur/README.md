# Lecteur Sage

Lit les écritures de Sage 50 (ex Ciel) et les envoie à l'API (`/api/sage`). Il n'écrit jamais dans Sage.

- **Installer** : `installer.ps1 -Api <adresse> -Cle <SAGE_TOKEN>` ; sans argument pour recompiler ; `-Retirer`.
- **Autre PC** : `preparer-cle-usb.ps1 -Vers <dossier>` (contient la clé : à effacer après usage).
- **Sur le PC** : `%LOCALAPPDATA%\LecteurSage` (`config.txt`, `journal.txt`, `memoire-*.txt` = vraie comptabilité).
- **Essai sans envoi** : `LecteurSage.exe --essai "<dossier>" "<fichier.json>" tout|rapide`, puis
  `apps/api/src/scripts/check-sage-balance.ts <societe> <fichier.json>` contre la dernière balance.
- **Ajouter un dossier** : `DOSSIERS` ici et dans `apps/api/src/lib/sage-ecritures.ts`.

## À savoir

- L'objet COM `CielGestionCommerciale.Application` est CRÉÉ pendant que Sage tourne ; `OpenFile` rend un dossier
  sans changer l'écran. Son chemin vient de l'alias que Sage écrit à la première ouverture du dossier sur ce PC.
- Les lignes sont triées par numéro de mouvement ; `DtLastUpd` du mouvement dit ce qui a bougé.
- ⚠️ Appel par numéro de case dans la table COM : ne jamais nommer celles qui écrivent (25-31, 48-51).
- ⚠️ Ne jamais mettre un dossier en lecture seule : LIVA y est resté bloqué le 23/12/2026.
- `HasLinkedDocs` répond toujours 0 par COM : inutilisable.
