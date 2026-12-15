[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$output=Join-Path $root 'outputs\notex-socket-receiver.zip'
$files=@('receiver/client.mjs','receiver/engine.mjs','receiver/journal.mjs','receiver/main.mjs','receiver/socket.mjs',
    'receiver/config.example.json','receiver/README.md','receiver/scripts/Pair.ps1','receiver/scripts/Start.ps1','relay/ingress.mjs','relay/question-protocol.mjs')
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
[void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $output))
$stream=[System.IO.File]::Open($output,[System.IO.FileMode]::Create)
$archive=New-Object System.IO.Compression.ZipArchive($stream,[System.IO.Compression.ZipArchiveMode]::Create,$false)
try { foreach ($relative in $files) { [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,(Join-Path $root $relative),$relative,[System.IO.Compression.CompressionLevel]::Optimal) } }
finally { $archive.Dispose(); $stream.Dispose() }
Write-Host "Packaged $($files.Count) source files; runtime data and credentials are excluded."
Write-Host $output
