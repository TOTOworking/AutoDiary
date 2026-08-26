[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [Parameter(Mandatory = $true)]
    [ValidateScript({ Test-Path -LiteralPath $_ -PathType Container })]
    [string] $CandidatesDir,

    [Parameter(Mandatory = $true)]
    [ValidateScript({ Test-Path -LiteralPath $_ -PathType Container })]
    [string] $Vault,

    [ValidateNotNullOrEmpty()]
    [string] $TaskName = 'AutoDiary Daily',

    [ValidatePattern('^(?:[01]\d|2[0-3]):[0-5]\d$')]
    [string] $RunAt = '02:00'
)

$ErrorActionPreference = 'Stop'

function ConvertTo-TaskArgument {
    param([Parameter(Mandatory = $true)][string] $Value)
    return '"' + $Value.Replace('"', '\"') + '"'
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$runner = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'autodiary-daily.ps1')).Path
$resolvedCandidates = (Resolve-Path -LiteralPath $CandidatesDir).Path
$resolvedVault = (Resolve-Path -LiteralPath $Vault).Path
$nodePath = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
$powershellPath = (Get-Process -Id $PID).Path
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$at = [datetime]::ParseExact(
    $RunAt,
    'HH:mm',
    [System.Globalization.CultureInfo]::InvariantCulture
)

$actionArguments = @(
    '-NoProfile'
    '-NonInteractive'
    '-ExecutionPolicy'
    'Bypass'
    '-File'
    (ConvertTo-TaskArgument $runner)
    '-CandidatesDir'
    (ConvertTo-TaskArgument $resolvedCandidates)
    '-Vault'
    (ConvertTo-TaskArgument $resolvedVault)
    '-NodePath'
    (ConvertTo-TaskArgument $nodePath)
) -join ' '

$actionParameters = @{
    Execute = $powershellPath
    Argument = $actionArguments
    WorkingDirectory = $projectRoot
}
$principalParameters = @{
    UserId = $currentUser
    LogonType = 'Interactive'
    RunLevel = 'Limited'
}
$taskParameters = @{
    Action = New-ScheduledTaskAction @actionParameters
    Trigger = New-ScheduledTaskTrigger -Daily -At $at
    Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew
    Principal = New-ScheduledTaskPrincipal @principalParameters
    Description = 'Writes the previous day Candidate events to AutoDiary.'
}
$task = New-ScheduledTask @taskParameters

if ($PSCmdlet.ShouldProcess($TaskName, "Register current-user daily task at $RunAt")) {
    Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force | Out-Null
    Write-Output "Installed scheduled task '$TaskName' at $RunAt."
}
