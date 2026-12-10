[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$SiteUrl)
$ErrorActionPreference='Stop'
$agentRoot=Split-Path -Parent $PSScriptRoot
$localRoot=Join-Path (Split-Path -Parent $agentRoot) '.agent-local'
$uri=[Uri]$SiteUrl
if (-not $uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/') { throw 'Enter the HTTPS Site origin only.' }
foreach ($file in @('config.json','secrets.xml','journal.json','sessions.json')) { if (Test-Path -LiteralPath (Join-Path $localRoot $file)) { throw 'Existing pairing or partial state found. Preserve it and inspect the Site before reconnecting.' } }
$origin=$uri.GetLeftPart([UriPartial]::Authority)
[void][IO.Directory]::CreateDirectory($localRoot)
if ((Get-Item -LiteralPath $localRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Local state must not be a linked folder.' }
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if ((Get-Acl -LiteralPath $localRoot).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { throw 'Local state must be owned by this Windows account.' }
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
$inherit=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl',$inherit,'None','Allow')))
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier('S-1-5-18')),'FullControl',$inherit,'None','Allow')))
# Persist only the changed access rules. Set-Acl can request audit privileges;
# changing the existing owner is unnecessary and can require elevation too.
[IO.Directory]::SetAccessControl($localRoot,$acl)
Write-Host ('Sign in to '+$origin+' and create a code under Work PCs / New PC, not Slack receiver.')
Write-Host 'Enter credentials here only. They are not sent to the Codex conversation.'
$code=$null;$siteToken=$null;$secrets=$null;$codePointer=[IntPtr]::Zero;$sitePointer=[IntPtr]::Zero
try {
    $code=Read-Host 'One-time work-PC pairing code' -AsSecureString
    $siteToken=Read-Host 'Existing Site service access token' -AsSecureString
    if ($siteToken.Length -eq 0) { throw 'The private Site requires its service access token.' }
    $codePointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($code)
    $sitePointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($siteToken)
    $plainCode=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($codePointer).Trim()
    if ($plainCode -notmatch '^[a-f0-9]{64}$') { throw 'Invalid pairing code format.' }
    $headers=@{'OAI-Sites-Authorization'='Bearer '+[Runtime.InteropServices.Marshal]::PtrToStringBSTR($sitePointer)}
    $body=@{code=$plainCode} | ConvertTo-Json -Compress
    try { $result=Invoke-RestMethod -Uri ($origin+'/api/relay/device/enroll') -Method Post -Headers $headers -ContentType 'application/json' -Body $body -MaximumRedirection 0 -TimeoutSec 25 }
    catch { throw 'Enrollment was not confirmed. Check the Site; the code may already have been consumed. No credentials were printed.' }
    if ($result.token -notmatch '^[a-f0-9]{64}$' -or $result.id -notmatch '^[a-zA-Z0-9-]{8,160}$') { throw 'Enrollment returned an invalid response. Check the Site before trying again.' }
    $secrets=[pscustomobject]@{DeviceToken=ConvertTo-SecureString $result.token -AsPlainText -Force;SiteToken=$siteToken}
    $secrets | Export-Clixml -LiteralPath (Join-Path $localRoot 'secrets.xml')
    $utf8=New-Object Text.UTF8Encoding($false)
    [IO.File]::WriteAllText((Join-Path $localRoot 'journal.json'),(@{version=1;deviceId=$result.id;jobs=@{};watches=@{}}|ConvertTo-Json -Depth 4),$utf8)
    [IO.File]::WriteAllText((Join-Path $localRoot 'sessions.json'),'[]',$utf8)
    [IO.File]::WriteAllText((Join-Path $localRoot 'config.json'),(@{origin=$origin;deviceId=$result.id}|ConvertTo-Json),$utf8)
    Write-Host 'PC paired. Credentials are encrypted for this Windows account. No conversation was registered.'
} finally {
    foreach ($pointer in @($codePointer,$sitePointer)) { if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) } }
    $body=$null;$headers=$null;$result=$null;$plainCode=$null
    if ($code) {$code.Dispose()};if ($siteToken) {$siteToken.Dispose()};if ($secrets) {$secrets.DeviceToken.Dispose()}
}
