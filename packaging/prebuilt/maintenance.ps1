param(
    [ValidateSet('Help', 'Stage', 'Update', 'Activate', 'Rollback', 'Clean')]
    [string] $Action = 'Help',
    [string] $Revision
)

$ErrorActionPreference = 'Stop'
if ($Action -eq 'Help') {
    [pscustomobject] @{
        install = '.\maintenance.ps1 -Action Stage'
        update = '.\maintenance.ps1 -Action Update'
        activate = '.\maintenance.ps1 -Action Activate'
        rollback = '.\maintenance.ps1 -Action Rollback -Revision FULL_REVISION'
        restorePreviousEntry = '.\maintenance.ps1 -Action Rollback'
        clean = '.\maintenance.ps1 -Action Clean'
        programRoot = '%LOCALAPPDATA%\acm-program'
        shortEntry = '%USERPROFILE%\.local\bin\acm.exe'
        shortEntryState = @('acm.exe.before-acm-program.bak', 'acm.exe.acm-program.json')
    } | ConvertTo-Json
    return
}

$installer = Join-Path $PSScriptRoot 'install.cmd'
$program = Join-Path $env:LOCALAPPDATA 'acm-program'
$candidate = Join-Path $program 'bin\acm.exe'
$short = Join-Path $env:USERPROFILE '.local\bin\acm.exe'
$backup = "$short.before-acm-program.bak"
$record = "$short.acm-program.json"
$entryLock = "$short.acm-program.lock"
$written = [Collections.Generic.List[string]]::new()
$removed = [Collections.Generic.List[string]]::new()

function Hash($File) { (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash }

function Invoke-Installer([string[]] $Options) {
    $result = & $installer @Options
    if ($LASTEXITCODE -ne 0) { throw "Package installer failed: $($Options -join ' ')" }
    ($result -join "`n") | ConvertFrom-Json
}

function Restore-ShortEntry {
    if (!(Test-Path -LiteralPath $record)) {
        if (Test-Path -LiteralPath $backup) { throw "An entry recovery is pending: $backup" }
        return
    }
    $state = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json
    if ((Hash $short) -ne $state.packageSha256 -or (Hash $backup) -ne $state.previousSha256) {
        throw 'The short entry or its preserved previous executable changed.'
    }
    $stage = "$short.restore-$([Guid]::NewGuid()).tmp"
    try {
        Copy-Item -LiteralPath $backup -Destination $stage
        [IO.File]::Replace($stage, $short, $null)
        $written.Add($short)
        Remove-Item -LiteralPath $record, $backup
        $removed.AddRange([string[]] @($record, $backup))
    } finally {
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage }
    }
}

$receipt = $null
$locked = $false
try {
    if ($Action -in 'Activate', 'Clean' -or ($Action -eq 'Rollback' -and !$Revision)) {
        New-Item -ItemType Directory -Path $entryLock | Out-Null
        $locked = $true
    }
    switch ($Action) {
        'Stage' { $receipt = Invoke-Installer @('install') }
        'Update' { $receipt = Invoke-Installer @('update') }
        'Activate' {
            $manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'program\release.json') -Raw | ConvertFrom-Json
            if ((Get-Content -LiteralPath (Join-Path $program 'current') -Raw).Trim() -ne $manifest.revision -or
                (Hash $candidate) -ne (Hash (Join-Path $PSScriptRoot 'acm.exe'))) {
                throw 'The matching reviewed package must be staged before activation.'
            }
            if ((Get-Command acm.exe -ErrorAction Stop).Source -ne $short -or
                (Test-Path -LiteralPath $record) -or (Test-Path -LiteralPath $backup)) {
                throw 'The existing short entry does not match the expected migration state.'
            }
            $state = @{
                packageSha256 = Hash $candidate
                previousSha256 = Hash $short
                revision = $manifest.revision
            }
            $next = "$short.next-$([Guid]::NewGuid()).tmp"
            try {
                Copy-Item -LiteralPath $candidate -Destination $next
                $state | ConvertTo-Json | Set-Content -LiteralPath $record -Encoding utf8
                if ((Hash $short) -ne $state.previousSha256) { throw 'The previous short entry changed during activation.' }
                [IO.File]::Replace($next, $short, $backup)
                $written.AddRange([string[]] @($short, $record, $backup))
            } catch {
                if (!(Test-Path -LiteralPath $backup) -and (Test-Path -LiteralPath $record)) {
                    Remove-Item -LiteralPath $record
                }
                throw
            } finally {
                if (Test-Path -LiteralPath $next) { Remove-Item -LiteralPath $next }
            }
        }
        'Rollback' {
            if ($Revision) { $receipt = Invoke-Installer @('rollback', $Revision) }
            else { Restore-ShortEntry }
        }
        'Clean' {
            Restore-ShortEntry
            $receipt = Invoke-Installer @('clean')
        }
    }
    if ($null -ne $receipt) {
        $written.AddRange([string[]] @($receipt.written))
        $removed.AddRange([string[]] @($receipt.removed))
    }
    [pscustomobject] @{ action = $Action; status = 'ok'; entry = $short; written = $written; removed = $removed; package = $receipt } |
        ConvertTo-Json -Depth 6
} catch {
    [pscustomobject] @{ action = $Action; status = 'error'; message = $_.Exception.Message; written = $written; removed = $removed } |
        ConvertTo-Json -Depth 6
    exit 2
} finally {
    if ($locked) { Remove-Item -LiteralPath $entryLock }
}
