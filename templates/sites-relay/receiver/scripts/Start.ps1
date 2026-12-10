[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$receiverRoot=Split-Path -Parent $PSScriptRoot
$localRoot=Join-Path (Split-Path -Parent $receiverRoot) '.receiver-local'
$secrets=Import-Clixml -LiteralPath (Join-Path $localRoot 'secrets.xml')
$node=Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
$version=& $node.Source --version
if ($version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 24) { throw 'Node.js 24 or newer is required.' }
$mapping=@{ReceiverToken='NOTEX_RECEIVER_TOKEN';SiteToken='NOTEX_RELAY_SITE_ACCESS_TOKEN';SlackAppToken='SLACK_APP_TOKEN'}
$pointers=@();$child=$null;$started=$false;$exitCode=1
$startInfo=New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName=$node.Source
$startInfo.Arguments='main.mjs'
$startInfo.WorkingDirectory=$receiverRoot
$startInfo.UseShellExecute=$false
$startInfo.CreateNoWindow=$true
try {
    foreach ($key in $mapping.Keys) {
        if ($secrets.$key -isnot [System.Security.SecureString]) { throw 'Invalid receiver credentials. Pair using this Windows account.' }
        $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secrets.$key);$pointers+=$pointer
        $startInfo.EnvironmentVariables[$mapping[$key]]=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    }
    $startInfo.EnvironmentVariables['NOTEX_RECEIVER_DATA_DIR']=$localRoot
    $child=New-Object System.Diagnostics.Process
    $child.StartInfo=$startInfo
    $started=$child.Start()
    if (-not $started) { throw 'Could not start the receiver.' }
    while (-not $child.WaitForExit(250)) { }
    $exitCode=$child.ExitCode
} finally {
    foreach ($name in $mapping.Values) { $startInfo.EnvironmentVariables.Remove($name) }
    foreach ($pointer in $pointers) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    foreach ($key in $mapping.Keys) { if ($secrets.$key -is [System.Security.SecureString]) { $secrets.$key.Dispose() } }
    if ($child) { try { if ($started -and -not $child.HasExited -and -not $child.WaitForExit(3000)) { $child.Kill() } } finally { $child.Dispose() } }
}
if ($exitCode -ne 0) { throw 'Receiver exited with an error. Pending events remain in the local inbox.' }
