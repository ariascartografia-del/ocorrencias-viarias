# Publica o site no Cloudflare (Worker "ocorrencias-viarias", configurado em wrangler.jsonc):
#   https://ocorrencias.ariascartografia.com.br
# Envia somente os arquivos do site que estão no último commit (git archive).
# O push no GitHub NÃO publica no Cloudflare: rode este script depois do commit.
# Uso:  .\publicar.ps1            -> publica em produção
#       .\publicar.ps1 -Previa    -> gera um endereço de prévia, sem mexer na produção
#       .\publicar.ps1 -Teste     -> só confere o pacote, não envia nada
param([switch]$Previa, [switch]$Teste)

$ErrorActionPreference = 'Stop'
$Wrangler = 'wrangler@4.151.1'
$Arquivos = 'index.html', 'ocorrencias_viarias.html', '_headers', 'manifest.webmanifest', 'icons'
Set-Location $PSScriptRoot

if (git status --porcelain) {
    Write-Warning 'Há alterações não commitadas. Elas NÃO serão publicadas (só o último commit vai ao ar).'
}

$out = Join-Path ([IO.Path]::GetTempPath()) "ocorrencias-publicar-$(Get-Random)"
$zip = "$out.zip"
try {
    git archive --format=zip -o $zip HEAD -- $Arquivos
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao empacotar os arquivos do commit.' }
    Expand-Archive $zip -DestinationPath $out

    $msg = git log -1 --pretty=%s
    if ($Teste)      { npx --yes $Wrangler deploy --dry-run --assets $out }
    elseif ($Previa) { npx --yes $Wrangler versions upload --assets $out --message $msg }
    else             { npx --yes $Wrangler deploy --assets $out --message $msg }
    if ($LASTEXITCODE -ne 0) { throw 'Falha na publicação.' }
}
finally {
    foreach ($p in $zip, $out, (Join-Path $PSScriptRoot '.wrangler')) {
        if (Test-Path $p) { Remove-Item -Recurse -Force $p }
    }
}
