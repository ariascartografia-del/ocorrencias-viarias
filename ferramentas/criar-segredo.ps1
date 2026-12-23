# Cria o segredo do selo das denúncias, publica o site com ele e copia o valor para a área de
# transferência, para colar no Firestore: coleção config, documento selo, campo segredo (string).
# O valor não aparece na tela nem fica em arquivo. Ver README, "Ligar o selo".
$ErrorActionPreference = 'Stop'
$segredo = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLower()
$arquivo = New-TemporaryFile
try {
    "SEGREDO_SELO=$segredo" | Set-Content $arquivo
    & "$PSScriptRoot\..\publicar.ps1" -Segredos $arquivo
    Set-Clipboard $segredo
    Write-Host 'Pronto. O segredo está na área de transferência: cole no Firestore, em config/selo, campo "segredo".'
}
finally { Remove-Item $arquivo -Force }
