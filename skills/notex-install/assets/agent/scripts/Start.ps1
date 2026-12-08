[CmdletBinding()]
param([switch]$Cli, [Parameter(ValueFromRemainingArguments=$true)][string[]]$CliArguments)
$ErrorActionPreference = 'Stop'
$agentRoot = Split-Path -Parent $PSScriptRoot
$projectRoot = Split-Path -Parent $agentRoot
$secretsPath = Join-Path $projectRoot '.agent-local\secrets.xml'
if (-not (Test-Path -LiteralPath $secretsPath)) { throw 'Pair this PC first with Pair.ps1.' }
$secrets = Import-Clixml -LiteralPath $secretsPath
if ($secrets.DeviceToken -isnot [System.Security.SecureString]) { throw 'Invalid encrypted device credentials.' }
$previousToken=$env:NOTEX_RELAY_DEVICE_TOKEN; $previousSiteToken=$env:NOTEX_RELAY_SITE_ACCESS_TOKEN
$pointer=[IntPtr]::Zero; $sitePointer=[IntPtr]::Zero
try {
    $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secrets.DeviceToken)
    $env:NOTEX_RELAY_DEVICE_TOKEN=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    if ($secrets.SiteToken -is [System.Security.SecureString]) {
        $sitePointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secrets.SiteToken)
        $env:NOTEX_RELAY_SITE_ACCESS_TOKEN=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($sitePointer)
    } else { $env:NOTEX_RELAY_SITE_ACCESS_TOKEN=$null }
    if ($Cli) { & node.exe (Join-Path $agentRoot 'cli.mjs') @CliArguments }
    else { & node.exe (Join-Path $agentRoot 'main.mjs') }
    if ($LASTEXITCODE -ne 0) { throw 'Notex Relay agent exited with an error.' }
} finally {
    $env:NOTEX_RELAY_DEVICE_TOKEN=$previousToken; $env:NOTEX_RELAY_SITE_ACCESS_TOKEN=$previousSiteToken
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    if ($sitePointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($sitePointer) }
    $secrets.DeviceToken.Dispose()
    if ($secrets.SiteToken -is [System.Security.SecureString]) { $secrets.SiteToken.Dispose() }
}
