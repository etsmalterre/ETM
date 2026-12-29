# Prépare le dossier à copier sur une clé USB pour installer le Lecteur Sage sur un autre PC.
#   powershell -ExecutionPolicy Bypass -File preparer-cle-usb.ps1 -Vers <dossier>
# L'adresse et la clé viennent de l'installation de CE PC : config.txt est un secret, jamais dans git.
param([Parameter(Mandatory)][string]$Vers)
$ErrorActionPreference = 'Stop'
$prog = Join-Path $Vers 'programme'
New-Item -ItemType Directory -Force $prog | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'SageLecteur.cs'), (Join-Path $PSScriptRoot 'Ecran.cs'), (Join-Path $PSScriptRoot 'installer.ps1'), (Join-Path $PSScriptRoot 'tricobot.png'), (Join-Path $env:LOCALAPPDATA 'LecteurSage\config.txt') $prog -Force
Copy-Item (Join-Path $PSScriptRoot 'cle-usb\*') $Vers -Force
"Prêt : $Vers"
