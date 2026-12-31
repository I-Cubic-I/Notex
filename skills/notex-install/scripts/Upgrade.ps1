[CmdletBinding()]
param([string]$InstallRoot=(Join-Path $env:LOCALAPPDATA 'NotexRelay'),[string]$PreviousManifest,[switch]$RestorePrevious)
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') {throw 'Windows is required.'}
$root=[IO.Path]::GetFullPath($InstallRoot)
$skill=Split-Path -Parent $PSScriptRoot
$agent=Join-Path $root 'agent'
$previous=Join-Path $root 'agent-before-prodexy'
$prepared=Join-Path $root 'agent-with-prodexy'
$oldList=Join-Path $skill 'previous\runtime-files.json'
if ($PreviousManifest) {$oldList=(Resolve-Path -LiteralPath $PreviousManifest).Path}
$newList=Join-Path $skill 'runtime-files.json'
function Assert-NotexRuntime([string]$Directory,[string]$Manifest) {
    $item=Get-Item -LiteralPath $Directory -Force
    while ($item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Agent paths must not contain links.'}
        $item=$item.Parent
    }
    $list=Get-Content -LiteralPath $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($list.version -ne 1 -or @($list.files).Count -lt 10) {throw 'Invalid previous manifest.'}
    $seen=@{}
    foreach ($entry in $list.files) {
        if ($entry.path -notmatch '^[a-z0-9][a-z0-9.-]*(?:/[a-z0-9][a-z0-9.-]*)*\.(mjs|ps1|json|md|cs)$' -or $seen.ContainsKey($entry.path) -or $entry.sha256 -notmatch '^[a-f0-9]{64}$') {throw 'Invalid runtime manifest entry.'}
        $seen[$entry.path]=$true
    }
    if (-not $seen.ContainsKey('main.mjs') -or -not $seen.ContainsKey('bridge/entry.mjs')) {throw 'Expected a Notex work PC manifest.'}
    $entries=@(Get-ChildItem -LiteralPath $Directory -Recurse -Force)
    if (@($entries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count -or
        @($entries | Where-Object { -not $_.PSIsContainer }).Count -ne $list.files.Count) {throw 'Review the existing installation before upgrading.'}
    foreach ($entry in $list.files) {
        $path=Join-Path $Directory $entry.path
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $entry.sha256) {throw 'Unexpected agent version or local changes. Nothing was replaced.'}
    }
}
if (Test-Path -LiteralPath (Join-Path $root '.agent-local\agent.lock')) {throw 'Stop the PC agent and review its lock before updating.'}
if ((Test-Path -LiteralPath (Join-Path $root '.bridge-local\config.json')) -and (Get-Process -Name Code -ErrorAction SilentlyContinue)) {throw 'Finish work and exit VS Code before updating.'}
if ($RestorePrevious) {
    $shared=Join-Path $env:LOCALAPPDATA 'Prodexy'
    if ((Test-Path -LiteralPath (Join-Path $shared 'active.json')) -or (Test-Path -LiteralPath (Join-Path $shared 'pending.json'))) {throw 'Roll back the shared installation first.'}
    Assert-NotexRuntime $agent $newList
    Assert-NotexRuntime $previous $oldList
    $backup=$prepared
    $replacement=$previous
} else {
    Assert-NotexRuntime $agent $oldList
    if (-not (Test-Path -LiteralPath $prepared)) {
        $stage=Join-Path $root ('upgrade-'+[Guid]::NewGuid().ToString('N'))
        & (Join-Path $PSScriptRoot 'Install.ps1') -InstallRoot $stage | Out-Null
        Assert-NotexRuntime (Join-Path $stage 'agent') $newList
        [IO.Directory]::Move((Join-Path $stage 'agent'),$prepared)
        [IO.Directory]::Delete($stage,$false)
    }
    Assert-NotexRuntime $prepared $newList
    $config=Join-Path $root '.bridge-local\config.json'
    if (Test-Path -LiteralPath $config) {
        $legacy=Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($legacy.enabled -and ($legacy.commandSourceHash -ne (Get-FileHash -LiteralPath (Join-Path $prepared 'bridge\launcher.cs')).Hash)) {throw 'The managed launcher source differs. Review the legacy bridge before upgrading.'}
    }
    $backup=$previous
    $replacement=$prepared
}
if (Test-Path -LiteralPath $backup) {throw 'Backup already exists. Review the previous update.'}
if (Test-Path -LiteralPath (Join-Path $root '.agent-local\agent.lock')) {throw 'PC agent is running.'}
[IO.Directory]::Move($agent,$backup)
try {[IO.Directory]::Move($replacement,$agent)}
catch {[IO.Directory]::Move($backup,$agent);throw}
Write-Output 'Agent changed. Previous files were retained. The local pairing, registrations, journal and bridge settings were preserved.'
