# Preserve the raw registry value, including %VARIABLES%, order and type.
function Get-NotexPathState {
    $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
    try {
        $raw=$key.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $kind=if ($null -eq $raw) {'ExpandString'} else {[string]$key.GetValueKind('Path')}
        if ($kind -notin @('String','ExpandString')) { throw 'Unsupported user Path registry type.' }
        return [pscustomobject]@{raw=$raw;kind=$kind}
    } finally { $key.Dispose() }
}

function Get-NotexPathPlan([AllowNull()]$Raw,[string]$Bin,[switch]$Disable,$Config,[string]$MachinePath) {
    if ($Bin -match '[;%"]' -or -not [IO.Path]::IsPathRooted($Bin)) { throw 'Unsupported installation path for a command directory.' }
    $parts=@(([string]$Raw).Split(';'))
    $indices=@(for($i=0;$i -lt $parts.Count;$i++){
        if ([Environment]::ExpandEnvironmentVariables($parts[$i].Trim().Trim('"')).TrimEnd('\') -eq $Bin) { $i }
    })
    if ($Disable) {
        if (-not $Config.pathAdded -or -not $indices.Count) { return $Raw }
        if ($indices.Count -ne 1 -or $parts[$indices[0]] -cne $Bin) { throw 'The managed Notex Path entry was edited. Review it before disabling.' }
        $i=$indices[0]
        if ($i -eq $parts.Count-1 -and $Config.pathHadSeparator) { $parts[$i]=''; return ($parts -join ';') }
        if ($parts.Count -eq 1 -and $Config.pathWasMissing) { return $null }
        $kept=@(for($j=0;$j -lt $parts.Count;$j++){if($j -ne $i){$parts[$j]}})
        return ($kept -join ';')
    }
    if ($indices.Count -gt 1) { throw 'Duplicate Notex Path entries require review.' }
    $all=([string]$MachinePath+';'+[string]$Raw).Split(';')
    foreach ($item in $all) {
        $dir=[Environment]::ExpandEnvironmentVariables($item.Trim().Trim('"')).TrimEnd('\')
        if (-not $dir) { continue }
        if ($dir -eq $Bin) { break }
        if (-not [IO.Path]::IsPathRooted($dir)) { continue }
        foreach($name in @('codex.exe','codex.com')) {
            if ([IO.File]::Exists([IO.Path]::Combine($dir,$name))) {
                throw 'Another native Codex command precedes Notex on PATH. Nothing was overridden. Review that installation first.'
            }
        }
    }
    if ($indices.Count) { return $Raw }
    $result=if(-not $Raw -or $Raw.EndsWith(';')){[string]$Raw+$Bin}else{$Raw+';'+$Bin}
    if ($result.Length -gt 32766) {throw 'User Path is too long.'}
    return $result
}

function Set-NotexPathState($Before,$After) {
    if (($null -eq $Before.raw) -eq ($null -eq $After) -and $Before.raw -ceq $After) {return}
    $current=Get-NotexPathState
    if ($current.kind -ne $Before.kind -or $current.raw -cne $Before.raw -or ($null -eq $current.raw) -ne ($null -eq $Before.raw)) {throw 'User Path changed during setup. Retry.'}
    $key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)
    try {
        if ($null -eq $After) { $key.DeleteValue('Path',$false) }
        else { $key.SetValue('Path',$After,[Microsoft.Win32.RegistryValueKind]$Before.kind) }
    } finally { $key.Dispose() }
}

function Notify-NotexPathChange {
    try {
        if (-not ('Notex.EnvironmentNotice' -as [type])) {
            Add-Type -Namespace Notex -Name EnvironmentNotice -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr target, uint message, System.IntPtr wParam, string lParam, uint flags, uint timeout, out System.IntPtr result);'
        }
        $result=[IntPtr]::Zero
        [void][Notex.EnvironmentNotice]::SendMessageTimeout([IntPtr]65535,26,[IntPtr]::Zero,'Environment',2,1000,[ref]$result)
    } catch { Write-Warning 'Sign out and back in if newly opened VS Code windows still have the previous PATH.' }
}
