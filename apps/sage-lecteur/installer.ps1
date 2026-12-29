# Installe le Lecteur Sage pour la personne connectée : compile, pose dans %LOCALAPPDATA%\LecteurSage, démarre avec Windows.
#   powershell -ExecutionPolicy Bypass -File installer.ps1 -Api <adresse> -Cle <SAGE_TOKEN>
#   powershell -ExecutionPolicy Bypass -File installer.ps1 -Retirer
param([string]$Api, [string]$Cle, [switch]$Retirer)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$dest = Join-Path $env:LOCALAPPDATA 'LecteurSage'
$exe = Join-Path $dest 'LecteurSage.exe'
$lien = Join-Path ([Environment]::GetFolderPath('Startup')) 'Lecteur Sage.lnk'
Get-Process LecteurSage -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Stop-Process -Force
Start-Sleep -Milliseconds 500
if ($Retirer) {
  foreach ($f in @($lien, $exe, (Join-Path $dest 'config.txt'))) { if (Test-Path $f) { Remove-Item $f } }
  "Retiré. Le journal reste dans $dest"; return
}
New-Item -ItemType Directory -Force $dest | Out-Null
$config = Join-Path $dest 'config.txt'
$fourni = Join-Path $PSScriptRoot 'config.txt'   # clé USB : adresse et clé à côté du script (voir preparer-cle-usb.ps1)
if ($Api -and $Cle) { [IO.File]::WriteAllLines($config, @($Api, $Cle)) }
elseif (Test-Path $fourni) { Copy-Item $fourni $config -Force }
elseif (-not (Test-Path $config)) { throw 'Première installation : donner -Api et -Cle.' }

# Ce qui empêcherait la lecture se dit ici, pas dans un journal que personne n'ouvre.
$soucis = @()
if (-not (Test-Path 'Registry::HKEY_CLASSES_ROOT\CielGestionCommerciale.Application')) { $soucis += "Sage 50 n'est pas installé sur ce PC." }
$alias = Join-Path $env:ProgramData 'Ciel\Applications\Ciel Gestion Commerciale\Compléments utilisateur\Alias'
foreach ($nom in 'Ets Malterre', 'Tricotage Malterre') {
  if (-not (Get-ChildItem $alias -Filter "* - $nom.SgWgcAlias" -ErrorAction SilentlyContinue)) { $soucis += "Le dossier « $nom » n'a jamais été ouvert dans Sage sur ce PC : ouvre-le une fois." }
}
$c = [IO.File]::ReadAllLines($config)
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# Un envoi vide : 400 = ETM répond et la clé est bonne. Rien n'est enregistré.
$code = 0
try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 -Method Post -ContentType 'application/json' -Body '{}' -Headers @{ 'x-sage-token' = $c[1].Trim() } -Uri ($c[0].Trim().TrimEnd('/') + '/api/sage/inchange') | Out-Null }
catch { if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode } }
if ($code -eq 0) { $soucis += "ETM ne répond pas depuis ce PC (réseau de l'usine ?)." } elseif ($code -ne 400) { $soucis += "ETM refuse l'envoi (code $code)." }

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
& $csc /nologo /target:winexe /platform:x86 /optimize+ /r:Accessibility.dll /r:System.Core.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll "/out:$exe" "/resource:$(Join-Path $PSScriptRoot 'tricobot.png'),tricobot.png" (Join-Path $PSScriptRoot 'SageLecteur.cs') (Join-Path $PSScriptRoot 'Ecran.cs')
if ($LASTEXITCODE -ne 0) { throw 'La compilation a échoué.' }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lien)
$s.TargetPath = $exe; $s.WorkingDirectory = $dest; $s.Save()
Start-Process $exe -WorkingDirectory $dest
"Installé : $exe (démarre avec Windows)"
if ($soucis) { ''; 'À RÉGLER :'; $soucis | ForEach-Object { "  - $_" } } else { 'TOUT EST BON : Sage, les deux dossiers et ETM répondent.' }
