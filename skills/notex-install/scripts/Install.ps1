[CmdletBinding()]
param([string]$InstallRoot=(Join-Path $env:LOCALAPPDATA 'NotexRelay'))
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows is required.' }
$node=Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
$version=& $node.Source --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 24) { throw 'Install Node.js 24 or newer first.' }
$skillRoot=Split-Path -Parent $PSScriptRoot
$sourceRoot=[IO.Path]::GetFullPath((Join-Path $skillRoot 'assets\agent'))
$targetRoot=[IO.Path]::GetFullPath($InstallRoot)
$targetAgent=Join-Path $targetRoot 'agent'
$manifest=Get-Content -LiteralPath (Join-Path $skillRoot 'runtime-files.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.version -ne 1 -or @($manifest.files).Count -lt 10) { throw 'Invalid runtime manifest.' }
$seen=@{}
foreach ($entry in $manifest.files) {
    if ($entry.path -notmatch '^[a-z0-9][a-z0-9.-]*(?:/[a-z0-9][a-z0-9.-]*)*\.(mjs|ps1|json|md|cs)$' -or $seen.ContainsKey($entry.path) -or $entry.sha256 -notmatch '^[a-f0-9]{64}$') { throw 'Invalid runtime file entry.' }
    $seen[$entry.path]=$true
    $source=Join-Path $sourceRoot $entry.path
    $item=Get-Item -LiteralPath $source -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Runtime file must be a regular file.' }
    $sourceParent=$item.Directory
    while ($sourceParent.FullName.Length -ge $sourceRoot.Length) {
        if ($sourceParent.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Runtime links are not supported.' }
        $sourceParent=$sourceParent.Parent
    }
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256) { throw 'Runtime checksum mismatch. Download the complete trusted release again.' }
}
# A default client install is separate from the source checkout and existing runtimes.
if ($targetRoot.Equals($sourceRoot,[StringComparison]::OrdinalIgnoreCase) -or $targetRoot.StartsWith($sourceRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Choose an installation folder outside the bundled runtime.' }
$ancestor=$targetRoot
while ($ancestor) {
    if (Test-Path -LiteralPath $ancestor) { if ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installation through a link is not supported.' } }
    $ancestor=Split-Path -Parent $ancestor
}
if (Test-Path -LiteralPath $targetAgent) {
    $actual=@(Get-ChildItem -LiteralPath $targetAgent -Recurse -File -Force)
    if (@(Get-ChildItem -LiteralPath $targetAgent -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) {throw 'Installed runtime links are not supported.'}
    if ($actual.Count -ne @($manifest.files).Count) { throw 'An existing different installation needs a reviewed update. Nothing was replaced.' }
    foreach ($entry in $manifest.files) {
        $existing=Join-Path $targetAgent $entry.path
        if (-not (Test-Path -LiteralPath $existing) -or (Get-FileHash -LiteralPath $existing -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256) { throw 'An existing different installation needs a reviewed update. Nothing was replaced.' }
    }
    Write-Output 'This agent version is already installed; pairing and journal were preserved.'
    exit 0
}
[void][IO.Directory]::CreateDirectory($targetRoot)
foreach ($entry in $manifest.files) {
    $destination=Join-Path $targetAgent $entry.path
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $destination))
    Copy-Item -LiteralPath (Join-Path $sourceRoot $entry.path) -Destination $destination -ErrorAction Stop
}
Write-Output ('Installed Notex Relay agent: '+$targetAgent)
Write-Output 'Next: pair this PC in the secure Connect.ps1 window. No conversation was registered.'
