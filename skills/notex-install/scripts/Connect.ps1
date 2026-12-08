[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$SiteUrl,[string]$InstallRoot=(Join-Path $env:LOCALAPPDATA 'NotexRelay'))
$ErrorActionPreference='Stop'
try {
    $pair=Join-Path $InstallRoot 'agent\scripts\Pair.ps1'
    if (-not (Test-Path -LiteralPath $pair)) { throw 'Install the agent first.' }
    & $pair -SiteUrl $SiteUrl
    & (Join-Path $PSScriptRoot 'Manage.ps1') -Action Start -InstallRoot $InstallRoot
    Write-Host 'PC paired. Use $notex for one completion or $notex-connect for ongoing conversation notifications.'
} catch { Write-Host ('Connection did not finish: '+$_.Exception.Message) -ForegroundColor Yellow }
finally { [void](Read-Host 'Press Enter to close this setup window') }
