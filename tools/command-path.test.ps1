$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\skills\notex-install\assets\agent\bridge\command-path.ps1')
$root=Join-Path ([IO.Path]::GetTempPath()) ('notex-path-'+[Guid]::NewGuid().ToString('N'))
$bin=Join-Path $root 'bridge bin'
$foreign=Join-Path $root 'another'
[void][IO.Directory]::CreateDirectory($foreign)
try {
    foreach($raw in @($null,'','%SystemRoot%;%TEMP%\test-cli','%SystemRoot%;','%SystemRoot%;;%TEMP%\test-cli')) {
        $config=[pscustomobject]@{pathAdded=$true;pathWasMissing=($null -eq $raw);pathHadSeparator=([bool]($raw -and $raw.EndsWith(';')))}
        $plan=Get-NotexPathPlan -Raw $raw -Bin $bin
        if(-not $plan.EndsWith($bin) -or (Get-NotexPathPlan -Raw $plan -Bin $bin) -cne $plan){throw 'Non-idempotent PATH addition.'}
        $restored=Get-NotexPathPlan -Raw $plan -Bin $bin -Config $config -Disable
        if($restored -cne $raw -or ($null -eq $restored) -ne ($null -eq $raw)){throw 'PATH round trip changed its original value.'}
    }
    $combined=$foreign+';'+$bin+';after'
    if((Get-NotexPathPlan -Raw $combined -Bin $bin -Config $config -Disable) -cne ($foreign+';after')){throw 'Unrelated edits lost.'}
    if((Get-NotexPathPlan -Raw $combined -Bin $bin -Config @{pathAdded=$false} -Disable) -cne $combined){throw 'User-owned path removed.'}
    [IO.File]::WriteAllText((Join-Path $foreign 'codex.exe'),'test only')
    $rejected=$false
    try { $null=Get-NotexPathPlan -Raw $foreign -Bin $bin } catch { $rejected=$_.Exception.Message.Contains('Another native Codex') }
    if(-not $rejected){throw 'Existing native CLI was shadowed.'}
} finally {
    if(Test-Path -LiteralPath (Join-Path $foreign 'codex.exe')){Remove-Item -LiteralPath (Join-Path $foreign 'codex.exe')}
    [IO.Directory]::Delete($foreign)
    [IO.Directory]::Delete($root)
}
