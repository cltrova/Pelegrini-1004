param([switch]$TesteIsoladoConfirmado)
$ErrorActionPreference = 'Stop'
$base = 'C:\ApiSql'
. (Join-Path $PSScriptRoot 'Preparar-Executavel.ps1')
$yamlNovo = Join-Path $PSScriptRoot 'views_R19_teste.yaml'
$manifest = Get-Content (Join-Path $PSScriptRoot 'manifest_R19.json') -Raw | ConvertFrom-Json
Informar-EtapaR19 'Instalador iniciado.'
$receipt = Join-Path $base 'aceite_consultas_R19.json'
$stamp = if (Test-Path -LiteralPath $receipt) { Get-Content $receipt -Raw | ConvertFrom-Json }
if (!$TesteIsoladoConfirmado -and (!$stamp -or $stamp.release -ne $manifest.release -or $stamp.loopback_sha256 -ne $manifest.loopback_sha256 -or $stamp.yaml_sha256 -ne $manifest.yaml_sha256)) {
    & (Join-Path $PSScriptRoot 'Validar-Consultas.ps1')
}
if ((Get-PSDrive -Name C).Free -lt 800MB) { throw 'Espaco insuficiente para manter o backup e iniciar a R19.' }
$backup = 'C:\ApiSql_backup_Pelegrini_R19_' + (Get-Date -Format 'yyyyMMdd_HHmmssfff')
$exeHash = $manifest.candidate_sha256
$yamlHash = $manifest.yaml_sha256
$r18Hash = $manifest.base_sha256

$novo = Join-Path $env:TEMP ('Pelegrini-R19-' + [Guid]::NewGuid().ToString('N') + '.exe')
try {
Preparar-ExecutavelR19 'teste' $novo $manifest
if ((Get-FileHash $yamlNovo -Algorithm SHA256).Hash -ne $yamlHash) { throw 'YAML R19 nao confere.' }
$parameters = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\ApiSqlServer\Parameters' -ErrorAction Stop
$application = ([string]$parameters.Application).Trim().Trim('"')
$directory = ([string]$parameters.AppDirectory).Trim().Trim('"')
if ($application -ine "$base\api_sql_server.exe" -or $directory.TrimEnd('\') -ine $base) {
    throw 'Configuracao do servico inesperada. Nenhum arquivo alterado.'
}
if ((Get-Service ApiSqlServer).Status -ne 'Running') { throw 'Servico ApiSqlServer nao esta ativo.' }
if ((Get-FileHash "$base\api_sql_server.exe" -Algorithm SHA256).Hash -ne $r18Hash) {
    throw 'Executavel oficial diferente da R18 esperada. Nenhum arquivo alterado.'
}
$url = 'http://127.0.0.1:5000'
$prod = Invoke-RestMethod "$url/operacional/produtividade/versao" -TimeoutSec 30
if ($prod.release -ne 'pelegrini-produtividade-chevrolet-20261118-r18') { throw 'Produtividade oficial nao e R18.' }
if ((Invoke-RestMethod "$url/operacional/estoque/fontes/versao" -TimeoutSec 30).release -ne 'pelegrini-estoque-colunas-20261109-r15') { throw 'Estoque oficial diferente do esperado.' }
if ((Invoke-RestMethod "$url/comercial/fontes/versao" -TimeoutSec 30).release -ne 'pelegrini-comercial-contatos-20261007-r5') { throw 'Comercial oficial diferente do esperado.' }

if ((Get-FileHash "$base\views.yaml").Hash -ne $yamlHash) { throw 'O YAML em producao mudou. Interrompendo sem substituir a configuracao.' }
$servicePid = (Get-CimInstance Win32_Service -Filter "Name='ApiSqlServer'").ProcessId
$processes = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq "$base\api_sql_server.exe" })
$owned = @($processes | Where-Object { $_.ParentProcessId -eq $servicePid })
$owned += @($processes | Where-Object { $_.ParentProcessId -in @($owned.ProcessId) })
if (@($processes | Where-Object { $_.ProcessId -notin @($owned.ProcessId) }).Count -gt 0) {
    throw 'Existe processo da API fora do servico. Nenhum arquivo alterado.'
}
New-Item -ItemType Directory -Path $backup -ErrorAction Stop | Out-Null
Copy-Item "$base\api_sql_server.exe" "$backup\api_sql_server.exe" -ErrorAction Stop
Copy-Item "$base\views.yaml" "$backup\views.yaml" -ErrorAction Stop
"Backup: $backup"
$alterou = $false
try {
    $alterou = $true
    Informar-EtapaR19 'Troca local da API com backup pronto.'
    Stop-Service ApiSqlServer -ErrorAction Stop
    (Get-Service ApiSqlServer).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(120))
    for ($i = 0; $i -lt 20; $i++) {
        $remaining = @(Get-CimInstance Win32_Process | Where-Object {
            $_.ExecutablePath -eq "$base\api_sql_server.exe" -and $_.ProcessId -in @($owned.ProcessId)
        })
        if ($remaining.Count -eq 0) { break }
        Start-Sleep -Seconds 1
    }
    foreach ($process in $remaining) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
    for ($i = 0; $i -lt 20; $i++) {
        $remaining = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq "$base\api_sql_server.exe" })
        if ($remaining.Count -eq 0) { break }
        Start-Sleep -Seconds 1
    }
    if ($remaining.Count -gt 0) { throw 'Processo da API ainda ativo; arquivos nao trocados.' }
    Copy-Item $novo "$base\api_sql_server.exe" -Force -ErrorAction Stop
    Copy-Item $yamlNovo "$base\views.yaml" -Force -ErrorAction Stop
    if ((Get-FileHash "$base\api_sql_server.exe" -Algorithm SHA256).Hash -ne $exeHash) { throw 'Hash instalado do EXE difere.' }
    if ((Get-FileHash "$base\views.yaml" -Algorithm SHA256).Hash -ne $yamlHash) { throw 'Hash instalado do YAML difere.' }
    Start-Service ApiSqlServer -ErrorAction Stop
    (Get-Service ApiSqlServer).WaitForStatus('Running', [TimeSpan]::FromSeconds(120))
    $ready = $false
    for ($i = 0; $i -lt 90; $i++) {
        try { $prod = Invoke-RestMethod "$url/operacional/produtividade/versao" -TimeoutSec 5; $ready = $true; break }
        catch { Start-Sleep -Seconds 1 }
    }
    if (!$ready -or $prod.release -ne $manifest.release) { throw 'R19 nao respondeu.' }
    if ((Invoke-RestMethod "$url/operacional/estoque/fontes/versao" -TimeoutSec 30).release -ne 'pelegrini-estoque-colunas-20261109-r15') { throw 'Estoque R15 nao preservado.' }
    if ((Invoke-RestMethod "$url/comercial/fontes/versao" -TimeoutSec 30).release -ne 'pelegrini-comercial-contatos-20261007-r5') { throw 'Comercial R5 nao preservado.' }
    $status = 0
    try { Invoke-WebRequest "$url/operacional/produtividade/diario?cod_empresa_bi=10041&cod_empresa=2&data_ini=2026-11-13&data_fim=2026-11-13" -UseBasicParsing -TimeoutSec 20 | Out-Null; $status = 200 }
    catch { if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode } else { throw } }
    if ($status -ne 401) { throw "Rota sem sessao retornou HTTP $status em vez de 401." }
    $urlCentral = "$url/operacional/estoque/consolidado?cod_empresa_bi=10041&formato=pagina&pagina=1&tamanho_pagina=50&ordem=grupo_marca_produto"
    $dados = Invoke-RestMethod $urlCentral -TimeoutSec 45
    if (!$dados.origem_dados -or $dados.total_itens -le 0 -or $dados.cod_empresa_bi -ne 10041) { throw 'Resposta invalida da Central.' }
    $idade = ([DateTimeOffset]::UtcNow - [DateTimeOffset]::Parse($dados.origem_dados)).TotalSeconds
    if ($idade -lt 0 -or $idade -ge 60) { throw 'Leitura de origem vencida.' }
    Informar-EtapaR19 'R19 ATIVA. Central verificada e Produtividade protegida. Validar os tempos no navegador.'
    "Backup: $backup"
} catch {
    $errorOriginal = $_
    if ($alterou) {
        Write-Warning 'Instalacao falhou; restaurando backup.'
        try {
            $service = Get-Service ApiSqlServer
            $rollbackServicePid = (Get-CimInstance Win32_Service -Filter "Name='ApiSqlServer'").ProcessId
            $rollbackProcesses = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq "$base\api_sql_server.exe" })
            $rollbackOwned = @($rollbackProcesses | Where-Object { $_.ParentProcessId -eq $rollbackServicePid })
            $rollbackOwned += @($rollbackProcesses | Where-Object { $_.ParentProcessId -in @($rollbackOwned.ProcessId) })
            if (@($rollbackProcesses | Where-Object { $_.ProcessId -notin @($rollbackOwned.ProcessId) }).Count -gt 0) {
                throw 'Outro processo da API impede o rollback automatico.'
            }
            if ($service.Status -ne 'Stopped') {
                Stop-Service ApiSqlServer -ErrorAction Stop
                (Get-Service ApiSqlServer).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(120))
            }
            for ($i = 0; $i -lt 30; $i++) {
                $remaining = @(Get-CimInstance Win32_Process | Where-Object {
                    $_.ExecutablePath -eq "$base\api_sql_server.exe" -and $_.ProcessId -in @($rollbackOwned.ProcessId)
                })
                if ($remaining.Count -eq 0) { break }
                foreach ($process in $remaining) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
                Start-Sleep -Seconds 1
            }
            if ($remaining.Count -gt 0 -or @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq "$base\api_sql_server.exe" }).Count -gt 0) {
                throw 'Processo ainda ativo; backup nao foi sobrescrito.'
            }
            Copy-Item "$backup\api_sql_server.exe" "$base\api_sql_server.exe" -Force -ErrorAction Stop
            Copy-Item "$backup\views.yaml" "$base\views.yaml" -Force -ErrorAction Stop
            Start-Service ApiSqlServer -ErrorAction Stop
            (Get-Service ApiSqlServer).WaitForStatus('Running', [TimeSpan]::FromSeconds(120))
            Write-Warning "Backup R18 restaurado: $backup"
        } catch { Write-Warning "Rollback precisa de atencao. Backup preservado em $backup. Erro: $_" }
    }
    throw $errorOriginal
}
} finally {
    if (Test-Path -LiteralPath $novo) { Remove-Item -LiteralPath $novo -Force }
}
