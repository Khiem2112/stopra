#Requires -RunAsAdministrator

[CmdletBinding()]
param(
    [string]$ConfigPath = (Join-Path $env:USERPROFILE '.cloudflared/config.yml'),
    [string]$CloudflaredPath = (Join-Path ${env:ProgramFiles(x86)} 'cloudflared/cloudflared.exe')
)

$ErrorActionPreference = 'Stop'
$ConfigPath = (Resolve-Path -LiteralPath $ConfigPath).Path
$CloudflaredPath = (Resolve-Path -LiteralPath $CloudflaredPath).Path

& $CloudflaredPath --config $ConfigPath tunnel ingress validate
if ($LASTEXITCODE -ne 0) {
    throw 'Cloudflare Tunnel ingress configuration is invalid.'
}

$serviceName = 'Cloudflared'
$service = Get-CimInstance -ClassName Win32_Service -Filter "Name = '$serviceName'"
$previousCommand = $service.PathName
$previousStatus = (Get-Service -Name $serviceName).Status
$serviceCommand = '"{0}" --config "{1}" tunnel run' -f $CloudflaredPath, $ConfigPath

try {
    Stop-Service -Name $serviceName
    $changeResult = Invoke-CimMethod -InputObject $service -MethodName Change -Arguments @{ PathName = $serviceCommand }
    if ($changeResult.ReturnValue -ne 0) {
        throw "Could not update the Cloudflare Tunnel service command: $($changeResult.ReturnValue)"
    }

    Start-Service -Name $serviceName
    (Get-Service -Name $serviceName).WaitForStatus('Running', [TimeSpan]::FromSeconds(20))
    Write-Output "Cloudflare Tunnel service now uses $ConfigPath"
} catch {
    $repairError = $_
    Invoke-CimMethod -InputObject $service -MethodName Change -Arguments @{ PathName = $previousCommand } | Out-Null
    if ($previousStatus -eq 'Running') {
        Start-Service -Name $serviceName
    }
    throw $repairError
}
