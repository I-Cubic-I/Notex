[CmdletBinding()]
param([switch]$Disable,[switch]$PrepareOnly,[string]$SettingsPath=(Join-Path $env:APPDATA 'Code\User\settings.json'))
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'The VS Code bridge requires Windows.' }
$installRoot=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$bridgeRoot=Join-Path $installRoot '.bridge-local'
$launcher=Join-Path $bridgeRoot 'notex-codex.exe'
$configPath=Join-Path $bridgeRoot 'config.json'
$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
if ($Disable) {
    & $node (Join-Path $PSScriptRoot 'settings.mjs') $SettingsPath $launcher disable
    if ($LASTEXITCODE -ne 0) {throw 'Could not restore the Codex executable setting.'}
    if (Test-Path -LiteralPath $configPath) {
        $disabled=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8|ConvertFrom-Json
        $disabled|Add-Member -NotePropertyName enabled -NotePropertyValue $false -Force
        [IO.File]::WriteAllText($configPath,($disabled|ConvertTo-Json),(New-Object Text.UTF8Encoding($false)))
    }
    Write-Output 'Restart VS Code to stop using the bridge. Pairing and conversation records were retained.'
    return
}
[void][IO.Directory]::CreateDirectory($bridgeRoot)
$ancestor=$bridgeRoot
while ($ancestor) {
    if ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Bridge setup through a link is not supported.'}
    $ancestor=Split-Path -Parent $ancestor
}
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
$source=Join-Path $PSScriptRoot 'launcher.cs'
$sourceHash=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
$config=$null
$compiled=$false
if (Test-Path -LiteralPath $configPath) {$config=Get-Content -LiteralPath $configPath -Raw -Encoding UTF8|ConvertFrom-Json}
if (Test-Path -LiteralPath $launcher) {
    if (-not $config -or $config.launcherSourceHash -ne $sourceHash -or (Get-FileHash -LiteralPath $launcher -Algorithm SHA256).Hash.ToLowerInvariant() -ne $config.launcherHash) {throw 'Existing bridge launcher needs a reviewed update after closing its VS Code processes.'}
} else {
    Add-Type -TypeDefinition ([IO.File]::ReadAllText($source)) -OutputAssembly $launcher -OutputType ConsoleApplication -ReferencedAssemblies 'System.dll','System.Core.dll','System.Web.Extensions.dll','System.Security.dll'
    $compiled=$true
}
if (-not $config) {
    $random=New-Object byte[] 32
    $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
    try {$rng.GetBytes($random)}finally{$rng.Dispose()}
    $plain=[Text.Encoding]::UTF8.GetBytes(([BitConverter]::ToString($random).Replace('-','').ToLowerInvariant()))
    try {$protected=[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))}
    finally {[Array]::Clear($plain,0,$plain.Length);[Array]::Clear($random,0,$random.Length)}
    $config=[pscustomobject]@{version=1;enabled=$false;protectedToken=$protected;nodePath=$node;entryPath=(Join-Path $PSScriptRoot 'entry.mjs');launcherSourceHash=$sourceHash;launcherHash=(Get-FileHash -LiteralPath $launcher -Algorithm SHA256).Hash.ToLowerInvariant()}
    [IO.File]::WriteAllText($configPath,($config|ConvertTo-Json),(New-Object Text.UTF8Encoding($false)))
}
if ($compiled) {
    $config.launcherSourceHash=$sourceHash
    $config.launcherHash=(Get-FileHash -LiteralPath $launcher -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText($configPath,($config|ConvertTo-Json),(New-Object Text.UTF8Encoding($false)))
}
if (-not $PrepareOnly) {
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $SettingsPath))
    & $node (Join-Path $PSScriptRoot 'settings.mjs') $SettingsPath $launcher enable
    if ($LASTEXITCODE -ne 0) {throw 'Bridge files are ready but the VS Code setting needs review.'}
    $config|Add-Member -NotePropertyName enabled -NotePropertyValue $true -Force
    [IO.File]::WriteAllText($configPath,($config|ConvertTo-Json),(New-Object Text.UTF8Encoding($false)))
}
Write-Output 'Local bridge prepared. Its credential is encrypted for this Windows account.'
