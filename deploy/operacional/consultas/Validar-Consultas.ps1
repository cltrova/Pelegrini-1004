$ErrorActionPreference = 'Stop'
$base = 'C:\ApiSql'
$manifest = Get-Content (Join-Path $PSScriptRoot 'manifest_R19.json') -Raw | ConvertFrom-Json
. (Join-Path $PSScriptRoot 'Preparar-Executavel.ps1')
Informar-EtapaR19 'Validacao isolada iniciada.'
$yaml = Join-Path $PSScriptRoot 'views_R19_teste.yaml'
if ((Get-FileHash $yaml).Hash -ne $manifest.yaml_sha256) {
    throw 'Arquivo de homologacao divergente. Nenhum servico foi alterado.'
}
if (Get-NetTCPConnection -LocalPort 5002 -State Listen -ErrorAction SilentlyContinue) { throw 'A porta de teste 5002 esta ocupada.' }
if ((Get-PSDrive -Name C).Free -lt 800MB) { throw 'Espaco livre insuficiente para executar a copia isolada.' }
$dir = Join-Path $env:TEMP ('Pelegrini-Consultas-' + [Guid]::NewGuid().ToString('N'))
$exe = Join-Path $dir 'api_sql_server.exe'
$antes = $env:API_PORT
$url = 'http://127.0.0.1:5002'
try {
    New-Item -ItemType Directory -Path $dir | Out-Null
    Preparar-ExecutavelR19 'loopback' $exe $manifest
    Informar-EtapaR19 'Iniciando a copia de teste na porta 5002.'
    Copy-Item -LiteralPath $yaml -Destination (Join-Path $dir 'views.yaml')
    Copy-Item -LiteralPath (Join-Path $base '.env') -Destination (Join-Path $dir '.env')
    $env:API_PORT = '5002'
    $app = Start-Process $exe -WorkingDirectory $dir -PassThru -WindowStyle Hidden
    $env:API_PORT = $antes
    $version = $null
    for ($i=0; $i -lt 65; $i++) {
        try { $version = Invoke-RestMethod "$url/operacional/produtividade/versao" -TimeoutSec 2; break }
        catch { Start-Sleep -Seconds 1 }
    }
    if ($version.release -ne $manifest.release) { throw 'A copia isolada R19 nao respondeu.' }
    $listeners = @(Get-NetTCPConnection -LocalPort 5002 -State Listen)
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { throw 'Escuta de teste inesperada.' }
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($listeners[0].OwningProcess)"
    if ($proc.ExecutablePath -ne $exe) { throw 'A porta nao pertence ao executavel de teste.' }
    $status = 0
    try { Invoke-WebRequest "$url/operacional/produtividade/diario?cod_empresa_bi=10041&data_ini=2026-11-01&data_fim=2026-11-30" -UseBasicParsing -TimeoutSec 10 | Out-Null }
    catch { if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode } else { throw } }
    if ($status -ne 401) { throw 'Produtividade deveria exigir sessao.' }
    $consulta = "$url/operacional/estoque/consolidado?cod_empresa_bi=10041&formato=pagina&pagina=1&tamanho_pagina=50&ordem=grupo_marca_produto"
    for ($i=1; $i -le 2; $i++) {
        $medida = [Diagnostics.Stopwatch]::StartNew()
        $res = Invoke-WebRequest $consulta -UseBasicParsing -TimeoutSec 50
        $medida.Stop()
        $dados = $res.Content | ConvertFrom-Json
        if (!$res.Headers['X-Data-As-Of'] -or !($dados.origem_dados)) { throw 'Resposta sem a data da leitura.' }
        $idade = ([DateTimeOffset]::UtcNow - [DateTimeOffset]::Parse($dados.origem_dados)).TotalSeconds
        if ($idade -lt 0 -or $idade -ge 60 -or $dados.cod_empresa_bi -ne 10041 -or $dados.total_itens -le 0 -or
            @($dados.itens).Count -lt 1 -or @($dados.itens | Where-Object { $_.cod_empresa -notin @(2,3) -or $_.cod_empresa_bi -ne 10041 }).Count -gt 0) {
            throw 'Falha de validade, filial ou conteudo da Central.'
        }
        Informar-EtapaR19 ('Central, leitura {0}: {1} ms. Origem ha {2:N1} s. Total: {3} produtos.' -f $i,$medida.ElapsedMilliseconds,$idade,$dados.total_itens)
        if ($i -eq 2 -and $medida.ElapsedMilliseconds -gt 5000) { throw 'A leitura preparada excedeu 5 s.' }
    }
    @{release=$manifest.release; loopback_sha256=$manifest.loopback_sha256; yaml_sha256=$manifest.yaml_sha256} |
        ConvertTo-Json | Set-Content (Join-Path $base 'aceite_consultas_R19.json') -Encoding UTF8
    Informar-EtapaR19 'R19 APROVADA NO TESTE ISOLADO. Producao continua na versao anterior.'
} finally {
    $env:API_PORT = $antes
    if ($app) {
        for ($i=0; $i -lt 15; $i++) {
            $procs = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $exe })
            if (!$procs.Count) { break }
            $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
            Start-Sleep -Seconds 1
        }
    }
    if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
}
