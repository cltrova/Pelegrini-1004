function Informar-EtapaR19([string]$Etapa) {
    Write-Host $Etapa
    try {
        Add-Content -LiteralPath (Join-Path $PSScriptRoot 'andamento-R19.txt') -Value ((Get-Date -Format 'HH:mm:ss') + ' ' + $Etapa) -ErrorAction Stop
    } catch { Write-Verbose 'Ponte indisponivel para registrar etapa.' }
}

# Copia o trecho identico da R18 local, le so o complemento da ponte e valida o EXE inteiro.
function Preparar-ExecutavelR19 {
    param([string]$Tipo, [string]$Destino, $Manifest)
    $antigo = 'C:\ApiSql\api_sql_server.exe'
    $prefixo = [long]$Manifest.prefix_bytes
    $esperado = if ($Tipo -eq 'loopback') { $Manifest.loopback_sha256 } else { $Manifest.candidate_sha256 }
    $parte = Join-Path $PSScriptRoot ("R19-" + $Tipo + ".parte")
    if ($prefixo -le 0 -or (Get-FileHash $antigo).Hash -ne $Manifest.base_sha256) {
        throw 'A API de origem nao corresponde a R18 esperada.'
    }
    $fonte = [IO.File]::Open($antigo, 'Open', 'Read', 'ReadWrite')
    try {
        $saida = [IO.File]::Open($Destino, 'CreateNew', 'Write', 'None')
        try {
            $buffer = New-Object byte[] 1048576
            $restante = $prefixo
            while ($restante -gt 0) {
                $n = $fonte.Read($buffer, 0, [int][Math]::Min([long]$buffer.Length, $restante))
                if ($n -le 0) { throw 'Fim de arquivo inesperado na R18.' }
                $saida.Write($buffer,0,$n)
                $restante -= $n
            }
            Informar-EtapaR19 ('Lendo complemento de 14 MB para ' + $Tipo + '. Servico atual em execucao.')
            $extra = [IO.File]::OpenRead($parte)
            try { $extra.CopyTo($saida) } finally { $extra.Dispose() }
        } finally { $saida.Dispose() }
    } finally { $fonte.Dispose() }
    Informar-EtapaR19 ('Conferindo o arquivo local de ' + $Tipo + '.')
    if ((Get-FileHash $Destino).Hash -ne $esperado) { throw 'O hash do executavel preparado nao confere.' }
}
