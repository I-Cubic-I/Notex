[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$SiteUrl)
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This pairing helper requires Windows DPAPI.' }
$projectRoot=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$localRoot=Join-Path $projectRoot '.receiver-local'
$uri=[Uri]$SiteUrl
if (-not $uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/') { throw 'Enter the HTTPS Site origin only.' }
foreach ($file in @('config.json','secrets.xml','inbox.sqlite','inbox.sqlite-wal','inbox.sqlite-shm')) {
    if (Test-Path -LiteralPath (Join-Path $localRoot $file)) { throw 'Existing or partial receiver state found. Preserve it and inspect the Site before reconnecting.' }
}
[void][IO.Directory]::CreateDirectory($localRoot)
if ((Get-Item -LiteralPath $localRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Local state must not be a linked folder.' }
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if ((Get-Acl -LiteralPath $localRoot).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { throw 'Local state must be owned by this Windows account.' }
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
$inherit=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl',$inherit,'None','Allow')))
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier('S-1-5-18')),'FullControl',$inherit,'None','Allow')))
# Persist only the DACL; no owner change or audit privilege is needed.
[IO.Directory]::SetAccessControl($localRoot,$acl)
$origin=$uri.GetLeftPart([UriPartial]::Authority)
Write-Host 'Create a Slack receiver code on your Site, not a work-PC code.'
Write-Host 'Enter credentials here only. Do not paste them into a chat.'
$code=$null;$siteToken=$null;$appToken=$null;$secrets=$null
$codePointer=[IntPtr]::Zero;$sitePointer=[IntPtr]::Zero;$appPointer=[IntPtr]::Zero
try {
    $code=Read-Host 'One-time Slack receiver pairing code' -AsSecureString
    $siteToken=Read-Host 'Existing private Site service access token' -AsSecureString
    $appToken=Read-Host 'Slack app-level token (xapp-, connections:write)' -AsSecureString
    $appPointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($appToken)
    if ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($appPointer) -notmatch '^xapp-\S+$') { throw 'Invalid Slack app token.' }
    if ($siteToken.Length -eq 0) { throw 'Private Site service access token is required.' }
    $codePointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($code)
    $sitePointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($siteToken)
    $plainCode=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($codePointer).Trim()
    if ($plainCode -notmatch '^[a-f0-9]{64}$') { throw 'Invalid pairing code format.' }
    $headers=@{'OAI-Sites-Authorization'='Bearer '+[Runtime.InteropServices.Marshal]::PtrToStringBSTR($sitePointer)}
    $body=@{code=$plainCode} | ConvertTo-Json -Compress
    try { $result=Invoke-RestMethod -Uri ($origin+'/api/relay/receiver/enroll') -Method Post -Headers $headers -ContentType 'application/json' -Body $body -MaximumRedirection 0 -TimeoutSec 25 }
    catch { throw 'Enrollment was not confirmed. Check the Site; the code may already have been consumed. No credentials were printed.' }
    if ($result.token -notmatch '^[a-f0-9]{64}$' -or $result.id -notmatch '^[a-zA-Z0-9-]{8,160}$') { throw 'Invalid pairing response. Check the Site before trying again.' }
    $secrets=[pscustomobject]@{ReceiverToken=ConvertTo-SecureString $result.token -AsPlainText -Force;SiteToken=$siteToken;SlackAppToken=$appToken}
    $secrets | Export-Clixml -LiteralPath (Join-Path $localRoot 'secrets.xml')
    $utf8=New-Object Text.UTF8Encoding($false)
    [IO.File]::WriteAllText((Join-Path $localRoot 'config.json'),(@{origin=$origin;receiverId=$result.id}|ConvertTo-Json),$utf8)
    Write-Host 'Receiver paired. Credentials are encrypted for this Windows account.'
    Write-Host 'Start receiver/scripts/Start.ps1 to connect to Slack. Run one receiver for this app.'
} finally {
    foreach ($pointer in @($codePointer,$sitePointer,$appPointer)) { if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) } }
    $body=$null;$headers=$null;$result=$null;$plainCode=$null
    if ($code) {$code.Dispose()};if ($siteToken) {$siteToken.Dispose()};if ($appToken) {$appToken.Dispose()}
    if ($secrets) {$secrets.ReceiverToken.Dispose()}
}
