$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this DPAPI test on Windows.' }
$projectRoot=Split-Path -Parent $PSScriptRoot
$testBase=[IO.Path]::GetFullPath((Join-Path $projectRoot '.test-work'))
$testRoot=Join-Path $testBase ('receiver-pairing-'+[guid]::NewGuid().ToString('N'))
$global:notexPairTest=@{inputs=0;requests=0;failRequest=$false}
function Read-Host {
    param($Prompt,[switch]$AsSecureString)
    if (-not $AsSecureString) { throw 'Input must be hidden.' }
    $global:notexPairTest.inputs++
    $value=switch (($global:notexPairTest.inputs-1)%3) {0 { 'a'*64 };1 {'fake-site-access'};2 {'xapp-test-only'}}
    ConvertTo-SecureString $value -AsPlainText -Force
}
function Invoke-RestMethod {
    param($Uri,$Method,$Headers,$ContentType,$Body,$MaximumRedirection,$TimeoutSec)
    $global:notexPairTest.requests++
    if ($Uri -ne 'https://relay.example.invalid/api/relay/receiver/enroll' -or $Method -ne 'Post' -or $MaximumRedirection -ne 0) { throw 'Unexpected request.' }
    if (($Body|ConvertFrom-Json).code -ne ('a'*64) -or $Headers['OAI-Sites-Authorization'] -ne 'Bearer fake-site-access') { throw 'Incorrect enrollment.' }
    if ($global:notexPairTest.failRequest) { throw 'fake-site-access upstream diagnostic must not escape' }
    return @{id='test-receiver-001';token=('b'*64)}
}
function New-PairFixture([string]$Name) {
    $caseRoot=Join-Path $testRoot $Name
    $scripts=Join-Path $caseRoot 'receiver\scripts'
    [void][IO.Directory]::CreateDirectory($scripts)
    Copy-Item -LiteralPath (Join-Path $projectRoot 'receiver\scripts\Pair.ps1') -Destination (Join-Path $scripts 'Pair.ps1')
    return $caseRoot
}
function Invoke-PairFixture([string]$Root) {
    & (Join-Path $Root 'receiver\scripts\Pair.ps1') -SiteUrl 'https://relay.example.invalid'
}
$stored=$null
try {
    $success=New-PairFixture 'success'
    Invoke-PairFixture $success
    $local=Join-Path $success '.receiver-local'
    $stored=Import-Clixml -LiteralPath (Join-Path $local 'secrets.xml')
    foreach ($key in @('ReceiverToken','SiteToken','SlackAppToken')) {
        if ($stored.$key -isnot [Security.SecureString]) { throw 'Expected encrypted credential.' }
    }
    $xml=Get-Content -LiteralPath (Join-Path $local 'secrets.xml') -Raw
    foreach ($secret in @('fake-site-access','xapp-test-only',('b'*64))) {
        if ($xml.Contains($secret)) { throw 'Plaintext credential on disk.' }
    }
    $acl=Get-Acl -LiteralPath $local
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    if (-not $acl.AreAccessRulesProtected -or $rules.Count -ne 2 -or @($rules|Where-Object {$_.IdentityReference.Value -notin @($sid,'S-1-5-18') -or $_.IsInherited -or $_.AccessControlType -ne 'Allow'}).Count) { throw 'Unexpected credential permissions.' }
    if ($global:notexPairTest.inputs -ne 3 -or $global:notexPairTest.requests -ne 1) { throw 'Unexpected pairing interaction.' }
    $rejected=$false
    try { Invoke-PairFixture $success } catch { $rejected=$_.Exception.Message.Contains('Existing or partial') }
    if (-not $rejected -or $global:notexPairTest.inputs -ne 3) { throw 'Existing registration was not protected.' }
    $partial=New-PairFixture 'partial'
    [void][IO.Directory]::CreateDirectory((Join-Path $partial '.receiver-local'))
    [IO.File]::WriteAllText((Join-Path $partial '.receiver-local\inbox.sqlite'),'test-only-sentinel')
    $rejected=$false
    try { Invoke-PairFixture $partial } catch { $rejected=$_.Exception.Message.Contains('Existing or partial') }
    if (-not $rejected -or $global:notexPairTest.inputs -ne 3) { throw 'Partial inbox was not protected.' }
    $failed=New-PairFixture 'failed'
    $global:notexPairTest.failRequest=$true
    $rejected=$false
    try { Invoke-PairFixture $failed } catch {
        $message=$_.Exception.Message
        $rejected=$message.Contains('Enrollment was not confirmed') -and -not $message.Contains('fake-site-access')
    }
    if (-not $rejected -or (Test-Path -LiteralPath (Join-Path $failed '.receiver-local\config.json'))) { throw 'Failed enrollment was not safely reported.' }
    Write-Output 'PASS: hidden input, DPAPI storage, restricted DACL, existing/partial-state guard, redacted enrollment failure.'
} finally {
    if ($stored) { foreach ($key in @('ReceiverToken','SiteToken','SlackAppToken')) { $stored.$key.Dispose() } }
    Remove-Variable -Name notexPairTest -Scope Global -ErrorAction SilentlyContinue
    # Remove only this test's freshly created tree after verifying its boundary.
    $absolute=[IO.Path]::GetFullPath($testRoot)
    if (-not $absolute.StartsWith($testBase+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe test cleanup path.' }
    if (Test-Path -LiteralPath $absolute) {
        if ((Get-Item -LiteralPath $absolute).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked test root.' }
        if (@(Get-ChildItem -LiteralPath $absolute -Recurse -Force | Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint}).Count) { throw 'Linked test entry.' }
        Remove-Item -LiteralPath $absolute -Recurse -Force
    }
}
