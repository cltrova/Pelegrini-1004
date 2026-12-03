param(
    [ValidateRange(1, 60)] [int] $Amostras = 12,
    [ValidateRange(1, 30)] [int] $IntervaloSegundos = 5
)

$ErrorActionPreference = 'Stop'
$saida = Join-Path $PSScriptRoot ('memoria-windows-{0}.csv' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))

& {
    for ($i = 0; $i -lt $Amostras; $i++) {
        $agora = (Get-Date).ToUniversalTime().ToString('o')
        $memoria = Get-WmiObject -Class Win32_OperatingSystem
        $processos = Get-Process -Name 'api_sql_server*', 'sqlservr', 'python*' -ErrorAction SilentlyContinue

        [pscustomobject]@{
            UTC = $agora
            Processo = 'Windows'
            PID = 0
            RAMEmUsoBytes = ([int64]$memoria.TotalVisibleMemorySize - [int64]$memoria.FreePhysicalMemory) * 1KB
            PrivadaBytes = $null
            RAMTotalBytes = [int64]$memoria.TotalVisibleMemorySize * 1KB
        }

        foreach ($processo in $processos) {
            [pscustomobject]@{
                UTC = $agora
                Processo = $processo.ProcessName
                PID = $processo.Id
                RAMEmUsoBytes = $processo.WorkingSet64
                PrivadaBytes = $processo.PrivateMemorySize64
                RAMTotalBytes = $null
            }
        }

        if ($i + 1 -lt $Amostras) { Start-Sleep -Seconds $IntervaloSegundos }
    }
} | Export-Csv -LiteralPath $saida -NoTypeInformation -Encoding UTF8

Write-Output "Medicao gravada em $saida"
