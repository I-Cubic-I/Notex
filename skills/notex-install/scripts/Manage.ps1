[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidateSet('Status','Start','Doctor','Bridge','BridgeDisable','Prodexy','Repair','List','Watch','Once','Mute','Off','Attach')][string]$Action,
    [string]$InstallRoot=(Join-Path $env:LOCALAPPDATA 'NotexRelay'),
    [string]$ConversationId=$env:CODEX_THREAD_ID,
    [string]$ProdexyPackage,
    [string]$Title,
    [string]$FilePath,
    [string]$TurnId
)
$ErrorActionPreference='Stop'
$InstallRoot=[IO.Path]::GetFullPath($InstallRoot)
$agentRoot=Join-Path $InstallRoot 'agent'
$localRoot=Join-Path $InstallRoot '.agent-local'
$configPath=Join-Path $localRoot 'config.json'
$lockPath=Join-Path $localRoot 'agent.lock'
$installed=Test-Path -LiteralPath (Join-Path $agentRoot 'main.mjs')
$paired=(Test-Path -LiteralPath $configPath) -and (Test-Path -LiteralPath (Join-Path $localRoot 'secrets.xml'))
function Get-AgentState {
    if (-not (Test-Path -LiteralPath $lockPath)) { return 'stopped' }
    try {
        $lock=Get-Content -LiteralPath $lockPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $config=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($lock.deviceId -ne $config.deviceId -or $lock.pid -isnot [int] -or $lock.pid -le 0) { return 'unverified_lock' }
        $process=Get-Process -Id $lock.pid -ErrorAction SilentlyContinue
        if (-not $process) { return 'stale_lock' }
        if ($process.ProcessName -ne 'node') { return 'unverified_lock' }
        if (-not $lock.processStartedAt) { return 'unverified_lock' }
        $expectedStart=([DateTime]'1970-01-01T00:00:00Z').ToUniversalTime().AddMilliseconds($lock.processStartedAt)
        if ([Math]::Abs(($process.StartTime.ToUniversalTime()-$expectedStart).TotalSeconds) -gt 2) { return 'unverified_lock' }
        return 'running'
    } catch { return 'unverified_lock' }
}
if ($Action -eq 'Status') {
    [pscustomobject]@{installed=$installed;paired=$paired;agent=(Get-AgentState);installRoot=$InstallRoot} | ConvertTo-Json -Compress
    return
}
if (-not $installed) { throw 'Install the Notex Relay agent first.' }
if ($Action -eq 'Prodexy') {
    if (-not $paired -or (Get-AgentState) -ne 'stopped') {throw 'Pair this PC and stop the agent before enrollment.'}
    if (-not $ProdexyPackage) {throw 'Supply the trusted unpacked Prodexy Windows package.'}
    $package=(Resolve-Path -LiteralPath $ProdexyPackage).Path
    & (Join-Path $PSScriptRoot 'Install.ps1') -InstallRoot $InstallRoot | Out-Null
    & node.exe (Join-Path $agentRoot 'prodexy-setup.mjs') $package
    if ($LASTEXITCODE -ne 0) {throw 'Could not enroll this PC in Prodexy.'}
    return
}
if ($Action -in @('Bridge','BridgeDisable')) {
    $options=@{}
    if ($Action -eq 'BridgeDisable') {$options.Disable=$true}
    & (Join-Path $agentRoot 'bridge\setup.ps1') @options
    return
}
if ($Action -eq 'Doctor') { & node.exe (Join-Path $agentRoot 'cli.mjs') doctor; if ($LASTEXITCODE -ne 0) { throw 'Codex IPC diagnosis failed. Check compatibility and the open local conversation.' }; return }
if (-not $paired) { throw 'Pair this PC using the secure Connect.ps1 window first.' }
function Start-NotexAgent {
    $state=Get-AgentState
    if ($state -eq 'running') { Write-Output 'Notex Relay agent is already running.'; return }
    if ($state -ne 'stopped') { throw 'An agent lock needs review. Do not delete its journal or start a second instance.' }
    $start=Join-Path $agentRoot 'scripts\Start.ps1'
    # Shell execution detaches the window and avoids retaining the Codex tool's
    # output pipe handles for the lifetime of the background process.
    $launcher=Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',('"'+$start+'"')) -WindowStyle Hidden -PassThru
    [pscustomobject]@{pid=$launcher.Id;startedAt=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $localRoot 'launcher.json') -Encoding UTF8
    for ($attempt=0;$attempt -lt 20;$attempt++) { Start-Sleep -Milliseconds 250; if ((Get-AgentState) -eq 'running') { Write-Output 'Notex Relay agent started. Slack delivery is not yet verified.'; return }; $launcher.Refresh(); if ($launcher.HasExited) { break } }
    throw 'Agent startup was not confirmed. Inspect its local status; do not launch another copy.'
}
if ($Action -eq 'Start') { Start-NotexAgent; return }
if ($Action -eq 'List') { & node.exe (Join-Path $agentRoot 'cli.mjs') list $ConversationId; if ($LASTEXITCODE -ne 0) { throw 'Could not read local registrations.' }; return }
if ($ConversationId -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_-]{7,159}$') { throw 'Use the parent CODEX_THREAD_ID or a conversation ID explicitly provided by the user.' }
$cliArgs=@($Action.ToLowerInvariant(),$ConversationId)
if ($Action -eq 'Attach') {
    if (-not $FilePath) { throw 'Attach requires -FilePath.' }
    $cliArgs+=@([IO.Path]::GetFullPath($FilePath))
    if ($TurnId) { $cliArgs+=@('--turn',$TurnId) }
} elseif ($Title) { $cliArgs+=@($Title) }
& (Join-Path $agentRoot 'scripts\Start.ps1') -Cli @cliArgs
if ($Action -in @('Watch','Once')) { Start-NotexAgent }
