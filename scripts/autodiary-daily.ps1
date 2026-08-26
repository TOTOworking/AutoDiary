[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string] $CandidatesDir,

    [Parameter(Mandatory = $true)]
    [string] $Vault,

    [datetime] $Now = (Get-Date),

    [string] $NodePath
)

$ErrorActionPreference = 'Stop'

try {
    $projectRoot = Split-Path -Parent $PSScriptRoot
    $entrypoint = Join-Path $projectRoot 'src\index.js'
    $logicalDay = $Now.Date.AddDays(-1).ToString(
        'yyyy-MM-dd',
        [System.Globalization.CultureInfo]::InvariantCulture
    )
    $candidateFile = Join-Path $CandidatesDir "$logicalDay.jsonl"

    if (-not (Test-Path -LiteralPath $candidateFile -PathType Leaf)) {
        [ordered]@{
            ok = $true
            status = 'skipped'
            reason = 'candidate_not_found'
            logical_day = $logicalDay
        } | ConvertTo-Json -Compress
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($NodePath)) {
        $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction Stop
        $NodePath = $nodeCommand.Source
    }
    $resolvedNode = (Resolve-Path -LiteralPath $NodePath -ErrorAction Stop).Path
    $applyArguments = @(
        $entrypoint
        'autodiary'
        'apply'
        '--day'
        $logicalDay
        '--candidates'
        $candidateFile
        '--vault'
        $Vault
    )

    & $resolvedNode @applyArguments
    $applyExitCode = $LASTEXITCODE
    if ($applyExitCode -ne 0) {
        exit $applyExitCode
    }
    exit 0
}
catch {
    [ordered]@{
        ok = $false
        error_code = 'daily_runner_failed'
        reason = $_.Exception.Message
    } | ConvertTo-Json -Compress
    exit 1
}
