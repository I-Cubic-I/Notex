[CmdletBinding()]
param([switch]$Disable,[switch]$PrepareOnly,[string]$SettingsPath=(Join-Path $env:APPDATA 'Code\User\settings.json'))
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'The VS Code bridge requires Windows.' }
$shared=Join-Path $env:LOCALAPPDATA 'Prodexy'
if ((Test-Path -LiteralPath (Join-Path $shared 'active.json')) -or (Test-Path -LiteralPath (Join-Path $shared 'pending.json'))) {throw 'Manage the active bridge with Prodexy.'}
if ($Disable -and $PrepareOnly) {throw 'Choose either disable or prepare.'}
. (Join-Path $PSScriptRoot 'command-path.ps1')
$installRoot=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$bridgeRoot=Join-Path $installRoot '.bridge-local'
$bin=Join-Path $bridgeRoot 'bin'
$launcher=Join-Path $bin 'codex.exe'
$legacy=Join-Path $bridgeRoot 'notex-codex.exe'
$configPath=Join-Path $bridgeRoot 'config.json'
$settingsHelper=Join-Path $PSScriptRoot 'settings.mjs'
$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
$ancestor=$bin
while ($ancestor) {
    if ((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Bridge setup through a link is not supported.'}
    $ancestor=Split-Path -Parent $ancestor
}
foreach($file in @($configPath,$launcher,$legacy,$SettingsPath)) {
    if ((Test-Path -LiteralPath $file) -and ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Linked bridge files or settings are not supported.'}
}
$oldConfig=$null
$config=$null
if (Test-Path -LiteralPath $configPath) {
    $oldConfig=[IO.File]::ReadAllText($configPath)
    $config=$oldConfig|ConvertFrom-Json
    if ($config.version -ne 1 -or -not $config.protectedToken -or $config.entryPath -ne (Join-Path $PSScriptRoot 'entry.mjs')) {throw 'Check the existing bridge installation before changing it.'}
}
if ($Disable -and (-not $config -or -not $config.enabled)) {Write-Output 'The bridge is already disabled.';return}
$previous='--none'
if ($config -and $config.launcherHash -and (Test-Path -LiteralPath $legacy)) {
    if ((Get-FileHash -LiteralPath $legacy).Hash -ne $config.launcherHash) {throw 'Legacy launcher verification failed.'}
    $previous=$legacy
}
if (-not $PrepareOnly) {
    $before=Get-NotexPathState
    $after=Get-NotexPathPlan -Raw $before.raw -MachinePath ([Environment]::GetEnvironmentVariable('Path','Machine')) -Bin $bin -Config $config -Disable:$Disable
    $changed=($before.raw -cne $after -or ($null -eq $before.raw) -ne ($null -eq $after))
    if (-not $Disable) {
        $initial=& $node $settingsHelper $SettingsPath codex check $previous
        if($LASTEXITCODE -ne 0){throw 'Review the VS Code settings. Nothing was changed.'}
    }
}
function Save-NotexConfig([string]$Text) {
    $tmp=$configPath+'.'+[Guid]::NewGuid().ToString('N')+'.tmp'
    [IO.File]::WriteAllText($tmp,$Text,[Text.UTF8Encoding]::new($false))
    if(Test-Path -LiteralPath $configPath){[IO.File]::Replace($tmp,$configPath,[System.Management.Automation.Language.NullString]::Value)}
    else{[IO.File]::Move($tmp,$configPath)}
}
if (-not $Disable) {
    [void][IO.Directory]::CreateDirectory($bridgeRoot)
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
    if ((Get-Acl -LiteralPath $bridgeRoot).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {throw 'Bridge state must belong to this Windows account.'}
    $acl=New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true,$false)
    $inherit=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
    foreach ($principal in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))) {
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($principal,'FullControl',$inherit,'None','Allow')))
    }
    [IO.Directory]::SetAccessControl($bridgeRoot,$acl)
    Add-Type -AssemblyName System.Security
    [void][IO.Directory]::CreateDirectory($bin)
    if(@(Get-ChildItem -LiteralPath $bin -Force | Where-Object {$_.Name -ne 'codex.exe'}).Count){throw 'Notex command directory is not empty. Review it before adding it to Path.'}
    $source=Join-Path $PSScriptRoot 'launcher.cs'
    $sourceHash=(Get-FileHash -LiteralPath $source).Hash.ToLowerInvariant()
    if (Test-Path -LiteralPath $launcher) {
        if (-not $config -or $config.commandSourceHash -ne $sourceHash -or (Get-FileHash -LiteralPath $launcher).Hash -ne $config.commandHash) {throw 'Existing command launcher needs a reviewed update.'}
    } else {
        Add-Type -TypeDefinition ([IO.File]::ReadAllText($source)) -OutputAssembly $launcher -OutputType ConsoleApplication -ReferencedAssemblies 'System.dll','System.Core.dll','System.Web.Extensions.dll','System.Security.dll'
    }
    if (-not $config) {
        $random=New-Object byte[] 32
        $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
        try {$rng.GetBytes($random)}finally{$rng.Dispose()}
        $plain=[Text.Encoding]::UTF8.GetBytes(([BitConverter]::ToString($random).Replace('-','').ToLowerInvariant()))
        try {$protected=[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))}
        finally {[Array]::Clear($plain,0,$plain.Length);[Array]::Clear($random,0,$random.Length)}
        $config=[pscustomobject]@{version=1;enabled=$false;protectedToken=$protected;nodePath=$node;entryPath=(Join-Path $PSScriptRoot 'entry.mjs')}
    }
    $config.nodePath=$node
    $config|Add-Member -NotePropertyName commandSourceHash -NotePropertyValue $sourceHash -Force
    $config|Add-Member -NotePropertyName commandHash -NotePropertyValue (Get-FileHash -LiteralPath $launcher).Hash.ToLowerInvariant() -Force
    Save-NotexConfig ($config|ConvertTo-Json)
    if ($PrepareOnly) {Write-Output 'Launcher prepared. User PATH and VS Code settings unchanged.';return}
    if (-not $config.enabled -or -not $config.previousCommand) {
        $config|Add-Member -NotePropertyName previousCommand -NotePropertyValue $initial -Force
    }
    if ($changed) {
        $config|Add-Member -NotePropertyName pathAdded -NotePropertyValue $true -Force
        $config|Add-Member -NotePropertyName pathHadSeparator -NotePropertyValue ([bool]($before.raw -and $before.raw.EndsWith(';'))) -Force
        $config|Add-Member -NotePropertyName pathWasMissing -NotePropertyValue ($null -eq $before.raw) -Force
    }
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $SettingsPath))
}
$rollback=[IO.File]::ReadAllText($configPath)
$config.enabled=(-not $Disable)
if ($Disable) {$config|Add-Member -NotePropertyName pathAdded -NotePropertyValue $false -Force}
$mode=if($Disable){'disable'}else{'enable'}
$restore=if($config.previousCommand -eq 'codex'){'codex'}else{'default'}
$managed=if($Disable -and -not $config.previousCommand){$legacy}else{'codex'}
$written=$false
try {
    Save-NotexConfig ($config|ConvertTo-Json)
    if($changed){Set-NotexPathState $before $after;$written=$true}
    & $node $settingsHelper $SettingsPath $managed $mode $previous $restore
    if ($LASTEXITCODE -ne 0) {throw 'VS Code settings change failed.'}
} catch {
    Save-NotexConfig $rollback
    if ($written) {Set-NotexPathState ([pscustomobject]@{raw=$after;kind=$before.kind}) $before.raw}
    throw
}
if ($changed) {Notify-NotexPathChange}
Write-Output 'Close all VS Code windows after active work finishes, reopen VS Code from the desktop, then run Doctor. Pairing and journals were preserved.'
