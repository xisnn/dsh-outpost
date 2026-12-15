param(
  [string]$Workspace = $PSScriptRoot,
  [int]$Port = 3098,
  [switch]$ReadOnly,
  [switch]$AdbReverse,
  [string]$Name = $env:COMPUTERNAME,
  [string]$Token = ""
)

$ErrorActionPreference = 'Stop'

function Resolve-AdbPath {
  $cmd = Get-Command adb.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $localProps = Join-Path $PSScriptRoot 'rurea-mobile\android\local.properties'
  if (Test-Path $localProps) {
    $line = Get-Content $localProps | Where-Object { $_ -match '^\s*sdk\.dir\s*=' } | Select-Object -First 1
    if ($line) {
      $sdk = ($line -replace '^\s*sdk\.dir\s*=\s*', '').Trim().Replace('\:', ':')
      $cand = Join-Path $sdk 'platform-tools\adb.exe'
      if (Test-Path $cand) { return $cand }
    }
  }
  return $null
}

$cliArgs = @((Join-Path $PSScriptRoot 'rurea-mcp-node\src\cli.mjs'), '--workspace', $Workspace, '--port', "$Port")
if ($Name) { $cliArgs += @('--name', $Name) }
if ($Token) { $cliArgs += @('--token', $Token) }
if ($ReadOnly) { $cliArgs += '--read-only' }

if ($AdbReverse) {
  $adb = Resolve-AdbPath
  if (-not $adb) {
    Write-Warning '未找到 adb.exe，跳过 USB adb reverse 映射（仍可通过局域网地址访问）。'
  } else {
    Write-Host "[Rurea MCP] 正在配置 USB 端口转发: tcp:$Port -> tcp:$Port"
    & $adb reverse "tcp:$Port" "tcp:$Port" | Out-Null
    $cliArgs += '--usb'
  }
}

& node @cliArgs
