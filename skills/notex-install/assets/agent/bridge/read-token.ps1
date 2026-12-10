param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$config=Get-Content -LiteralPath (Join-Path $Root 'config.json') -Raw -Encoding UTF8|ConvertFrom-Json
$bytes=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($config.protectedToken),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
try { [Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes)) }
finally { [Array]::Clear($bytes,0,$bytes.Length) }
