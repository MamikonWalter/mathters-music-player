# Устанавливает автозапуск домашнего API и Cloudflare Tunnel при входе в Windows.
# Запуск: powershell -ExecutionPolicy Bypass -File tools\install-autostart.ps1
param([switch]$Remove)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe -ErrorAction Stop).Source
$cloudflared = Join-Path $PSScriptRoot 'cloudflared.exe'
$cloudflaredLog = Join-Path $PSScriptRoot 'cloudflared.log'
$apiEntry = Join-Path $root 'server\api.js'

if (-not (Test-Path $cloudflared)) {
  throw "Не найден tools\cloudflared.exe. Скачайте его перед установкой автозапуска."
}
if (-not (Test-Path $apiEntry)) {
  throw "Не найден server\api.js."
}

$apiTask = 'Mathters Home API'
$tunnelTask = 'Mathters Cloudflare Tunnel'

foreach ($name in @($apiTask, $tunnelTask)) {
  $existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if ($existing) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
  }
}

if ($Remove) {
  Write-Host "Автозапуск Mathters удалён."
  exit 0
}

$user = "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet `
  -Hidden `
  -MultipleInstances IgnoreNew `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable

$apiAction = New-ScheduledTaskAction `
  -Execute $node `
  -Argument ('"' + $apiEntry + '"') `
  -WorkingDirectory $root

Register-ScheduledTask `
  -TaskName $apiTask `
  -Action $apiAction `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description 'Mathters: локальный HTTP API с yt-dlp и общим кэшем аудио.' `
  -Force | Out-Null

$tunnelAction = New-ScheduledTaskAction `
  -Execute $cloudflared `
  -Argument ('tunnel --no-autoupdate --url http://127.0.0.1:8788 --logfile "' + $cloudflaredLog + '"') `
  -WorkingDirectory $root

Register-ScheduledTask `
  -TaskName $tunnelTask `
  -Action $tunnelAction `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description 'Mathters: Cloudflare Tunnel к локальному API (быстрый туннель).' `
  -Force | Out-Null

Write-Host "Автозапуск установлен:"
Get-ScheduledTask -TaskName @($apiTask, $tunnelTask) | Select-Object TaskName, State | Format-Table -AutoSize
Write-Host "Туннель — быстрый (trycloudflare.com): адрес меняется при каждом запуске."
Write-Host "После перезапуска обновите адрес шестерёнкой в PWA."
