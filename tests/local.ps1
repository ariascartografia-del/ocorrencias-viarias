# Abre o site completo neste computador (http://127.0.0.1:8787/?emulador), com fotos e contagem
# locais. Antes, deixe o emulador do Firebase aberto e rode seed-emulador.mjs (ver README).
#   .\tests\local.ps1                          -> Firestore do emulador na porta 8080
#   .\tests\local.ps1 -PortaFirestore 18080    -> outra porta; abra /?emulador=18080
param([int]$PortaFirestore = 8080)
$ErrorActionPreference = 'Stop'
$raiz = Split-Path $PSScriptRoot
$pasta = Join-Path ([IO.Path]::GetTempPath()) 'ocorrencias-local'
New-Item -ItemType Directory -Force "$pasta\site", "$pasta\worker" | Out-Null
foreach ($a in 'index.html', 'ocorrencias_viarias.html', '_headers', 'manifest.webmanifest', 'icons') {
    Copy-Item (Join-Path $raiz $a) "$pasta\site" -Recurse -Force
}
Copy-Item "$raiz\worker\*" "$pasta\worker" -Force
Copy-Item "$raiz\wrangler.jsonc" $pasta -Force
(Get-Content "$raiz\worker\teste.env" -Raw).Replace(':8080/', ":$PortaFirestore/") | Set-Content "$pasta\.dev.vars"
Set-Location $pasta
$wrangler = 'wrangler@4.151.1'
npx --yes $wrangler d1 execute USO --local --file worker/uso.sql
npx --yes $wrangler dev --assets site --ip 127.0.0.1 --port 8787
