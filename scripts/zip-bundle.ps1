#requires -Version 5.1
<#
.SYNOPSIS
  Bundle exported filter artifacts into a ZIP archive without adding a runtime dependency.
.DESCRIPTION
  Uses Compress-Archive from Windows PowerShell 5.1+. By default it zips the filters directory
  (exported .filter files, manifest, themes, option file, custom sounds). Provide -Source to bundle
  a different directory or -Include to add extra paths.
.EXAMPLE
  powershell -NoProfile -File scripts/zip-bundle.ps1
  powershell -NoProfile -File scripts/zip-bundle.ps1 -Destination bundles/latest.zip -Force
#>
param(
  [string]$Source = "filters",
  [string]$Destination = "bundles/filterblade-bundle.zip",
  [string[]]$Include = @(),
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$sourcePath = if ([System.IO.Path]::IsPathRooted($Source)) { $Source } else { Join-Path $root $Source }
$destinationPath = if ([System.IO.Path]::IsPathRooted($Destination)) { $Destination } else { Join-Path $root $Destination }

if (-not (Test-Path -LiteralPath $sourcePath)) {
  throw "Source path does not exist: $sourcePath"
}
if ((Test-Path -LiteralPath $destinationPath) -and -not $Force) {
  throw "Destination already exists: $destinationPath. Pass -Force to overwrite."
}

$destinationDir = Split-Path -Parent $destinationPath
if ($destinationDir) {
  New-Item -ItemType Directory -Force -Path $destinationDir | Out-Null
}

$staging = Join-Path ([System.IO.Path]::GetTempPath()) ("filterblade-bundle-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $staging | Out-Null
try {
  $items = @($sourcePath)
  foreach ($extra in $Include) {
    $resolved = if ([System.IO.Path]::IsPathRooted($extra)) { $extra } else { Join-Path $root $extra }
    if (-not (Test-Path -LiteralPath $resolved)) { throw "Included path does not exist: $resolved" }
    $items += $resolved
  }
  foreach ($item in $items) {
    Copy-Item -LiteralPath $item -Destination $staging -Recurse -Force
  }
  if ((Test-Path -LiteralPath $destinationPath) -and $Force) {
    Remove-Item -LiteralPath $destinationPath -Force
  }
  Compress-Archive -Path (Join-Path $staging "*") -DestinationPath $destinationPath -CompressionLevel Optimal
  $info = Get-Item -LiteralPath $destinationPath
  Write-Output ([pscustomobject]@{
    destination = $info.FullName
    bytes = $info.Length
    source = $sourcePath
  })
} finally {
  Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
}
