[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'filterblade-mcp'),
  [string]$ProjectRoot = (Get-Location).Path,
  [switch]$SkipSkill
)

$ErrorActionPreference = 'Stop'

foreach ($command in @('git', 'node', 'npm.cmd')) {
  if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
    throw "Missing required command: $command"
  }
}

if (-not (Test-Path (Join-Path $InstallDir '.git'))) {
  Write-Host "Cloning into $InstallDir"
  git clone https://github.com/GafGafGaf5612/filterblade-mcp.git $InstallDir
} else {
  Write-Host "Updating $InstallDir"
  git -C $InstallDir pull --ff-only
}

Push-Location $InstallDir
try {
  if (Test-Path 'package-lock.json') {
    npm.cmd ci
  } else {
    npm.cmd install
  }
  npm.cmd run build
} finally {
  Pop-Location
}

if (-not $SkipSkill) {
  $skillDir = Join-Path $ProjectRoot '.opencode/skills/poe2-lootfilter'
  New-Item -ItemType Directory -Force $skillDir | Out-Null
  Copy-Item (Join-Path $InstallDir 'skill/SKILL.md') (Join-Path $skillDir 'SKILL.md') -Force
  Write-Host "Installed the OpenCode skill into $skillDir"
}

$server = (Join-Path $InstallDir 'dist/mcp/server.js').Replace('\', '/')
$config = @{
  mcp = @{
    servers = @{
      filterblade = @{
        type = 'local'
        command = @('node', $server)
        cwd = $ProjectRoot
        protocol = 'legacy'
        timeout = @{ startup = 155000 }
      }
    }
  }
} | ConvertTo-Json -Depth 8

Write-Host ''
Write-Host 'Merge this into the user MCP config (opencode.json):'
Write-Host $config
