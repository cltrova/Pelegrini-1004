# Desempenho da Pelegrini em 27/11/2026

A base do trabalho é a revisão oficial `05c01cf` (versão `2.9.7`). O candidato fica na branch local `codex/pelegrini-performance`. Os testes do candidato carregaram o build local em uma aba dedicada do Chromium autenticado, mantendo a API oficial. O cache HTTP e o service worker foram desativados durante cada abertura fria.

## Navegador autenticado

| Empresa | Tela | Perfil | Medições por versão | Oficial, faixa e mediana | Candidato, faixa e mediana |
|---|---|---|---:|---|---|
| Casa do Chevrolet 10041 | Dashboard Comercial, Visão geral | Master | 5 | 27,60 a 42,62 s · 34,89 s | 11,52 a 13,31 s · 12,10 s |
| Casa da Transmissão 1004 | Dashboard Comercial, Visão geral | Master | 3 | 8,71 a 9,40 s · 8,88 s | 5,20 a 6,86 s · 5,90 s |
| Casa do Chevrolet 10041 | Comercial, Produtos | Master | 1 | 17,30 s | 9,38 s |

O navegador aguardou os indicadores visíveis em cada tela. As capturas preservadas ficam nos arquivos JSONL internos de `.superpowers/performance`. O medidor `scripts/performance/browser.mjs` registra espera pelo primeiro byte, transferência, tamanho recebido, estado do cache e métricas da thread principal. `Server-Timing` interno e `X-Data-As-Of` estavam ausentes nas chamadas comerciais, então o tempo de SQL e a idade da origem permanecem sem atribuição exata nessas telas.

No Dashboard da Chevrolet, a leitura de itens chegou a oito requisições e 4,42 MB transferidos em uma abertura. O candidato usou duas requisições e cerca de 0,99 MB. As respostas oficiais já usavam gzip. O tempo de espera pela primeira parte de uma resposta de produtos chegou a 4,33 s no candidato.

O candidato consulta o período inicial imediatamente, compartilha a leitura de produtos entre filtros que só mudam os cálculos locais e normaliza os nomes de vendedores uma vez por comparação. Na DRE, o arquivo local de demonstração de 6,78 MB deixou de ser dependência estática da rota e passa a carregar quando a fonte local é usada. A geração diária dos insights de IA mantém a cadência existente.

Na revisão oficial da Chevrolet, a volta à Visão geral levou 0,33 s em uma sessão com dados já carregados. As tentativas de abrir Comparativos e Metas aguardaram 19,29 s e 23,84 s, respectivamente, sem confirmação de prontidão. Ao selecionar Ano completo, o botão Buscar ficou desabilitado enquanto as opções de vendedores carregavam. O clique no candidato iniciou a consulta anual. Após quatro segundos, ainda havia duas chamadas de produtos e duas de pedidos pendentes. O relatório anual e o recorte integral ainda precisam de medição com dados completos.

## Origem e capacidade

Na medição inicial, `RSYS2003_CT` e `RSYS2003_PELEGRINI` tinham `SNAPSHOT` ativo, com Change Tracking e CDC desativados. `MovEstoque` tinha aproximadamente 2,12 milhões e 5,38 milhões de registros, respectivamente. A chamada da procedure de perdas na Chevrolet levou cerca de 2,08 s para retornar zero linhas em novembro e atingiu o limite do teste de 22 s no recorte integral. A segunda medida é um limite inferior para a duração dessa leitura.

O piloto `services/relatorios` usa DuckDB em disco, um arquivo por empresa e publicação transacional de uma leitura completa. A API interna aceita período, página e versão, calcula contagens e ranking sobre o recorte inteiro e envia `X-Data-As-Of` e `X-Data-Version`. Ao atingir 60 segundos devolve `503 DATA_UNAVAILABLE`. A troca de versão durante a paginação devolve `409 VERSION_CHANGED`. O gateway responsável por expor a rota deverá validar a sessão e o escopo antes de chamá-la. O serviço escuta apenas em loopback e requer o segredo do gateway.

Teste isolado no VPS compartilhado com 10 mil registros sintéticos por empresa, limite de 1,5 GiB e cota de 1,5 vCPU. A API respondeu a 208 consultas no total.

| Cenário | Maior resposta HTTP | Maior idade simulada | Pico de RAM do processo |
|---|---:|---:|---:|
| 1 usuário | 98 ms | 0,40 s | 96 MiB |
| 5 usuários | 68 ms | 0,71 s | 128 MiB |
| 10 usuários | 188 ms | 1,29 s | 146 MiB |
| 10 usuários e duas atualizações simultâneas | 375 ms | 1,78 s | 166 MiB |

A RAM em repouso após a carga foi de 85 MiB. O disco passou de 1,62 MiB para um pico amostrado de 3,40 MiB. O teste consumiu 3,04 segundos de CPU em 2,93 segundos de execução. São medições da API interna com dados sintéticos. O pico de memória informado pelo processo é comparável apenas a medições com metodologia equivalente.

## Pendências de aceite

- As medições de Dashboard acima excederam 3 s. Produtos tem uma rodada posterior com a base preparada, documentada abaixo.
- Validar as demais telas e o tempo de navegação dos outros perfis. A homologação de Produtos usa dados reais e sessão Master no navegador.
- Medir novamente as telas oficiais após autorização de publicação.

Os testes do piloto rodam com `python -m unittest discover -s services/relatorios`. A carga de homologação recebe JSONL conferido na origem, com os campos `filial`, `dia`, `pedido`, `vendedor`, `valor` e `original`, pelo comando `carregar.py`, junto com o horário UTC efetivo da leitura. Execute a carga de arquivo em uma base que o servidor ainda vá abrir. `medir.py` gera seu próprio conjunto sintético, publica novas versões no mesmo processo do servidor e mede as consultas.

Os testes focados passaram com 100 casos no frontend e 7 no piloto. A suíte geral registrou 50 falhas na execução desta rodada. A execução da base inicial já registrava 51.

## Produtos em homologação no VPS

A branch local passou a usar como base a revisão `f408685`, publicada como `2.9.8` no site oficial. Em uma abertura fria em que a Casa do Chevrolet estava selecionada, a tela de Produtos oficial ficou utilizável em 25,85 s. Três aberturas do candidato com a mesma API levaram 14,89 s, 9,81 s e 9,16 s. O candidato monta a lista de vendedores ao abrir os filtros e evita baixar pedidos para montar a tela inicial. A consulta de Produtos caiu de quatro para duas requisições e de aproximadamente 2,22 MB para 0,99 MB transferidos.

Uma segunda comparação no navegador usou o mesmo período e uma assinatura do texto dos indicadores. Ao aproveitar uma página maior da API atual, os indicadores se mantiveram iguais, as duas consultas de Produtos viraram uma e a abertura passou de 10,20 s para 7,72 s nas duas medições. A transferência permaneceu próxima de 0,99 MB. Esses testes usaram a sessão Master e a API atual do site.

A página de Produtos também deixou de solicitar comissões. Na medição desse ajuste, a assinatura dos indicadores permaneceu igual e a abertura ficou em 10,49 s, com 5,76 s na única chamada de Produtos. A variação da API entre as medições impediu confirmar ganho adicional no tempo total.

Na medição de troca de abas do candidato na Chevrolet, a primeira abertura ficou em 9,99 s. Depois dela, Top Produtos, Categorias e Resumo NF levaram 0,37 s, 0,19 s e 0,44 s, respectivamente, sem novas requisições de produtos. O período foi o mês corrente.

### Rastreamento e carga

O Change Tracking foi ativado com aprovação explícita em `RSYS2003_CT` e `RSYS2003_PELEGRINI`, com retenção de dois dias e limpeza automática. O rastreamento por coluna ficou desabilitado. As 12 tabelas são `NotasFiscais`, `MovEstoque`, `MovEstoqueImposto`, `Pedidos`, `Operacoes`, `Entidades`, `Produtos`, `Grupos`, `Vendedores`, `Cidades`, `Marcas` e `Empresas`.

O serviço `PelegriniRelatoriosTunel` do Windows se conecta ao VPS com chave própria e host fixado. A porta `15007` do VPS se limita a `127.0.0.1` e leva ao SQL Server interno. A leitura de produção usa a credencial criptografada já existente e o modo de conexão somente leitura. O VPS validou a consulta das versões de Change Tracking nos dois bancos pelo novo túnel.

A implementação usa o bloco de seleção de `sp_api_produto` de cada empresa, valida a assinatura da definição, restringe a filial e aplica as exclusões de Força P na origem. A Chevrolet também aplica o recorte de serviços usado em Produtos. A carga em DuckDB grava cada lote e o próximo intervalo na mesma transação. Ao final, o sincronizador reconsulta os documentos afetados desde a versão inicial. Ele usa a chave anterior e a atual para movimentos transferidos ou excluídos. Se uma restauração ou perda de retenção invalidar a versão, a atualização fica pendente de uma nova carga.

### Serviço e evidências

`pelegrini-relatorios-carga.service` carrega as bases com até duas leituras simultâneas, retoma os lotes confirmados e dispara a medição após concluir as duas empresas. O estado fica em `/var/lib/pelegrini-relatorios-homologacao`. A consulta interna e o gateway ficam em `127.0.0.1:8328` e `127.0.0.1:8329`. A consulta abre cada base quando a carga e a primeira reconciliação estiverem confirmadas. A Transmissão respondeu durante a carga da Chevrolet. O gateway confere a sessão do portal, o perfil e a filial. Sem sessão, o gateway respondeu `401`. Os testes automatizados de autorização exercitam Master, Gerencial e Vendedor, incluindo filial indevida.

A API de Produtos calcula totais sobre o recorte inteiro, entrega rankings e pagina os detalhes por versão. Os totais e rankings de todo o histórico são preparados em disco na mesma gravação do lote incremental. A API envia a hora UTC da leitura e a versão servida, e devolve `503` quando a base está incompleta ou a leitura atingiu 60 segundos. O portal oficial usa a API legada.

Na amostra real de 24 a 26/11 pelo novo túnel, as contagens e o total líquido coincidiram com a mesma seleção na origem. Foram 493 linhas da Transmissão e 1.159 da Chevrolet. A publicação das amostras ocorreu com 4,70 s e 5,54 s de idade, respectivamente. As consultas em disco levaram 9,3 ms e 11,7 ms. A leitura incremental encontrou 32 e 111 chaves modificadas desde as versões consultadas no primeiro teste do túnel.

A Transmissão concluiu a carga integral com 916.939 linhas. Após a reconciliação pelo Change Tracking, dois recortes reais coincidiram em contagem, quantidade, venda, devolução, líquido e custo. São 371 linhas de 01 a 05/11/2019 e 493 linhas de 24 a 26/11/2026. As leituras em disco por API ficaram em 48,8 e 19,6 ms. As respectivas comparações no SQL Server levaram 1,51 e 1,10 s.

Em uma rodada de todo o histórico da Transmissão, os máximos da API interna foram 45,6 ms com 1 acesso, 234,3 ms com 5 e 357,7 ms com 10. A maior idade foi de 8,46 s e a resposta gzip de 50 linhas teve cerca de 8,9 KB. O processo atingiu 210 MiB de RSS. Em outra rodada de 72 s, com a carga real da Chevrolet em paralelo, a Transmissão respondeu a 26 consultas, com máximo de 1,09 s e idade de até 18,15 s. A Chevrolet retornou `503` durante a carga incompleta, conforme esperado.

Ao comparar a mesma página de todo o histórico, o gzip reduziu o corpo da resposta de 52.956 para 8.867 bytes, cerca de 83%. As três chamadas sem compressão levaram de 41 a 97 ms e as três com compressão, de 43 a 57 ms no VPS. A diferença de tempo inclui variação de consulta e serialização.

Durante essa fase, o arquivo da Transmissão ocupava 348 MiB. Em uma amostra simultânea, carga, API interna e gateway usavam aproximadamente 534 MiB de RAM somados. Os picos individuais acumulados naquele momento foram 429 MiB, 148 MiB e 36 MiB.

Em uma fase posterior da carga da Chevrolet, oito amostras ao longo de 28 s registraram entre 943 e 1.016 MiB nos três serviços juntos. Os dois arquivos, incluindo os logs do DuckDB, chegaram a 972 MiB. Os serviços consumiram no total 3,43 s de CPU nessa janela.

Um teste com 900 mil itens sintéticos no VPS, antes da preparação dos agregados, registrou máximos de 213 ms, 495 ms e 2,105 s com 1, 5 e 10 chamadas simultâneas. A RAM do processo ficou em 370 MiB em repouso, atingiu pico de 383 MiB e os arquivos ocuparam 110,6 MiB. São tempos da API interna. Em SQL Server isolado, foi exercitada uma carga seguida de mudança de nota, exclusão de item e imposto e alterações em marca e vendedor.

Com os agregados em disco e o mesmo volume sintético, os máximos da API interna foram 79 ms com 1 chamada, 206 ms com 5 e 456 ms com 10. O máximo com 10 chamadas e gravações simultâneas nos dois arquivos foi 545 ms. As gravações levaram 546 e 584 ms. O processo ocupou 277 MiB em repouso e atingiu 390 MiB. Os arquivos ocuparam 109,8 MiB e a maior resposta gzip teve 2,5 KB com 50 itens detalhados. O teste usou limite de 1,5 GiB e cota de 1,25 vCPU. Em homologação, a sincronização das duas empresas é sequencial para limitar a carga no SQL Server.

A amostragem no SQL Server durante a carga registrou espera por leitura de disco (`PAGEIOLATCH_SH`, `IO_COMPLETION`) e envio do resultado (`ASYNC_NETWORK_IO`). Uma consulta amostrada tinha acumulado 624 ms de CPU para 6.001 ms decorridos e 105.178 leituras lógicas. A carga usa lotes retomáveis para limitar o tempo de cada transação de leitura.

### Aceite da API interna com as duas bases

A Chevrolet concluiu a carga com 2.175.324 linhas. A primeira passagem incremental reconciliou 13 documentos e publicou a versão com 9,11 s de idade. O serviço de carga concluiu com sucesso e disparou a conferência automática. As duas bases ocuparam cerca de 1,07 GiB em disco.

| Empresa | Período em novembro | Linhas | API interna | SQL Server | Idade da leitura |
|---|---|---:|---:|---:|---:|
| Transmissão | 01 a 05/11/2019 | 371 | 31,7 ms | 2,47 s | 5,65 s |
| Transmissão | 24 a 26/11/2026 | 493 | 65,9 ms | 1,61 s | 8,19 s |
| Chevrolet | 01 a 05/11/2019 | 957 | 39,5 ms | 1,69 s | 8,11 s |
| Chevrolet | 24 a 26/11/2026 | 1.159 | 25,4 ms | 1,68 s | 9,82 s |

Os quatro recortes coincidiram em contagem de linhas, quantidade, venda, devolução, líquido e custo. Essa conferência usa a seleção canônica do RSYS.

No histórico integral, a conferência automática mediu até 61,2 ms com um acesso, 262,5 ms com cinco e 394,7 ms com dez acessos simultâneos. Nas duas rodadas com acesso concorrente, foram consultadas ambas as empresas. A maior idade foi de 13,97 s e a maior resposta teve 9.241 bytes com gzip e 50 itens. São medições da API interna no VPS.

Uma segunda rodada com as duas bases ativas e a sincronização em execução completou 51 consultas ao histórico, em grupos de até dez. A maior resposta foi de 1,12 s, com dados de até 16,67 s. API interna e gateway usaram até 211 MiB sem consultas e 228 MiB nas amostras durante as consultas. Os picos individuais acumulados foram 223 MiB e 36 MiB. O maior grupo consumiu 0,50 s de CPU. Os arquivos ocuparam 1.095 MiB no disco, incluindo os logs de gravação.

A revisão servida no site oficial ao fim da medição era `f408685` (`2.9.8`).

### Produtos conectado à base preparada

A revisão `9bfced8` foi servida na homologação local com dados do VPS. O Chromium autenticado como Master usou a mesma rota de Produtos nas duas filiais. Nas aberturas frias, o cache HTTP e o service worker ficaram desativados. Para medir o histórico, o navegador aplicou o filtro na interface e o medidor exigiu uma resposta `200` para a empresa, a aba e a página esperadas, sem datas no recorte. A medição terminou com os dados visíveis.

| Cenário no navegador Master | Transmissão | Chevrolet |
|---|---:|---:|
| Abertura fria, mediana de 3 | 1,12 s | 1,42 s |
| Abertura fria, maior de 3 | 1,60 s | 1,47 s |
| Aplicar Todo o histórico | 1,41 s | 1,81 s |
| Top Produtos e segunda página, maior tempo | 0,90 s | 0,99 s |
| Categorias | 0,75 s | 0,76 s |
| Sem Giro | 0,66 s | 0,64 s |
| Resumo NF, segunda página e devoluções, maior tempo | 0,85 s | 0,86 s |
| Abrir detalhes de um produto | 0,82 s | 1,65 s |
| Maior idade da origem ao exibir dados | 17,39 s | 17,96 s |

Na Chevrolet, a assinatura dos indicadores do mês coincidiu com a captura anterior da tela legada. A conferência de 24 a 26/11 comparou os agregados de marcas, as quantidades e receitas do ranking e as contagens de vendas e devoluções com os cálculos da tela anterior sobre as mesmas linhas. Houve correspondência nos cinco cenários, incluindo três filtros de vendedor. Para o histórico integral, o Top Produtos retornou 45.414 códigos na Transmissão e 40.448 na Chevrolet, em páginas de 50. O Resumo NF também entrega páginas de 50 acompanhadas da contagem integral do recorte.

Durante as aberturas frias da revisão final, a solicitação de Produtos começou de 256 a 352 ms após a navegação e durou de 659 a 988 ms. Dentro dessa solicitação, a autenticação do gateway levou de 213 a 552 ms e a consulta local de 51 a 126 ms. Após a resposta, a interface levou de 154 a 427 ms para ficar utilizável, incluindo a espera restante do portal e a renderização. No clique em Todo o histórico, a consulta local de marcas levou de 5,3 a 6,4 ms. O download das respostas medidas levou até 1 ms depois do primeiro byte. O corpo da visão geral da Chevrolet caiu de 131.296 para 36.369 bytes com gzip, uma redução de 72%.

A sincronização continuou em segundo plano. Em 13 ciclos observados de cada filial, o trecho de extração do SQL Server levou até 1,36 s na Transmissão e 1,61 s na Chevrolet. A publicação dos dados ocorreu com idade de até 5,01 s nesses ciclos. A API interna respondeu `409` quando solicitada com versão inválida. No navegador, o avanço simulado de 61 segundos fez a tela ocultar os resultados vencidos e indicar indisponibilidade. A tela voltou a exibir os dados após receber uma leitura atual. O gateway exige a sessão, compara a filial e aplica as permissões do Comercial da empresa e do usuário.

API interna e gateway usavam 316,4 MiB juntos sem consultas. As duas bases e seus arquivos auxiliares ocuparam 1.249,9 MiB em disco. Os resultados abaixo incluem cinco abas, as duas empresas e três rodadas por nível de concorrência.

| Chamadas simultâneas | Leituras concluídas | Maior tempo da API interna | Maior idade | Pico de RAM amostrado | CPU acumulada na rodada |
|---:|---:|---:|---:|---:|---:|
| 1 | 3 | 116 ms | 6,32 s | 316,7 MiB | 0,026 s |
| 5 | 15 | 138 ms | 17,99 s | 342,6 MiB | 0,421 s |
| 10 | 30 | 1,05 s | 9,80 s | 350,1 MiB | 0,892 s |

Passaram 23 testes focados do frontend, 17 do serviço de relatórios e os dois testes do gateway. As duas falhas da suíte visual abrangente também ocorreram na revisão base. O aceite no navegador cobre o perfil Master. A filial indevida, o módulo bloqueado e a resposta vencida foram exercitados no gateway com sessões de teste. Os demais perfis e as outras telas ainda precisam de medição autenticada. A versão `9bfced8` ficou em homologação. O site oficial continuou na `2.9.8`.

### Demais telas na revisão 2.9.8

As medições abaixo usaram Chromium autenticado no perfil Master com a Chevrolet selecionada. A camada de origem continua sendo a API oficial nesses fluxos. A idade da origem não foi aferida nessas respostas.

| Tela e ação | Tempo no navegador | Observação |
|---|---:|---|
| Produtividade, abertura fria | 14,55 s | API 11,48 s |
| Visitas no Comercial, abertura fria | 5,97 s | Listagem HTTP 200 concluída em 1,98 s após a sessão gerencial |
| Clientes, abertura fria | 8,54 s | Pedidos levaram 4,09 s |
| Estoque retroativo, abertura fria do formulário | 2,03 s | A consulta de 26/11 respondeu HTTP 200 em 4,02 s. A captura não comprovou uma tabela preenchida |
| DRE, abertura fria do formulário | 2,50 a 3,39 s | O clique em Buscar retornou uma tela sem resultado para esse cenário |
| Cotações abertas, clique em Aplicar | 23,87 s | Resposta de 343 KB gzip em 10,02 s, com 13,96 s de atividade na thread principal |
| Vendas perdidas, clique em Aplicar | 4,63 s | Consulta do mês respondeu HTTP 200 em 4,60 s |
| Giro, troca de aba a partir de Estoque | Acima de 21,08 s | Requisições de Giro e Estoque consolidado ainda pendentes |

Comissões, Estoque retroativo, Giro, DRE e Variação ainda precisam de aceite com dados exibidos. Em Cotações, a maior parte da espera pela resposta da API foi para o primeiro byte, 9,36 s.

Em Cotações, o candidato monta 50 registros por página. Os indicadores, filtros e exportação usam a lista filtrada integral. Em uma comparação no mesmo Chromium autenticado e no mesmo período, o resultado ficou utilizável em 19,12 s sem paginação e 9,56 s com paginação. A atividade da thread principal foi de 11,31 s e 1,01 s, respectivamente. As respostas tiveram o mesmo tamanho decodificado e os indicadores tiveram a mesma assinatura. A troca para a segunda página levou 0,14 s. A consulta à API legada ainda levou 8,64 s no candidato.

Uma consulta de diagnóstico no SQL Server, com a mesma seleção de Cotações na Chevrolet, confirmou 555 linhas e a soma dos valores de 25 a 26/11. A primeira parte da procedure original levou 2,30 s e a consulta restrita a contagem e soma levou 1,92 s. A consulta restrita a contagem e soma no histórico integral atingiu o limite do teste de 10 s. Ela manteve as condições de filial e de visibilidade da procedure.

Em Vendas perdidas, o catálogo da Chevrolet mostrou 39 linhas em `VendaPerdida`. A projeção consulta também Estoque, Serviços e a visão de preços. Esta última depende de tabelas como `ItemListaPreco` e `Moedas`. Essas dependências ainda estão fora da configuração de Change Tracking de Produtos.

O candidato inicia o download do módulo principal em paralelo com a consulta que identifica a sessão do visitador. O redirecionamento continua sendo decidido antes de montar o portal. Estoque começa a carregar o componente da aba ativa enquanto aguarda os dados da API.

Na abertura fria de Estoque, o oficial ficou utilizável em 12,29 s e o candidato em 4,06 s, com uma medição de cada. O pedido de dados levou 7,36 s no oficial e 0,74 s no candidato. O código do gráfico começou a carregar junto da requisição de dados no candidato. No oficial, carregou depois da resposta. A variação do tempo de resposta da API impede atribuir toda a diferença ao frontend.

No teste do carregamento da sessão, as leituras do perfil e do papel passaram a começar com diferença de até 1 ms. Antes, o papel esperava a consulta do perfil terminar, com diferença de 614 a 952 ms. Nas três aberturas frias do formulário de Comissões por candidato, a maior duração passou de 3,62 para 2,26 s, e a mediana de 2,92 para 2,14 s. A busca de comissões após preencher o formulário tem medição pendente.

Os testes focados deste ciclo passaram com 51 casos de sessão, acesso e Produtos, 16 do serviço de relatórios, 2 do gateway e 2 casos novos de paginação e exportação. A comparação das suítes de Cotações e dos overlays registrou as mesmas 17 falhas preexistentes na base e no candidato.

## Reteste de 30/11/2026 com limite de 5 segundos

Na versão pública 2.10.3 (f7d00c6), a conta da Transmissão abriu Produtos usando a rota legada. O candidato fixa os três parâmetros de relatórios preparados no build de produção. Os testes abaixo usaram os arquivos do candidato no navegador e as APIs reais. Cada abertura fria descartou o cache HTTP e ignorou o service worker. A seleção de todo o histórico foi medida a partir de Buscar, com a página já aberta. Os valores de duração e idade estão em segundos.

| Ação | Transmissão | Chevrolet |
|---|---:|---:|
| Aplicar Todo o histórico | 3,985 | 2,439 |
| Top Produtos | 1,663 | 1,577 |
| Top Produtos, segunda página | 1,559 | 0,883 |
| Categorias | 1,054 | 0,804 |
| Sem Giro | 0,92 | 0,775 |
| Resumo NF | 1,093 | 1,002 |
| Resumo NF, segunda página | 0,973 | 1,266 |
| Devoluções | 0,901 | Revisão mudou durante a consulta (HTTP 409) |

Na Transmissão, a maior idade dos dados observada nesse teste foi 33,09 s. Na Chevrolet, chegou a 41,98 s nas etapas concluídas. Em três aberturas frias de Produtos da Chevrolet, os tempos foram 3,08 s, 2,59 s e 2,46 s. Outra execução, que exigiu mais 1,2 s de estabilidade do conteúdo antes de encerrar a medição, registrou 7,66 s. Essa medição também ultrapassa a meta após descontar a espera adicional.

A atualização incremental da Chevrolet voltou a confirmar mudanças no RSYS. O limite de memória do DuckDB dessa empresa passou de 384 MB para 576 MB. O serviço manteve o limite de 1,5 GiB para as duas empresas. Duas atualizações com mudanças após essa alteração registraram idades de 26,70 e 26,93 s.

Na rodada anterior do site oficial, a Central de Estoque da Chevrolet levou 8,41 s, Produtividade de novembro com o gerente levou 12,46 s e Visitas levou 5,17 s com Master. Giro mostrou linhas aos 5,00 s e a consulta de consolidado ainda estava em andamento. A configuração de módulos da empresa matriz precisa estar disponível ao gateway para confirmar a autorização do gerente da Chevrolet. O aceite de cinco segundos para todas as telas, perfis e anos está pendente.

### Produção 2.10.5 em 30/11, revisão `ab6de2f`

Medições em duas sessões reais de gerente, uma por casa. As aberturas frias desativaram o cache HTTP e o service worker. O teste exigiu dados na tela. O período padrão e a ação de aplicar o histórico integral foram medidos separadamente.

| Casa e tela | Ação | Maior tempo observado |
|---|---|---:|
| Transmissão, Produtos | Abertura fria no período padrão | 4,14 s |
| Transmissão, Produtos | Aplicar todo o histórico | 1,27 s |
| Transmissão, Produtos | Abas e paginação após aplicar o histórico | 1,38 s |
| Transmissão, Estoque | Abertura fria da visão geral de 3 meses, cinco medições | 2,37 s |
| Chevrolet, Visitas | Abertura fria da lista gerencial, duas medições | 3,86 s |
| Chevrolet, Clientes | Abertura fria no recorte padrão, duas medições | 4,57 s |
| Chevrolet, Estoque | Abertura fria da visão geral de 3 meses via API de origem | 10,44 s |
| Chevrolet, Central de Estoque | Abrir a tabela consolidada a partir da visão geral | 8,71 s |
| Chevrolet, Produtividade | Abertura fria de novembro de 2026 | 13,39 s |
| Chevrolet, Giro | Abrir a partir da Central com o gerente | Sem linhas ao fim de 50 s |

Na Transmissão, a maior idade da origem na exibição foi de 33,13 s em Produtos e 31,51 s em Estoque. As respostas legadas da Chevrolet e a lista de visitas não fornecem a mesma medição da leitura na origem. No primeiro roteiro de Produtos, o medidor perdeu o botão do filtro. A repetição confirmou o histórico no pedido HTTP, a resposta 200 e os indicadores em cada aba.

O gateway agrupa as consultas de permissão e exige a empresa correspondente ao perfil. Na Chevrolet, o gerente continua consultando Estoque pelo caminho anterior enquanto o serviço não consegue verificar a configuração de módulos. Uma conta da matriz, sem módulos marcados, foi proposta e ainda não foi criada. Produtos da Transmissão voltou a incorporar as alterações lidas do RSYS após a retirada do índice secundário inválido da cópia local na VPS. A correção foi exercitada primeiro numa cópia isolada. Passaram 45 testes do serviço de relatórios, 18 de acesso e integração do gateway e 12 de entrada e visitas gerenciais.

No Giro da Chevrolet, o navegador do gerente recebeu HTTP 404 nos caminhos de contingência `/estoque/giro` e `/estoque/consolidado`. O caminho de Estoque paginado usado pela Central respondeu 200. Em Produtividade, a resposta mensal da API levou 11,60 s. Esses casos permanecem abertos.

### Estoque em produção em 30/11/2026 · portal 2.10.6

O site oficial serviu a revisão `b6f5d85`. A conta técnica da matriz 1004 foi criada no portal com sete módulos desligados e nenhuma filial. A configuração da empresa retornou Operacional habilitado. Ao solicitar dados de Estoque com a própria conta técnica, o gateway devolveu HTTP 403 tanto para a empresa 1004 quanto para a 10041. A conta técnica só consulta a configuração da matriz. O gateway confirma separadamente a sessão, o perfil, a filial e a permissão individual do gerente.

Na primeira rodada em produção, cinco aberturas frias da visão geral da Chevrolet levaram de 1,79 a 3,69 s. Uma primeira troca para seis meses retornou HTTP 503. O processo de Estoque passou a preparar sequencialmente os três períodos disponíveis da Chevrolet após sincronizar a origem, na revisão `c314cd9`. O limite de validade continua em 60 s a partir da leitura na origem.

As medições finais usaram duas sessões reais de gerente em paralelo, com cache HTTP desativado e service worker ignorado nas aberturas. A visão geral oferece 3, 6 e 12 meses.

| Casa e ação | Medições | Maior tempo até a tela utilizável | Maior idade da origem |
|---|---:|---:|---:|
| Chevrolet, abertura fria em 3 meses | 5 | 2,88 s | 41,45 s |
| Transmissão, abertura fria em 3 meses | 3 | 2,83 s | 26,90 s |
| Chevrolet, selecionar 6 meses | 1 | 0,75 s | 32,13 s |
| Chevrolet, selecionar 12 meses | 1 | 1,13 s | 33,39 s |

A API retornou HTTP 200 nas dez ações. A resposta dos filtros de 6 e 12 meses identificou a empresa 10041 e as filiais 2 e 3. Nas cinco aberturas finais da Chevrolet, a requisição de Estoque levou no máximo 744 ms, com até 514 ms de autorização e até 1 ms de transferência após o início da resposta. A thread principal acumulou até 842 ms de trabalho medido.

O processo de Estoque usou 21,54 segundos de CPU nos primeiros 72,22 segundos após a reinicialização, incluindo as medições e a sincronização. Os picos registrados pelo systemd foram 506 MiB no processo de Estoque e 60 MiB no gateway. A captura das duas empresas ocupava 134 MiB em disco. Central de Estoque, Giro e Produtividade têm consultas próprias. As medições anteriores dessas telas continuam registradas acima.

### 30/11/2026 — Giro da Chevrolet, gerente, portal 2.10.7

No portal oficial, o caminho configurado do Giro devolvia HTTP 404. A tabela ainda estava vazia aos 50,07 s. A revisão `526b03f` consulta a base incremental de Estoque na VPS e entrega o resumo do período e a página solicitada. A consulta ao RSYS confirmou 113.062 combinações de filial e produto. As quatro contagens coincidiram (2.668 atendendo, 1.452 em alerta, 101.493 em ruptura e 7.449 em excesso), assim como as chaves, saldos, valores e vendas dos quatro primeiros registros.

Três rodadas no navegador autenticado da Chevrolet, com a mesma sequência de navegação. Cada rodada começou com a abertura fria de Estoque e depois o clique na aba Giro. Tempos até os indicadores e as linhas estarem disponíveis, em segundos.

| Ação | Rodada 1 | Rodada 2 | Rodada 3 | Maior idade da origem |
|---|---:|---:|---:|---:|
| Abrir Estoque, Visão geral | 4,779 | 2,583 | 2,494 | 50,15 s |
| Abrir Giro, indicadores e primeiras 50 linhas | 2,457 | 0,854 | 0,967 | 56,60 s |
| Ordenar por vendas | 1,274 | 0,791 | 1,007 | 51,84 s |
| Exibir as primeiras 100 linhas | 1,336 | 0,963 | 1,166 | 52,82 s |

O período oferecido pelo Giro da Chevrolet é de três meses. A janela de análise e a ação de exibir todos os registros usam a consulta completa. Os tempos da tabela cobrem as operações indicadas. O serviço de Estoque nas duas empresas atingiu 519,13 MiB e o gateway 63,20 MiB desde sua respectiva inicialização.

Na mesma investigação, a Central levou 9,107 s no portal e a Produtividade mensal 13,371 s. Na comparação das consultas à origem, a central passou de 5,819 s para 3,116 s e a leitura de atividades de 8,805 s para 5,073 s. A página e os totais da Central coincidiram, e as duas consultas de atividades retornaram as mesmas 12.309 linhas, incluindo repetições. Esses testes de SQL precedem o teste da R19 no Windows e o aceite em navegador dessas duas telas.

### 30/11/2026 — R19 em produção, Central e Produtividade da Chevrolet

O instalador do Windows aprovou a cópia isolada na porta 5002, trocou o serviço e verificou a Central e a exigência de sessão na Produtividade. No teste isolado, as duas leituras da Central levaram 4.284 ms e 320 ms e retornaram 56.544 produtos. O portal oficial serviu a revisão `526b03fae4ae6ad70964ad6db00b355679061468` (2.10.7). A resposta mensal em produção identificou a R19. O contrato da Central continua identificando a R15 de Estoque.

Medições no navegador autenticado como gerente da Chevrolet (empresa 10041, filiais 2 e 3). Cada rodada começou com o cache HTTP e o service worker desativados na abertura de Estoque. O clique em Central exigiu a resposta paginada e a página disponível para exportação. A navegação direta para Produtividade voltou a desativar o cache do navegador e exigiu o resumo e o gráfico de conferência visíveis. A idade foi calculada com `origem_dados` retornado pela API, no instante em que a tela ficou pronta.

| Ação | Antes | Quatro rodadas em produção com R19 | Maior idade da origem |
|---|---:|---|---:|
| Abrir a Central a partir de Estoque | 9,107 s | 2,192 / 1,904 / 2,103 / 2,080 s | 52,014 s |
| Abrir Produtividade de 01 a 30/11 com navegador frio | 13,371 s | 4,464 / 4,670 / 4,244 / 4,339 s | 52,759 s |

A Central informou 56.544 produtos nas quatro rodadas. A Produtividade passou de 246 para 247 linhas por dia e responsável entre a primeira e a última leitura. Na última rodada, o Giro abriu em 985 ms com dados de 38,792 s.

Na troca para Atividades, algumas tentativas do controlador de mouse expiraram sem mudar a aba. Em uma aba adicional o controlador também registrou uma troca de 5,272 s. No diagnóstico, uma tentativa não entregou nenhum evento de mouse ao documento. Repetimos o teste em primeiro plano, registrando o evento no botão e verificando a seleção e a presença dos registros. As seis aberturas por mouse com entrega confirmada levaram 513, 255, 189, 119, 101 e 101 ms. Essas medições cobrem a consulta mensal padrão e as ações registradas. A consulta de Produtividade para vários anos e outros filtros não foi cronometrada neste aceite.

### 30/11/2026 — Todo o histórico de Produtividade por filial da Chevrolet

O critério de aceite é consultar uma única filial física do RSYS por vez e apenas os anos com atividade daquela filial. O teste anterior que começou em 1900, juntou as filiais 2 e 3 e recebeu HTTP 504 foi descartado do aceite.

Na empresa BI 10041, consultamos separadamente para cada filial os anos e os extremos das datas em `AppLogistica.Separacao.DataCadastro`, `AppLogistica.Alocacao.DataCriacao` e `dbo.LogUsuario.DataMovimento` (inclusão de NF). Na filial 2 houve guarda em cada um dos seis anos consecutivos de 2021 a 2026. A primeira alocação foi em 07/04/2021 e a última em 30/11/2026. Na filial 3 as três fontes não tinham registros. Nesse caso não há período a consultar.

Em produção, o gerente da Chevrolet aplicou o filtro `cod_empresa_bi=10041&cod_empresa=2&data_ini=2021-04-07&data_fim=2026-11-30`, com cache HTTP e service worker do navegador desativados. A resposta HTTP 200 identificou exclusivamente a filial 2. As 9.868 linhas por dia e responsável continham exatamente os anos 2021, 2022, 2023, 2024, 2025 e 2026.

| Ação no navegador autenticado | Tempo em uma medição | Meta |
|---|---:|---:|
| Aplicar o filtro até exibir os gráficos da Visão geral | 52,058 s | 5 s |
| Abrir Atividades por dia e responsável com a consulta já carregada | 9,744 s | 5 s |

O navegador registrou 41,890 s do envio HTTP ao primeiro byte e mais 8,796 s de transferência. O corpo tinha 128.157 bytes comprimidos e 4.124.618 bytes descomprimidos. A resposta desse recorte não informou a hora de leitura na origem nem o tempo exclusivo de SQL. Esta medição corresponde à aplicação do filtro no portal já aberto.

### 01/12/2026 — Cotações Abertas

O portal passou a consultar a projeção do primeiro resultado da procedure de cotações diretamente no RSYS, por uma rota autenticada no gateway. O caminho rápido aceita até 32 datas consecutivas. Intervalos maiores mantêm a integração anterior. A consulta de janeiro a dezembro de 2026 excedeu o limite da rota nova durante o ensaio isolado.

A comparação com a procedure na mesma transação, de 01 a 15/11, conferiu as multiplicidades e os campos principais, incluindo a margem. Na Transmissão, as 294 linhas coincidiram e a leitura caiu de 2,424 s para 0,351 s. Na Chevrolet, as 2.791 linhas coincidiram e o tempo caiu de 4,982 s para 1,112 s.

No portal 2.10.12, com cache HTTP e service worker desativados, a Chevrolet abriu o formulário em 0,748, 0,754 e 0,746 s. Depois de selecionar 01 a 30/11 e ativar o botão Aplicar pelo DOM, a tabela ficou visível em 4,655, 3,526 e 4,805 s. As três respostas foram HTTP 200 e transferiram cerca de 227 KB cada. A segunda página mostrou as linhas 51–100 de 5.772. O relógio iniciou no clique para o tempo da consulta e na navegação para o tempo do formulário.

Na versão 2.10.13, o navegador voltou à tela de entrada ao consultar com uma sessão que o servidor já havia encerrado. A rota pública também retornou 401 sem sessão. A verificação de novembro na Transmissão pelo navegador ficou pendente de uma nova sessão. O teste de um mês não comprova a meta de cinco segundos para todo o histórico.

### 02/12/2026 — Migração da API Windows para a VPS

A meta é remover o processamento de todas as telas de `api_sql_server.exe`. O lado da loja mantém o RSYS como origem dos dados e o transporte necessário. A VPS recebe as alterações, mantém as réplicas e atende o portal. As telas já preparadas devem consultar a réplica sem abrir uma leitura no RSYS a cada acesso.

O detalhe de vendedor publicado no portal 2.12.13 (`e92e468`) usa a réplica de Produtos para devolver contagens e rankings pelo gateway, com acesso Master ou Gerencial. Em três consultas do histórico completo sobre as cópias reais na VPS, o vendedor 63 da Transmissão levou 0,314–0,729 s e o vendedor 47 da Chevrolet levou 1,145–2,737 s. As contagens, devoluções e valores dos rankings coincidiram com uma apuração independente das linhas replicadas. A API interna de produção retornou o histórico desses dois vendedores em 1,670 s e 2,331 s. No navegador autenticado Master, com o período padrão, o intervalo do clique ao detalhe visível foi 1,307 s na Transmissão e 1,103 s na Chevrolet. A abertura do Dashboard com o histórico completo continua dependendo da carga de Pedidos e Comissões.

A versão 2.12.14 (`ae1b107`) iniciou a paginação do Giro da Chevrolet pela VPS. A API retornou a primeira, a segunda e a última página dos 113.070 itens em 0,236, 0,195 e 0,239 s, com os mesmos totalizadores e sem repetição entre páginas. Com sessão Master no navegador, a abertura levou 2,029 s e a segunda página 1,263 s. A análise de Giro ainda usa a consulta completa anterior.

A versão 2.12.15 (`4ec1ff3`) ativou a Central preparada na Chevrolet. A réplica devolveu 56.548 produtos no Consolidado e 113.096 registros no Detalhado. Os filtros físicos retornaram 56.548 registros na filial 2 e 66 com estoque na filial 3. A comparação da rotina otimizada com a anterior, sobre a mesma leitura, coincidiu nos totais, itens e opções nos cinco recortes verificados. Em duas rodadas autenticadas como Master, após a otimização, o Consolidado ficou visível em 2,514 e 2,783 s a partir do clique. O Detalhado levou 3,030 e 3,061 s. As quatro ações passaram pela rota preparada com HTTP 200. A Central da Transmissão aguarda uma nova cópia. Seu catálogo expirou após o RSYS registrar uma atualização em `ParamControle`, sem discriminar quais colunas mudaram. A consulta de custo depende de `QtdCasasCusto`. A recaptura gravará o candidato em pasta separada depois das cargas já agendadas, para evitar duas extrações históricas simultâneas.

A consulta do Estoque Retroativo passou a reutilizar o cálculo de preço quando os parâmetros são iguais. As 59.093 linhas da Transmissão coincidiram campo a campo antes e depois nas datas 10/01/2001, 31/12/2016 e 02/12/2026. A rota interna em produção entregou essas três consultas em 1,210, 1,162 e 1,179 s. Na sessão Master, do clique até a tabela, foram 3,286, 2,967 e 3,007 s com HTTP 200 nas três datas. A versão candidata 2.13.1 (`c35fd98`) abre o Estoque Retroativo da Chevrolet na filial física 2 e permite consultar a filial 3 separadamente ou reunir as duas. A tela foi testada com as duas filiais e a publicação aguarda a réplica da Chevrolet.

A versão 2.13.1 (`c35fd98`) foi publicada após a conciliação do Estoque Retroativo da Chevrolet. A API interna retornou 61.684 produtos nas duas filiais, com horário de origem de 7,67 a 13,92 s. Na sessão Master, da consulta à tabela com busca disponível, 30/06/2001 e 02/12/2026 levaram 3,957 s e 3,627 s na filial 2 e 3,020 s e 2,715 s na filial 3. A data de 30/06/2001 é a primeira com movimento na réplica da Chevrolet. A filial 3 tem saldos no catálogo e não tem movimentos históricos próprios nessa réplica. O teste foi feito por filial física, com cache normal dos arquivos estáticos.

A versão 2.13.0 (`949b100`) publica o Giro paginado da Transmissão e abre o Giro da Chevrolet pela VPS para os demais perfis com acesso operacional. Na Transmissão, saldo, valor de estoque, vendas e custo coincidiram com uma consulta direta ao RSYS em oito produtos. A rota interna devolveu 59.070 produtos em 3, 6, 12 meses e em todo o histórico, este último em 219 ms. No navegador Master, a abertura de três meses levou 1,162 s, a segunda página 1,076 s e a mudança para doze meses 1,279 s. As três ações passaram pela rota preparada com HTTP 200. A tela ainda oferece 3, 6 e 12 meses. O painel de análise continua no caminho anterior. O teste do perfil operacional da Chevrolet abriu a rota preparada e confirmou que a página deixa de exibir os dados após HTTP 403. A abertura em sessão real desse perfil permanece pendente.

O candidato do Giro calcula os gráficos, alertas, rankings e distribuição de estoque na VPS. O volume mensal de vendas vem da réplica de movimentos e mantém o mês de cada baixa ou devolução. As compras são agrupadas na réplica retroativa, e a classificação ABC usa o catálogo conciliado. A interface candidata oferece “Todo o histórico” nas duas casas quando a análise preparada está ativa.

Em cópias reais na VPS, a parte do cálculo baseada nos movimentos e no saldo levou 0,666 s na Transmissão, com 59.070 produtos e 307 meses. Na Chevrolet, incluindo a primeira página e os indicadores gerais, levou 2,672 s no consolidado e 1,743 e 0,595 s nas filiais 2 e 3. A filial 3 tinha produtos em estoque, sem vendas no recorte. A preparação local das compras levou 1,952 e 2,585 s em cópias reais dos dois arquivos de movimentos. O teste de desempenho usou cópias isoladas. Com compras e classificação, a consulta completa nessas cópias levou 1,342 s na Transmissão, 3,732 s na filial 2 da Chevrolet, 2,050 s na filial 3 e 3,950 s no consolidado. O teste usou os códigos de operação lidos no RSYS e ajustou apenas os marcadores de elegibilidade e data nas cópias. A ativação do painel na Transmissão ainda depende da recaptura da Central.

A versão 2.13.2 (`40ae2eb`) ligou todo o histórico e o painel de análise da Chevrolet à VPS, com filtro por filial física. Na sessão Master, a lista e a análise levaram 1,374 s e 4,034 s na filial 2 e 1,442 s e 2,741 s na filial 3. A API usou o catálogo conciliado das duas filiais. Uma abertura interna durante o reinício do serviço levou 5,312 s na filial 2. Uma atualização do painel no navegador apresentou erro após a primeira abertura. No mesmo período, o coletor registrou uma falha intermitente ao conectar ao SQL. O coletor do Estoque Retroativo voltou a tentar a abertura da conexão uma vez quando a falha é transitória, mantendo o marcador anterior se o ciclo falhar.

A versão 2.13.3 (`6376b2c`) corrigiu o fechamento do painel, que podia manter a camada modal após a animação. No reteste Master, a lista e a análise de todo o histórico levaram 2,716 s e 3,650 s na filial 2 e 1,955 s e 2,807 s na filial 3. Em ambas, fechar a análise devolveu o acesso aos filtros sem recarregar a página. Os atualizadores do Estoque Retroativo das duas casas fizeram três ciclos seguidos com sucesso após a instalação da repetição de conexão.

A versão 2.13.4 (`ee47412`) ativou o Assistente de Estoque preparado na Chevrolet. O servidor compõe o contexto e as ações a partir do catálogo e dos movimentos replicados. O navegador recebe o contexto e páginas de 50 ações, sem consultar os caminhos antigos do catálogo e do giro. Em cópias reais, foram lidas 113.070 posições de estoque e cerca de 31 mil agrupamentos por produto, dia e filial. A contagem de vendas do Assistente usa a quantidade movimentada. Na procedure anterior, `saida_venda` é custo de mercadoria, apesar de a interface usar o campo como quantidade.

A primeira rodada autenticada levou 5,266 s para os insights. O gateway passou a preparar o resultado na VPS e reaproveita o cálculo enquanto a versão e a data civil coincidem. Na sessão Master, três novas aberturas da primeira página levaram 1,017, 1,038 e 1,040 s. A segunda página levou 1,139, 1,049 e 1,038 s. Os testes cobriram a tela e a paginação, com envio de pergunta exercitado em teste automatizado. A ativação na Transmissão depende da Central conciliada. O gateway teve pico de 250,4 MB na VPS após o ajuste. A comparação de memória no Windows segue pendente.

O log dedicado aos dois encaminhamentos Nginx para o executável Windows registrou duas tentativas canceladas para `openapi.json` e zero chamadas de relatórios nas 24 horas verificadas. A observação cobre esse encaminhamento. A validação por tela, os demais acessos ao Windows e a comparação de memória continuam pendentes.

O portal 2.11.5 usa a réplica para Cotações Abertas por período e para o histórico paginado nas duas filiais. Produtos também usa a réplica nas duas casas. Estoque e Produtividade têm rotas preparadas, mas ainda é preciso verificar as rotas auxiliares e os caminhos de contingência de todos os perfis.

A API de compatibilidade na VPS carrega os módulos da R19 conferida pelo manifesto, usa o túnel privado para os dois bancos e limita as consultas a uma de cada vez. O inventário local lista 42 rotas GET. O inventário confirma o contrato registrado, não garante fonte disponível ou equivalência de dados para cada rota. O serviço roda em loopback e as rotas liberadas no endereço existente são declaradas em `deploy/api-vps/rotas-nginx.conf`, incluído em `api-rsys` e `fyview-demo-ip80`. O segundo é o servidor HTTP que o proxy do portal usa pelo IP da VPS. As respostas das rotas liberadas incluem `X-Pelegrini-Execucao: VPS`.

| Família | Situação verificada |
| --- | --- |
| Comissões e Pedidos em aberto | As três rotas existentes passaram à VPS. No recorte de 27/11, as respostas pelo endereço de produção retornaram 13 registros de Comissão da Transmissão, 9 da Chevrolet e 2 pedidos em aberto da Transmissão. O serviço isolado também retornou pedidos da Chevrolet. O encaminhamento anterior não respondeu no prazo da comparação. No navegador autenticado da Chevrolet, o recorte de dezembro exibiu a tabela após 8,18 s. As duas solicitações desta medição retornaram HTTP 200 pelo proxy do portal. |
| Pedidos faturados e itens de Produtos do Dashboard | Os caminhos padrão e as variantes Chevrolet foram encaminhados à API da VPS nos dois servidores HTTP. Confrontamos a filial e duas páginas distintas para os caminhos padrão. A API ainda consulta o RSYS pelo túnel. |
| Devoluções e totalizadores legados | As chamadas a `devolucoes`, `totais` e aos caminhos `/total` de Pedidos, Produtos e Devoluções passam pela VPS. A configuração de origem dessas rotas continua ausente e elas preservam o retorno 404, sem fabricar dados. `agrupado`, `clientes/analise`, `vendas-produtos-clientes` e `venda-conjunta` também estão sem fonte no pacote verificado. |
| Vendas perdidas | A lista e o resumo foram encaminhados à VPS. No recorte de 26 a 28/11 a Transmissão retornou um registro; no recorte de 23 a 28/11 a Chevrolet retornou uma lista vazia. A tela autenticada da Chevrolet exibiu zero no recorte de dezembro. |
| Financeiro | A configuração R19 disponível não mapeia as fontes do Financeiro. DRE e Resumo retornaram erro no serviço isolado. Reconciliar cada fonte e a filial antes de publicar. |
| Estoque, Giro e Produtividade | Inventariar e testar as rotas de detalhes, filtros, histórico e contingência além das visões já servidas pela VPS. |

#### Réplica de Pedidos em Aberto

O RSYS usa a mesma seleção de pedidos pendentes na Transmissão e na Chevrolet. O formato da resposta muda de 36 para 32 campos. A VPS aplica os filtros de operação e situação e cruza os pedidos com clientes, cidades e vendedores. O SQL Server entrega campos brutos por filial em faixas de até 5.000 chaves. A busca dos limites aproveita o índice de faturamento de cada casa e resolve a filial vazia sem percorrer a chave primária das outras filiais.

No recorte de 24/11 até o início de 02/12/2026, os 8 pedidos da Transmissão e 130 da Chevrolet coincidiram campo a campo com as duas procedures. A filial física 3 retornou zero pedidos no recorte. A VPS aplicou Change Tracking e leu as amostras conciliadas no armazenamento local em 0,98 ms e 4,15 ms. A leitura da página preserva a data final exclusiva e só libera dados conciliados com menos de 60 segundos de idade.

O coletor retoma pelo último intervalo gravado e reconcilia exclusões, faturamentos, reaberturas e alterações de cadastro. A carga histórica de três filiais está na fila após a captura de duplicatas. A atualização periódica só consulta o RSYS quando a filial tem sua primeira cópia conciliada.

A rota protegida `/api/comercial/preparado/pedidos-abertos` foi instalada com a permissão do módulo Comercial e as filiais físicas de cada casa. Sem sessão retorna HTTP 401. A preparação local retorna HTTP 503 enquanto a base necessária aguarda carga ou atualização. A rota envia os totais em centavos por vendedor e preserva o último dia do filtro, assim como a API de compatibilidade.

No recorte de 24/11 a 02/12/2026, inclusive, os totais dos 12 pedidos da Transmissão e 197 da Chevrolet coincidiram com as procedures. A primeira resposta interna levou 19,05 ms e 20,18 ms. As respostas seguintes levaram até 2,14 ms. O ensaio de um único dia com filtro de operação também coincidiu. O frontend candidato usa os totais com `VITE_PEDIDOS_ABERTOS_PREPARADOS`, sem repetir o carregamento das comissões a cada atualização de pedidos. A versão publicada do portal permanece com a rota de compatibilidade enquanto a réplica histórica é carregada.

#### Apuração de Comissões

A apuração na VPS lê pedidos faturados e notas de devolução em páginas de até 5.000 registros, por filial e intervalo de faturamento ou movimento. Ela totaliza por dia e vendedor e aplica as metas, impostos, devoluções, custos e prazos médios dos procedimentos do RSYS. Os cálculos preservam as casas decimais do SQL Server, incluindo o corte das divisões e o arredondamento para centavos antes do cálculo da margem.

As 78 combinações de meta e vendedor retornadas pelo RSYS em maio de 2016 e entre 24/11 e 02/12/2026 coincidiram nos 35 campos em três configurações de dedução, imposto, margem e dias úteis. O cálculo local das amostras levou até 0,65 ms. A consulta antiga da Chevrolet também retornou oito linhas de metas da Força P. no recorte de 2016. O coletor seleciona apenas as filiais da casa. As tabelas de faturamento e devolução já têm Change Tracking. Metas e itens de metas ainda não têm rastreamento. A carga e a atualização dos totais diários de todo o período seguem pendentes.

A réplica grava a contribuição de cada documento junto aos totais por dia e mês. Alterações, mudanças de data e exclusões atualizam as duas granularidades na mesma transação. A leitura usa totais mensais nos meses inteiros e totais diários nas pontas do intervalo. A classificação da operação é aplicada sobre os totais locais com o cadastro da mesma versão. A carga tem lotes de tamanho ajustável e usa o índice da origem para pular intervalos vazios, inclusive após o lançamento mais antigo datado de 1900 na Transmissão.

A amostra gravada na VPS preservou os 35 campos do RSYS em 26 linhas da Transmissão e 19 da Chevrolet, a partir de 2.353 registros brutos. As consultas locais levaram 4,20 e 6,79 ms. A consulta incremental de Pedidos e Notas Fiscais foi exercitada nas duas bases. O serviço inicial e as duas rotinas de atualização estão instalados. A carga aguarda Pedidos em Aberto para manter uma captura histórica por vez no servidor. A ativação do rastreamento de metas fica no início da carga.

A rota `/api/comercial/preparado/comissoes` está publicada com acesso limitado às filiais e aos perfis autorizados no Comercial. Ela combina a apuração e o total de pedidos em aberto por vendedor em uma resposta, com a data da mais antiga das duas réplicas. A consulta responde HTTP 503 enquanto uma das réplicas está incompleta ou desatualizada. A interface candidata usa a rota com `VITE_COMISSOES_PREPARADAS`. A ativação depende da conclusão das duas cargas e da conferência do histórico no navegador.

O Dashboard candidato passou a compartilhar a consulta autenticada da tela de Comissões. Os padrões conferidos no RSYS para as duas casas são deduzir devoluções, calcular a base da comissão sem ST e retornar margem. O Dashboard preserva os seus ajustes de receita por filial e recusa uma apuração vencida. No teste da Chevrolet com um intervalo de fevereiro de 2002 a dezembro de 2026, a interface consultou apenas a rota de comissões preparada para esse cálculo. Outro teste confirmou que uma resposta com 61 s de idade é recusada sem solicitar as antigas páginas de Produtos ou a comissão anterior. Os 65 testes de Comissão e Dashboard passaram. A opção permanece desligada em produção até as réplicas estarem prontas. Os Pedidos que alimentam metas e outros indicadores do Dashboard ainda precisam migrar.

| Visitas, configurações e serviços integrados | Auditar os fluxos que já usam serviços independentes, incluindo as operações de escrita. |

A API de compatibilidade tira o tratamento em Python do executável para as rotas liberadas, mas ainda executa as procedures de origem pelo túnel. Para encerrar a migração, conferir as cargas frias e os intervalos históricos por filial e perfil, confirmar que a API Windows não recebe tráfego do portal, medir o custo das leituras na origem e comparar a memória do Windows com a medição anterior. A redução do pico de RAM ainda não foi medida.

#### Pedidos faturados e devoluções

O cálculo candidato separa a leitura dos campos brutos e a apuração de vendas, devoluções, descontos, custos e margem na VPS. Em 26 e 27/11/2026, os 35 campos coincidiram com `sp_api_pedido_venda` na mesma transação do RSYS. Foram 107 registros da Transmissão e 356 da Chevrolet, filial 2. O cálculo local levou 2,81 e 8,10 ms, respectivamente, depois da leitura. A carga histórica, a atualização incremental e o uso pelas telas comerciais ainda estão pendentes.

A carga privada usa janelas de até 14 dias e pagina pela data, chave da nota e lançamento. Grava as páginas, as metas do mês e o avanço do marcador na mesma transação. A amostra real, com páginas de 200 linhas, preservou o mesmo resultado após salvar e reler 335 movimentos da Transmissão e 661 da Chevrolet. A leitura local completa levou 6,34 e 9,64 ms. A unidade `pelegrini-pedidos-faturados-carga.service` foi instalada e aguarda Comissões reconciliadas nas três filiais. A réplica permanece privada enquanto faltam as mudanças incrementais e a comparação do histórico completo.

A atualização incremental foi instalada e o agendamento aguarda a primeira reconciliação. A rotina substitui a nota pela chave completa, remove a versão anterior de movimentos transferidos e revisa os meses de metas alteradas ou excluídas. A transação inclui o marcador. Na janela real de 120 versões, a rotina encontrou cinco notas da Transmissão e duas da Chevrolet. As linhas relidas coincidiram com o recorte por data no RSYS. O teste de falha no meio da transação preservou o marcador e os registros anteriores. O Change Tracking de metas permanece condicionado à etapa de Comissões e a reconciliação do histórico real ainda não começou.

O coletor da VPS passou a armazenar os totais intermediários de cada nota junto com os movimentos e o marcador. A apuração combina esses totais antes de aplicar a margem e respeita as metas de cada mês. Na amostra de 26 e 27/11, a consulta leu 107 totais em vez de 335 movimentos na Transmissão e 359 em vez de 661 na Chevrolet. Os 35 campos resultantes coincidiram com a apuração dos movimentos brutos. A leitura local em memória levou 1,64 e 4,78 ms, respectivamente. A versão foi instalada antes de a carga inicial ser liberada. Esses tempos não incluem a consulta de todo o histórico, API ou navegador.

A rota interna de pedidos faturados consulta a réplica conciliada por filial física e retorna a página, o total do recorte e a versão da origem. No teste de 650.000 notas sintéticas, as páginas de 50 registros levaram 3,422 s no início, 4,110 s a partir da posição 200.000 e 4,574 s a partir da posição 640.000. A consulta preservou os totais e os testes confirmaram as permissões e a recusa de versões vencidas da réplica. O serviço privado foi instalado e retorna 503 enquanto os dados reais não estiverem prontos. A medição no navegador e a integração das telas continuam pendentes.

O gateway publicou `/api/comercial/preparado/pedidos-faturados` com acesso restrito a Master e gerentes autorizados no Comercial e à filial física solicitada. Os nove testes de autorização passaram. A rota pública respondeu 401 sem sessão para a filial válida e 422 quando a filial não correspondia à casa. A tela Comercial ainda depende da consulta por itens de produto. A rota de notas consolidadas, sozinha, não substitui esse detalhe.

A rota de Pedidos Faturados na VPS aceita `visao=dashboard` e devolve totais do recorte de uma filial física. Ela inclui clientes distintos, movimentos de venda, pedidos distintos e a soma da maior meta de cada mês com venda por código de vendedor. Mantém o mesmo marcador e limite de 60 s da leitura paginada. Em três consultas locais com 650.000 notas sintéticas, retornou 590.910 movimentos de venda, 61.001 clientes e 13 vendedores em 3,770, 3,879 e 3,779 s. A rota instalada recusa chamadas sem sessão, com filial incompatível ou com a réplica pendente.

A Visão Geral candidata da Transmissão usa essa rota com `VITE_DASHBOARD_PEDIDOS_PREPARADOS` para Master e gerentes no recorte da equipe padrão. Ela omite a consulta de pedidos brutos na abertura, mantém o mesmo cálculo de meta diária e usa os totais da réplica quando faltam os indicadores de Produtos. Os testes confirmaram a separação por perfil e filial, a recusa de resposta vencida ou de vendedor fora do recorte e as exclusões de vendas sem pedido, sem valor e da Força P. No ensaio da VPS com 650.000 notas sintéticas e filtro de cinco vendedores, a resposta incluiu 250.000 registros e levou 2,248, 2,302 e 2,874 s.

A mesma opção liga a Visão Geral da Chevrolet à filial física 2. O serviço agrupa o ranking pelos códigos usados no relatório, preserva o código original no vínculo de metas e usa movimentos de venda no total principal. Na versão candidata, a Visão Geral deixa de consultar a lista e os três totalizadores antigos de pedidos, devoluções e produtos. Em 650.000 notas sintéticas na VPS, o recorte de todos os vendedores habilitados retornou 550.000 registros e levou 4,411, 4,392 e 4,039 s. O filtro do vendedor 47, incluindo o código alternativo 85, retornou 100.000 registros em 1,766, 1,770 e 1,627 s. Passaram 38 testes de backend e 42 de interface. O serviço atualizado está instalado e recusa consultas enquanto a réplica estiver pendente. A opção de interface segue desligada em produção. A medição no navegador e a integração da Visão Geral à filial física 3 continuam pendentes.

O coletor de Pedidos Faturados agora grava uma tabela compacta para o Dashboard na mesma transação das notas, metas e marcador. Isso permite consultar os valores e códigos dos vendedores sem extrair esses campos do JSON de cada nota a cada busca. Nas mesmas 650.000 notas sintéticas, a consulta de todos os vendedores caiu de 4,731–4,799 s para 2,342–2,541 s, com os mesmos totais e registros. Para o vendedor 47, caiu de 1,650–1,754 s para 0,811–1,020 s. A atualização local de um arquivo existente levou 7,091 s e o teste confirmou a retomada e a reversão conjunta das notas e do marcador. Os 38 testes passaram. O coletor e a API foram atualizados na VPS antes da captura real de Pedidos Faturados. Esses tempos são da consulta local e ainda não medem a abertura da tela.

Em 02/12, os registros dos dois endereços de Nginx mostraram três chamadas a `/pelegrini/operacional/estoque/visao-geral` pelo encaminhamento legado, todas com HTTP 504. No dia anterior houve uma chamada HTTP 200 a `/pelegrini/operacional/estoque/consolidado`. A variante de Visão Geral da Chevrolet para perfis diferentes de Master e Gerencial ainda aponta para a API anterior na interface.

O portal `2.12.8`, revisão `6aac98d7a743110915036a7f365a48900a381bd5`, passou a encaminhar a Visão Geral da Chevrolet à VPS também para os demais perfis. A autorização do gateway exige a filial, o módulo Operacional da empresa e a permissão individual. A regra de acesso por configuração da matriz conserva seu escopo gerencial. Os testes verificaram a consulta de vendedor com permissão explícita da empresa, a recusa sem permissão e o descarte de dados de outra casa. Três testes antigos de renderização falharam igualmente na revisão anterior.

Com a sessão Master e o cache normal do navegador, o texto de todo o histórico apareceu em 1,704–2,012 s na Transmissão, com 59.070 produtos, e em 2,007–2,059 s na Chevrolet, com 56.548 produtos. Foram três aberturas por casa, todas com HTTP 200 pela rota preparada e verificação das filiais físicas 1 e 2. A nova cobertura dos demais perfis foi verificada por testes de autorização. A medição em uma sessão real desses perfis segue pendente.

O Nginx agora registra as chamadas encaminhadas ao executável em `/var/log/nginx/pelegrini-api-windows.log`. O arquivo inclui rota reconhecida, método, status e duração, sem endereço do usuário nem parâmetros. O registro foi aplicado aos dois endereços que encaminham `/pelegrini/`. As rotas já servidas pela VPS ficam fora desse arquivo. A auditoria cobre as chamadas que passam por esses endereços. Antes de desligar o executável, resta conferir também os serviços e clientes que o acessam diretamente.

O teste de linhas de Produtos comparou chaves, quantidade e valor líquido por filial. Em 27/11 as duas fontes coincidiram, com 135 linhas na Transmissão e 373 na Chevrolet. A Transmissão também coincidiu em 03/11/2020 e 26/11/2026. Na Chevrolet, a segunda conferência isolou a filial física 2. Em 03/11/2021, 26/11/2026 e 27/11/2026, coincidiram 297, 288 e 373 itens, respectivamente, pelas chaves de movimento, quantidade, venda, devolução, valor líquido e custo. A resposta antiga de toda a casa incluiu um item da filial física 80 na primeira data e dois na segunda. A equivalência fica comprovada para a filial 2 nesses recortes. O escopo das demais filiais e dos totais consolidados exige conferência própria. A consulta paginada de linhas da réplica foi implementada e testada em homologação, mas não foi ligada ao Dashboard. O consumo de linhas do Dashboard e da Comissão depende de reproduzir os registros da API de origem antes de abandonar a leitura pelo túnel.

A consulta candidata do detalhamento de Receita usa os itens preparados de Produtos. O SQL aplica o período, vendedor, cliente, tipo e busca, calcula a receita e as contagens do recorte e devolve a página ordenada. Na VPS, com 2.176.660 itens sintéticos e páginas de 50 linhas, a primeira página levou 0,696 s. A página na posição 2.000.000 levou 2,246 s, a busca por marca 1,308 s e a página de devoluções na posição 100.000 levou 0,309 s. Os 22 testes de Produtos e HTTP passaram. A interface candidata está ligada à consulta com a opção `VITE_DASHBOARD_RECEITA_PREPARADA`. A busca, a ordenação e a paginação são feitas na VPS. O botão de exportação envia o mesmo recorte à VPS, acompanha a geração em segundo plano e baixa o Excel pronto. Os 41 testes do Dashboard e do modal passaram, incluindo a segunda página e o download gerado pelo servidor. A opção foi ativada em produção na versão 2.12.10 e permanece ativa na 2.12.11. O carregamento inicial das outras fontes do Dashboard continua em migração.

Com o mesmo conjunto de itens da réplica, a consulta candidata e as funções do portal atual coincidiram em 1.280 chaves e valores, com os filtros padrão da filial, de vendedor e de devoluções. Foram comparados 03/11/2020 e 26–27/11/2026 na Transmissão e 03/11/2021 e 26–27/11/2026 na Chevrolet. A diferença nos totais foi zero nos 12 recortes.

Em cópias completas na VPS, a Transmissão apresentou 290.949 itens no escopo do detalhe, de uma base com movimentos desde 02/05/2001, e a Chevrolet apresentou 1.313.470, de uma base com movimentos desde 02/02/2002. As primeiras páginas por data levaram 0,562 s e 1,738 s. As páginas finais por valor levaram 0,572 s e 2,743 s. Os tempos cobrem a consulta dos totais e da página de 50 itens, antes da rede e da renderização. Na cópia real da Chevrolet, a geração do Excel completo na VPS levou 62,69 s, usou até 579 MiB de memória residente no processo de teste e produziu 76.918.448 bytes. A conferência do arquivo contou 1.048.575 itens na primeira aba e 264.895 na segunda, preservando o total de 1.313.470. A criação do arquivo percorre a mesma consulta ordenada da tabela. Os 23 testes de Produtos e HTTP incluem versão desatualizada, ordem, divisão em abas e texto de origem que começa com sinal de igual. A API candidata retorna o identificador imediatamente e entrega o arquivo apenas à conta e à casa que pediram o recorte. No ensaio HTTP isolado com a cópia real, a solicitação retornou em 33 ms, a planilha ficou pronta em 66,46 s e o download em loopback levou 0,061 s. O arquivo contém os 1.313.470 itens nas duas abas esperadas. Outra conta recebeu HTTP 404 ao consultar o identificador. Os 10 testes do gateway e 24 testes de Produtos e HTTP passaram. O ensaio local desativou a verificação de idade exclusivamente na cópia isolada.

O serviço `pelegrini-produtos-vps` foi publicado na VPS com as duas réplicas completas e atualização pelo túnel privado. Os dois gateways encaminham Produtos e Receita para a mesma instância. O serviço anterior de Produtos foi desativado depois da troca para evitar leituras duplicadas no RSYS. Em produção, a primeira página de todo o histórico respondeu internamente em 0,520 s na Transmissão e 1,615 s na Chevrolet, com idade de 11,75 e 9,77 s, respectivamente. O POST público de exportação sem sessão respondeu 401.

No navegador com sessão Master, o detalhe de Receita de 01 a 02/12 levou 4,673 s na Transmissão, com 208 itens, e 4,768 s na Chevrolet, com 798. Após a correção do fechamento do detalhe na versão 2.12.11, o Dashboard da Chevrolet abriu em 10,335 s e o detalhe em 4,788 s. O fechamento devolveu o acesso aos filtros. O cartão da Chevrolet exibiu R$ 99.918,54 e o detalhe R$ 99.528,54. O detalhe coincidiu nos 798 itens e no valor com a regra anterior do portal aplicada à mesma versão da réplica. A diferença veio integralmente do vendedor 9. O cartão de comissões incluiu R$ 390,00, que correspondem a R$ 468,00 de vendas vinculadas a pedidos menos R$ 78,00 de devolução. O vendedor 9 fica fora da equipe configurada para o detalhe. Uma venda adicional de R$ 550,00 sem pedido vinculado está fora do cálculo. A medição de todo o histórico no navegador segue pendente. O download do histórico completo foi exercitado por HTTP isolado.

A consulta candidata de abertura do Dashboard usa a réplica de Produtos para retornar contagens do período, totais de itens por vendedor e a série diária do mês escolhido. Nas cópias reais, o histórico completo levou 0,329 s na Transmissão e 1,483 s na Chevrolet, com 290.949 e 2.176.481 itens elegíveis, respectivamente. Nos quatro recortes reais comparados, coincidiram os volumes de itens, pedidos e clientes, a receita dos itens e o valor diário do gráfico. Os 25 testes de Produtos e HTTP passaram. A Visão Geral candidata consulta a série e as contagens sob a opção `VITE_DASHBOARD_INDICADORES_PREPARADOS`. Quando há uma versão atual do recorte, a série do servidor alimenta o gráfico e o mapa, e o Dashboard prepara os itens do detalhe ao abrir o vendedor. As contagens preparadas atendem à equipe padrão da Transmissão. A Chevrolet preserva os contadores oficiais de pedidos. Os 49 testes da Visão Geral, do Dashboard e do detalhe de Receita passaram. A opção segue desligada em produção enquanto a abertura ainda precisa das consultas anteriores para metas, comissões e pendências.

Os ajustes de receita também foram preparados na VPS. A Transmissão mantém os valores do CFOP 6.933 por vendedor e a correção pontual do vendedor 63. A Chevrolet mantém o complemento do vendedor 59, com a regra de exclusão de serviços. As tabelas auxiliares são atualizadas junto com os documentos da réplica. Em três consultas isoladas do histórico real, os indicadores, a série diária e os ajustes levaram de 0,318 a 0,413 s na Transmissão e de 1,164 a 1,364 s na Chevrolet. A preparação inicial das duas tabelas auxiliares levou 1,861 e 2,134 s, respectivamente. Passaram 26 testes de Produtos e HTTP e 47 testes de interface e regras de comissão. A interface candidata usa os ajustes prontos e ainda consulta as fontes anteriores para as comissões oficiais e as linhas e contagens dos vendedores. Os tempos são de consulta local na VPS. A ativação e a medição no navegador estão pendentes.

A abertura candidata da Visão Geral da Transmissão elimina a consulta de itens de Produtos para a equipe padrão quando a réplica e a comissão oficial estão disponíveis. A VPS devolve os pedidos distintos e as devoluções por vendedor, excluindo o CFOP 6.933. No histórico real inteiro, foram 96.627 pedidos somados entre cinco vendedores, com contagens e devoluções iguais às da regra anterior por vendedor. Na mesma comparação, também conferiram três recortes reais (novembro de 2020, junho e dezembro de 2026). A consulta candidata de todo o histórico na VPS levou 0,607 s neste ensaio. Os 26 testes da API e os 51 testes de interface e comissão passaram. A tela ainda usa a comissão oficial durante a abertura, busca itens para o detalhe individual e volta à fonte anterior se faltar uma resposta preparada. A mudança segue candidata, com a medição no navegador pendente.

A mesma consulta candidata da Chevrolet devolve pedidos distintos por vendedor, preservando a equipe do relatório e as exclusões de serviços. A devolução do cartão continua vindo da comissão oficial. No histórico real da filial 2, foram 710.427 pedidos somados entre dez vendedores, com contagens idênticas às da regra anterior aplicada à mesma cópia. A consulta na VPS levou 1,694 s. As contagens também coincidiram nos recortes de 03/11/2021, setembro de 2026 (vendedor 47) e 01–02/12/2026. Os 26 testes da API e os 51 testes de interface e comissão passaram. A medição de ponta a ponta continua pendente.

A versão pública 2.12.12 (`41df815595fc8fff6573f391baaf2c1670ce81f6`) ativou os indicadores preparados nas duas casas. A Receita e o Dashboard responderam HTTP 200 com dados atuais no serviço da VPS. Três leituras internas do histórico integral, sem filtro de vendedor, levaram 1,231 a 4,701 s na Transmissão e 2,077 a 2,528 s na Chevrolet. A idade dos dados variou de 7,9 a 17,4 s. No navegador com sessão Master, a Visão Geral da Chevrolet abriu no recorte padrão de dezembro em 8,882 s na primeira rodada e em 6,230 e 6,223 s nos recarregamentos. A aba recebeu HTTP 200 da rota preparada e abriu sem baixar as linhas de Produtos. As consultas de pedidos, comissões e totalizadores continuaram presentes. A abertura ainda excede cinco segundos e o recorte integral no navegador permanece sem aceite.

Na Transmissão, após selecionar a filial no próprio Dashboard, o período padrão ficou visível em 5,167 s com Master. Na aplicação do período de 02/05/2001 a 02/12/2026 pelo calendário, a rota preparada respondeu HTTP 200 em 1,229 s. A consulta de comissão não terminou na janela observada de 60 s. Os caminhos antigos de Pedidos, Devoluções e uma leitura de Produtos responderam após cerca de 18 s com HTTP 200 do proxy e HTTP 503 da origem. A mudança parcial do cartão durante o carregamento não confirmou o valor histórico. O aceite depende de substituir essas leituras antigas pelas réplicas e repetir o teste.

No ensaio da API compatível para Estoque, o Consolidado da Transmissão em uma página de 16 itens levou 10,73 s e o Detalhado levou 3,78 s. O Consolidado da Chevrolet excedeu os 15 s do teste. Essas rotas continuam pendentes. O teste foi interno e não mede a abertura no navegador.

#### Central de Estoque

As três consultas de metadados de Estoque passaram a responder pela VPS nos dois endereços do proxy. A verificação da Central manteve a paginação, a ordenação por grupo, marca e produto e os cinco filtros de coluna. Essa troca não altera a origem das linhas da Central.

O serviço `pelegrini-central-estoque-carga.service` grava uma captura privada e retomável em `/var/lib/pelegrini-central-estoque`. Ele lê uma casa por vez com lotes de 200 produtos, pausa de oito segundos e limite de um núcleo por consulta no SQL Server. A amostra com referências de movimento levou 4,119 s para 200 linhas na Transmissão e 6,730 s para 400 linhas na Chevrolet, que tem duas filiais físicas. A captura preserva as linhas por filial, localização, custos e as últimas datas de movimento, compra, venda e transferência. As referências dos movimentos permitem identificar os produtos afetados por edições ou exclusões no RSYS.

Em cópias das réplicas reais de movimentos na VPS, o cálculo do consumo recente levou 17 ms no Consolidado e 25 ms no Detalhado da Transmissão, e 25 ms e 39 ms na Chevrolet, respectivamente. A classificação por cobertura foi testada nos limites de 15 e 30 dias. São medições do cálculo isolado.

A atualização incremental espera a carga de cada casa, consulta as mudanças desde a versão gravada e troca os produtos afetados e o marcador dentro de uma transação local. Em uma leitura real da Transmissão, dez alterações em onze tabelas rastreadas apontaram cinco produtos para releitura. A consulta restrita devolveu as mesmas quatro linhas da captura na Transmissão e as mesmas oito na Chevrolet para quatro produtos de cada casa. O agendamento é de 12 segundos após o fim do ciclo, com até três segundos de variação.

Os arquivos dessa captura ainda não atendem à Central. Antes da publicação, conferir o término das cargas, a atualização nos dois bancos e a classificação, os totais e os filtros do Consolidado e do Detalhado no navegador nas duas casas.

A consulta paginada da Central já funciona no mesmo gateway autenticado de Estoque. A configuração `VITE_ESTOQUE_CENTRAL_PREPARADA` liga o portal à réplica, mantém os filtros e evita recorrer ao executável quando o catálogo está incompleto ou com dados vencidos. A rota usa a data mais antiga entre o catálogo e os movimentos para medir a atualização. A configuração do portal continua desligada até conferir as duas cargas completas.

O ensaio isolado na VPS combinou 25.800 registros reais da Transmissão e uma cópia de seus movimentos. O Consolidado levou 495 ms e o Detalhado 549 ms. Em um catálogo sintético de 113.088 linhas, o Consolidado levou de 1,63 a 1,81 s e o Detalhado de 2,18 a 2,40 s. Essa medição exclui autenticação, rede e renderização. O catálogo parcial ativo foi recusado pelo leitor.

O leitor da Central foi instalado no serviço de Estoque da VPS com a configuração `central-estoque-worker.conf`. Depois da troca, as duas visões gerais e o Giro da Chevrolet responderam HTTP 200 com dados atualizados. A consulta da Central, ainda sem captura completa, respondeu HTTP 503 para as duas casas e HTTP 401 sem sessão. O portal permaneceu na versão 2.11.6 e a Central ainda não usa esse leitor na tela. O limite de RAM do serviço Linux passou de 768 MiB a 1 GiB e a consulta da Central roda uma de cada vez.

A versão 2.11.8, revisão `c2b85e61f20d11259c359300d955aa465eb5a430`, ativou a réplica apenas para a Transmissão. A carga conciliada apresentou 59.068 produtos, o mesmo total do catálogo de referência. Na rota interna, os totais dos dois modos e da segunda página coincidiram. A segunda página trouxe produtos distintos e o filtro de saldo mínimo de uma unidade retornou 5.281 registros. No navegador autenticado da Transmissão, o Consolidado levou 2,811, 1,011 e 1,005 s. O Detalhado levou 2,341, 1,007 e 1,011 s após abrir o Consolidado. A interface exibiu 59.068 produtos ou registros em cada modo. As seis requisições foram HTTP 200 com idade entre 20,22 e 29,22 s. O navegador manteve o cache HTTP das páginas e dos arquivos da interface. A Chevrolet segue na carga inicial.

Uma falha do transporte SQL interrompeu a captura da Chevrolet com 12.200 produtos gravados. O carregador agora tenta novamente o mesmo lote até duas vezes para os erros transitórios de transporte identificados. A execução retomou do marcador gravado e concluiu o primeiro lote de 200 produtos e 400 registros em 3,622 s. Ao reiniciar a carga, o carregador pulou o catálogo da Transmissão, já reconciliado, sem reler a origem.

#### Financeiro

No navegador autenticado como gerente da Chevrolet, a versão 2.11.6 abriu o DRE em “Aguardando filtros”. O seletor de anos não apresentou opções e o calendário também não apresentou datas disponíveis. A chamada observada para Resumo Financeiro ainda apontava para `/pelegrini/financeiro/resumo` no proxy legado. Os dois bancos têm `LancamentosContabeis`, `PlanoContas` e `ExercicioContabil`, e nenhum tem `vw_api_financeiro`. Os dois primeiros não estão no Change Tracking. A tabela de lançamentos tem cerca de 2,16 milhões de linhas na Transmissão e 6,21 milhões na Chevrolet. A extração em lotes deve usar a chave da filial, período e lançamento após confirmar a regra contábil de cada casa.

As consultas legadas de Resumo e DRE agora são encaminhadas à VPS. Nos registros HTTP disponíveis antes da troca, as 22 chamadas dessas duas rotas terminaram com HTTP 500 ou 504. Depois da troca, ambas responderam HTTP 500 com o cabeçalho `X-Pelegrini-Execucao: VPS`, em 5 a 24 ms, nos dois endereços do proxy. O retorno de dados do Financeiro continua pendente de uma fonte conciliada. A resposta de metadados de Estoque continuou em HTTP 200.

A leitura privada de lançamentos reuniu as duas páginas de 128 registros na mesma transação de origem e comparou chaves, datas e valores em centavos com a página única de 256. As linhas coincidiram e todas tinham conta no plano da respectiva filial. As duas páginas levaram 623 ms na Transmissão e 501 ms na Chevrolet. A filial física 3 da Chevrolet não apresentou lançamentos nem duplicatas. Os planos das duas casas têm classificações diferentes nos níveis iniciais, portanto a projeção final do DRE precisa respeitar o plano de cada casa.

A captura contábil retoma o livro pela chave da filial, do exercício e do lançamento. A VPS soma centavos por mês, conta, débito ou crédito e tipo de gravação durante a captura. O atualizador corrige os totais na mesma transação que altera ou exclui um lançamento. Em arquivos privados, 2.000 lançamentos de cada casa foram copiados em 4,088 s na Transmissão e 4,171 s na Chevrolet. As contagens e as somas locais conferiram com o livro. Em uma massa sintética de 8,4 milhões de linhas, a formação inicial dos saldos levou 7,91 s na VPS e a leitura dos 28.224 grupos levou 41 ms.

Na primeira verificação, o plano e os lançamentos aguardavam Change Tracking nas duas casas. A checagem confirmou as chaves e os privilégios da origem. O SQL Server aceitou a sintaxe das duas consultas incrementais em modo de análise. As amostras ficam privadas e o atualizador exige uma carga concluída.

O Change Tracking foi ativado em `PlanoContas` e `LancamentosContabeis` nas duas casas. A ativação manteve a configuração já existente no banco e o SQL Server confirmou a leitura incremental no mesmo snapshot. As chaves iniciais e as somas são gravadas na VPS. No teste em conexão aberta, a primeira página de 2.000 linhas coincidiu com o início da página de 10.000 nas duas casas. As primeiras e segundas páginas de 10.000 levaram 1,563 e 1,529 s na Transmissão e 1,492 e 1,525 s na Chevrolet.

A unidade `pelegrini-financeiro-carga.service` foi instalada e aguarda as cargas iniciais da Central de Estoque e de Vendas Perdidas. A consulta ao host do SQL Server mostrou 915 MiB de memória disponível de 32.767 MiB durante as cargas. A medição do processo da API no Windows permanece pendente. A carga contábil descobre os exercícios reais da filial, lê até 10.000 linhas por lote com uma pausa de oito segundos e reconcilia um exercício de cada vez. As duas casas retornaram um exercício contábil cada, `2014` na Transmissão e `2015` na Chevrolet. O RSYS usa o código do exercício como chave para lançamentos de vários anos.

A procedure `RelApuracaoContabil` tem a mesma definição nos dois bancos. Ela totaliza e atualiza os registros de trabalho já preparados para um usuário. A tabela de trabalho estava vazia nas duas casas no momento da conferência. O catálogo mostrou planos diferentes por filial. A classificação final do DRE e a validação dos sinais ainda precisam de uma referência de apuração. A visão `ViewDuplicatas` também coincide entre as casas e fornece o cálculo do saldo dos títulos. `Duplicatas` e `MovDuplicata` têm chaves primárias nas duas casas e seguem fora do Change Tracking.

A Transmissão concluiu a captura inicial e a primeira reconciliação com 2.156.581 lançamentos e 62.531 grupos da réplica. O RSYS contém 324 meses entre setembro de 2000 e janeiro de 2028. O saldo entre crédito e débito fecha no centavo em todos os meses usando créditos dos tipos de gravação 0 e 1 contra débitos do tipo 0. Usar apenas gravação 0 fecha um mês. O plano tem receitas e despesas históricas também nas raízes 4, 5 e 6. Uma projeção futura que selecione só a raiz 3 perderia contas antigas. A Chevrolet iniciou a cópia da filial física 2 após essa reconciliação da Transmissão. Falta conferir a classificação e os resultados do demonstrativo.

Os timers `pelegrini-financeiro-atualizar@1004.timer` e `@10041.timer` estão ativos. Eles só consultam o RSYS para livros que já terminaram a captura e a primeira reconciliação. O primeiro ciclo da Transmissão aplicou 68 atualizações e 8 exclusões. A leitura tinha 2,37 s no fim do ciclo. A cópia sequencial da Chevrolet conservou o mesmo processo.

O RSYS usa o lote 150 para os zeramentos anuais consultados nas duas casas. A origem mostrou 13 datas de fim de ano na Transmissão e 12 na Chevrolet nesse lote, com complemento de encerramento. Na Transmissão, todas as 1.507 combinações de ano e conta de resultado movimentadas nesse lote fecham em zero no centavo. O cálculo da VPS separa os lançamentos por lote e número e recusa o livro se o lote aparecer fora de 31 de dezembro. A validação inclui a conta específica de ajustes de exercícios anteriores no plano.

Na réplica reconciliada da Transmissão, a apuração por conta preservou 24.448 saldos mensais em 322 meses. Cada chave, contagem e valor em centavos coincidiu com a agregação independente do razão sem o lote de encerramento. A consulta dos acumulados levou 101 ms na comparação e 84 ms pela função com verificação de filial e atualização. Ainda faltam a classificação para os grupos da interface, a verificação de toda a base da Chevrolet e a medição da tela autenticada.

A projeção do portal agora classifica os códigos pelos planos de cada casa. Os 24.448 saldos da Transmissão conservaram os valores por conta e mês após o agrupamento. Sete saldos lançados diretamente no nível 4 são tratados como contas do razão na interface. As 329 contas de resultado do plano da Chevrolet receberam grupo. A comparação do livro inteiro da Chevrolet depende da carga finalizada.

A rota `/api/financeiro/preparado/dre` foi instalada no gateway com a permissão `modulo_dre`. Ela responde HTTP 401 sem sessão e recusa uma casa que o perfil não pode abrir. A aplicação interna respondeu a todo o histórico da Transmissão em 218 ms, com 358.790 bytes compactados e 5,03 s de idade da fonte. A filial 2 da Chevrolet respondeu HTTP 503 durante a captura. O site continuou na versão `2.12.1`. O frontend candidato usa a rota com `VITE_DRE_PREPARADA` quando o módulo está habilitado. A ativação em produção e a medição autenticada permanecem pendentes.

A versão pública `2.12.4`, revisão `f7d82bdb72de4e071b7d4e574ee5448ce64e3c80`, ativou a DRE da Transmissão com `VITE_DRE_PREPARADA=1004`. A seleção segue a filial visível e respeita o acesso que a guarda da tela e o gateway já concedem à conta Master. O livro reconciliado retornou 24.450 saldos em 322 meses, de setembro de 2000 a janeiro de 2028. Uma leitura interna completa levou 391 ms.

Na sessão Master da Transmissão, sem filtros e com o cache normal de arquivos do navegador, o gráfico de evolução mensal ficou visível em 4,662 s, 4,119 s e 4,883 s desde a navegação. A medição inclui abrir Filtros e acionar Buscar. A partir de Buscar, as três rodadas levaram 1,678 s, 1,561 s e 2,452 s. Todas as consultas observadas à rota preparada retornaram HTTP 200. Com os dados carregados, Comparativo abriu em 2,692 s, Detalhe em 1,895 s e Assistente em 1,519 s. A ativação da Chevrolet continua vinculada ao término da cópia e à reconciliação do seu livro.

A versão `2.12.5`, revisão `d5035e90426abb0f5b139e6704bad3cb52c9f4ce`, ativou a rota preparada de DRE nas duas casas. A Chevrolet concluiu a carga e a reconciliação com 5.968.652 lançamentos. A projeção da VPS coincidiu com a consulta direta do razão em 21.453 saldos mensais de 312 meses. O RSYS inclui saldos registrados em setembro de 9026 e dezembro de 9999, preservados no histórico. A API local da Chevrolet retornou os 21.453 saldos em 165 ms.

No navegador autenticado como Master na Chevrolet, sem filtros, o gráfico de evolução mensal ficou visível em 4,305 s, 2,859 s e 2,879 s desde a navegação. A partir de Buscar levou 2,216 s, 1,124 s e 1,126 s. As três consultas identificadas da Chevrolet retornaram HTTP 200 na rota preparada. Com os dados carregados, Comparativo abriu em 2,005 s, Detalhe em 1,426 s e Assistente em 1,713 s.

#### Resultado contábil da DFC

A rota `/api/financeiro/preparado/resultado-dfc` está disponível na VPS para o perfil Master e para gerentes com acesso ao módulo Variação e à casa solicitada. Ela entrega somente o resultado mensal em centavos por filial. Os 322 meses da Transmissão e os 312 meses da Chevrolet coincidiram com a soma dos lançamentos da DRE, incluindo os níveis com lançamento direto. A leitura HTTP interna do histórico levou 102,2 ms e 76,6 ms, respectivamente. A filial 3 da Chevrolet ainda não tem exercício no RSYS. A composição patrimonial da Variação continua dependente da fonte anterior.

O portal `2.12.7`, revisão `31bd51e201bca2156890eb44b996cfd88996ceef`, usa o resultado local nas duas casas. O navegador com sessão Master registrou HTTP 200 em 935 ms na Transmissão e 723 ms na Chevrolet nessa chamada. O site foi compilado sobre a versão `2.12.6`, preservando a busca de Produtos publicada nessa revisão. Os tempos medem a chamada do resultado e o aceite da tela inteira segue pendente da composição patrimonial.

A base patrimonial candidata usa os acumulados da réplica contábil e conserva mês, filial, conta, débito, crédito e tipo de gravação. A consulta independente ao razão, no mesmo instante da réplica, coincidiu em todas as chaves, valores em centavos e contagens. A Transmissão retornou 33.645 linhas em 324 meses, a partir de 1.747.290 lançamentos. A Chevrolet filial 2 retornou 29.312 linhas em 312 meses, a partir de 4.403.629 lançamentos. A rota isolada na VPS entregou os históricos reais em 277 e 251 ms, respectivamente, e retornou 503 na filial 3 da Chevrolet, que ainda não tem livro.

Na sessão Master, a Variação publicada exibiu “Dados insuficientes” na Transmissão. A rota patrimonial candidata ainda precisa da conferência das contas que compõem cada linha da DFC, incluindo saldos iniciais e convenção de sinal. O teste da base não comprova os valores da demonstração nem o tempo de abertura da tela.

#### Duplicatas

A captura privada lê `Duplicatas` e `MovDuplicata` em até 2.000 linhas por lote. Cada consulta retoma a chave primária inteira. A filial é a do título, inclusive quando outra filial registrou a baixa. O SQL Server envia campos brutos pelo túnel SQL. A VPS grava valores em centavos e calcula saldo, atraso e data de fluxo. As duas casas usam a mesma regra do RSYS para finais de semana, feriados e prazo de liberação bancária.

Nas duas casas, duas páginas de 300 linhas coincidiram com uma página de 600 para cada tabela. Os lotes do fim do índice conservaram as 2.000 chaves esperadas. Na Transmissão levaram 878 ms para títulos e 971 ms para movimentos. Na Chevrolet levaram 879 ms e 1.211 ms. A VPS gravou uma amostra de 8.000 registros em memória e os cálculos de 120 títulos de cada casa coincidiram com `ViewDuplicatas`. A checagem de Change Tracking confirmou as chaves e permissões nas duas casas. As duas tabelas seguem fora do rastreamento até o início da carga.

A VPS está executando a fila `pelegrini-duplicatas-carga.service`. O coletor espera o término com sucesso das cargas contábil e de Estoque Retroativo antes de ativar o rastreamento e copiar as duas casas em sequência, com oito segundos entre os lotes. A cópia só fica reconciliada depois de aplicar as alterações desde a primeira leitura, inclusive exclusões, e sincronizar bancos e feriados. A projeção de cada tela, a atualização periódica e a medição no navegador aguardam a réplica.

Os timers das duas casas foram instalados. Cada um roda 29 segundos após o término do ciclo, com até cinco segundos de variação. O serviço só abre a conexão com o RSYS após a primeira reconciliação da casa. Os ciclos iniciais terminaram com sucesso sem iniciar uma segunda captura.

Para o Resumo Financeiro, o vínculo de pedido precisa vir de `NotasFiscais` quando o campo `Duplicatas.CodPedido` está vazio. Na amostra de notas de venda, 114 títulos da Transmissão e 102 da Chevrolet tinham pedido na nota e nenhum dos títulos tinha esse pedido gravado diretamente. A captura privada passou a gravar pedido e operação pela chave inteira da nota e acompanha alterações e exclusões pelo Change Tracking. As duas consultas de 256 chaves coincidiram com o RSYS, em 408,4 ms e 276,6 ms. Em uma cópia do arquivo parcial da Transmissão, as 4.000 linhas existentes foram preservadas e o lote seguinte acrescentou 400 títulos e 332 referências fiscais. O coletor atualizado foi instalado e aguarda a liberação da carga.

A leitura dos vínculos fiscais passou a enviar até cinco consultas por vez no mesmo comando. Cada consulta preserva até 256 chaves completas e o limite de um núcleo SQL. Na mesma transação do RSYS, a comparação retornou os mesmos vínculos em 1.280 chaves da Transmissão e 1.164 da Chevrolet. Enviar os lotes juntos levou 404 ms e 486 ms, ante 1,246 s e 1,527 s com envios separados. O programa instalado também repete uma conexão que falha de forma transitória. A retomada usa o marcador gravado, com a mesma pausa de oito segundos entre lotes.

#### Carteira para o Resumo Financeiro

A rota `/api/financeiro/preparado/resumo` foi publicada para Master e gerentes com permissão de Resumo na filial. A VPS consulta as duas réplicas privadas e exclui da carteira de pedidos pendentes os pedidos com título a receber na mesma filial, mesmo quando o vínculo só está na nota fiscal. Os totais usam centavos inteiros e incluem o saldo após recebimentos parciais. A paginação transmite até 500 linhas e a versão permite detectar alteração da origem entre páginas. O serviço retorna 401 sem sessão e 503 enquanto alguma réplica estiver incompleta ou vencida.

Em três execuções na VPS sobre 500 mil títulos e 8 mil pedidos sintéticos, a consulta do resumo levou de 805 a 866 ms e o acesso à última página, de 1,33 a 1,43 s. A busca por pedido e nota usa as chaves completas nos índices locais. A conferência dos valores com as réplicas completas, a integração das abas do Resumo e a medição no navegador permanecem pendentes.

A captura privada passou a copiar os nomes dos clientes junto aos lotes de títulos e a reconciliar renomeações e exclusões pelo Change Tracking. Em um lote real de 400 títulos da Transmissão, os 158 clientes distintos tiveram nome localizado no cadastro. Os filtros de busca, situação, mês, ano e vencimento são aplicados na VPS antes da contagem, dos valores e da paginação. Com nomes presentes na base sintética de 500 mil títulos, o resumo levou até 1,12 s, a última página até 2,24 s e uma busca por nome até 1,92 s em três rodadas.

A interface candidata do Resumo liga Faturado a Receber e Em Aberto à rota da VPS via `VITE_RESUMO_DETALHES_PREPARADOS`. Ela mantém 25 títulos ou 15 pedidos por página, usa os totais do conjunto filtrado e repete a leitura se a versão mudar entre páginas. O teste de interface conferiu os filtros enviados, a troca de página e a preservação do total. A configuração pública aguarda o término das cargas, a validação das tabelas com dados reais e a migração dos indicadores e demais abas.

O Diagnóstico Financeiro agora prepara na VPS os indicadores, o funil, as faixas de atraso, a provisão, a projeção de recebimentos, os alertas e a triagem dos dez clientes em risco. Usa a versão conjunta das réplicas, com validade de 60 segundos a partir da leitura mais antiga. Quando o consolidado contém dados de uma única filial física, a versão e a data dessa filial são verificadas na mesma transação para publicar as duas visões sem repetir o cálculo.

O catálogo do RSYS registrou 551.846 títulos na Transmissão e 1.273.444 na Chevrolet. Com 1,3 milhão de títulos sintéticos, a VPS levou 17,09 s para preparar o diagnóstico em segundo plano. Três leituras HTTP internas do resultado pronto levaram 22,38 ms, 1,34 ms e 3,49 ms e transferiram 4.057 bytes cada. A versão candidata abre a aba Diagnóstico pela rota preparada e pula a fonte anterior nessa aba. O serviço foi atualizado em produção e responde 503 até as réplicas estarem prontas para gerar os indicadores. A ativação da interface e o aceite no navegador continuam pendentes.

O perfil financeiro de cada cliente passou a ter consulta própria na VPS, por código e filial, com totais e pontualidade de todo o histórico e linha do tempo paginada. O índice local reúne a filial, o tipo do título, o cliente e o vencimento. Em nove consultas na VPS sobre 1,3 milhão de títulos e 8 mil pedidos sintéticos, o perfil levou de 2,31 ms a 18,02 ms. A interface candidata abre a primeira página com 25 títulos e dá acesso às anteriores, com checagem da versão ao mudar de página. A consulta está instalada e depende das bases completas. A listagem principal da Análise de Cliente ainda usa a fonte anterior.

#### Relógio e Produtividade histórica

Uma abertura real de Produtividade retornou HTTP 503 após várias leituras HTTP 200. O relógio do SQL Server ficou entre 29,0 e 29,4 s atrás da VPS em uma consulta de controle. A origem agora recebe o horário UTC da VPS imediatamente antes de iniciar a leitura consistente, preservando o limite de 60 s e o horário das transações do RSYS. A mudança foi implantada nos coletores da Produtividade das filiais 2 e 3, nos atualizadores de Estoque e da Central e na atualização de Cotações Abertas e Produtos nas duas casas. Após reiniciar o serviço de Produtos, a consulta interna de um dia retornou HTTP 200, com 3,79 s de idade na Transmissão e 3,08 s na Chevrolet.

No portal 2.11.6, com gerente da Chevrolet e três recarregamentos normais na mesma sessão, a abertura da visão geral de todo o histórico da filial 2 levou 2,963, 1,453 e 1,606 s. As aberturas da aba Atividades depois da visão geral levaram 1,818, 1,553 e 1,582 s e exibiram 6.947 registros nas três rodadas. As 18 solicitações dessas rodadas foram HTTP 200 e as respostas tinham de 4,58 a 22,09 s de idade. A troca para a filial 3 terminou em 1,026 s, com zero registros e HTTP 200 no Resumo e em Atividades. O navegador manteve seu cache HTTP fora das consultas de dados, que usam `no-store`.

#### Estoque Retroativo

A consulta ao serviço isolado da VPS para 26/11/2026 retornou HTTP 500 nas duas casas. A configuração existente declara a procedure, mas o módulo R19 procura as fontes na configuração da própria rota. As duas casas usam a mesma definição de `AcumulaEstoqueRetroativo`. Para o relatório do portal, a R19 prepara o cálculo com `DataInventario` nula e usa a meia-noite da data solicitada. No modo padrão, a procedure parte do saldo atual, reverte os movimentos posteriores e busca os custos históricos até aquela data. A opção “Somente Empresa” acumula os movimentos até a data pela empresa do lançamento, com as reservas e os pedidos em aberto conforme os filtros.

O cálculo implementado para a VPS foi comparado com uma consulta SQL de referência de somente leitura na mesma transação do RSYS. O saldo e os custos coincidiram em 6 combinações de produto e filial da Transmissão e 24 da Chevrolet. Entre os produtos amostrados nos relatórios manuais já gravados, as 8 linhas da Transmissão conferiram com o modo padrão. As 12 da Chevrolet conferiram revertendo também pedidos em aberto. Em ambas as casas, cada amostra e a comparação com o SQL levaram cerca de cinco segundos. Esse tempo inclui a coleta da amostra e a consulta de referência. A captura completa dos movimentos de saldo e custo, a atualização incremental, o preço de venda e a ligação com a tela ainda precisam ser concluídos.

O serviço `pelegrini-estoque-retroativo-carga.service` ficou na fila da VPS. Ele aguarda a conclusão da extração contábil para evitar duas cargas históricas simultâneas. Copia os campos brutos de `MovEstoque` em faixas de 5.000 chaves, com pausa de oito segundos, e grava cada lote junto com seu marcador. A chave de origem começa pelo número do lançamento e termina pela empresa que o registrou. A captura inclui os movimentos relevantes quando essa empresa difere da filial do estoque. Os lotes são lidos pelo túnel privado do SQL e nenhum deles chama o executável no Windows. Em uma pasta isolada, duas execuções do coletor gravaram e retomaram 7.905 movimentos únicos da Transmissão e 9.993 da Chevrolet. Os quatro lotes levaram de 4,50 a 5,69 s. A captura permanece privada até reconciliar as mudanças desde o início da extração e conferir a consulta completa.

A captura retomou após falhas intermitentes de conexão. O coletor passou a reutilizar uma conexão durante os lotes de movimentos. Cada lote tem seu próprio snapshot e termina a transação antes de gravar o marcador e pausar. Uma falha de transporte encerra a conexão e repete a mesma faixa em uma conexão nova. No teste de três lotes da Transmissão, os 682 registros coincidiram e a leitura caiu de 11,33 s para 6,21 s, sem contar pausas, com uma conexão em vez de três. O ensaio com faixas maiores levou mais tempo nas duas casas. A captura em produção retomou do marcador em faixas de 5.000 chaves.

A Transmissão concluiu a primeira leitura de movimentos e o coletor retomou o catálogo após uma falha intermitente de conexão. O catálogo passou a reutilizar a sessão, com uma transação curta e a mesma pausa por lote. Em um ensaio no RSYS, dois lotes de 400 produtos foram gravados com uma conexão. Depois da instalação, a coleta retomou do marcador 7.025 e salvou o lote seguinte até o marcador 7.452. A reconciliação e a carga da Chevrolet seguem pendentes.

Durante a troca do coletor, a fila interpretou uma parada temporária como conclusão e iniciou a Transmissão de Duplicatas. Essa execução foi interrompida e guarda o lote já gravado. A liberação de Duplicatas agora exige também os arquivos das duas casas com movimentos, catálogo e totais do Estoque Retroativo concluídos.

Os timers de atualização de movimentos estão ativos nas duas casas e aguardam suas cargas. O atualizador lê a alteração e o movimento no mesmo snapshot, substitui ou exclui pela chave completa e grava o novo marcador junto com as linhas. Em réplicas isoladas, a janela de 1.200 versões da origem trouxe 9 chaves na Transmissão e 65 na Chevrolet. O atualizador manteve 8 e 36 movimentos no escopo, respectivamente, em 3,91 e 3,57 s. O teste de interrupção da transferência confirmou a reversão conjunta das linhas e do marcador.

O preço de venda usa a lista principal atual, conforme o relatório R19. O cálculo na VPS, a partir do custo, margem, moeda, acréscimo e arredondamento da filial, conferiu com a visão do RSYS em 600 combinações de produto e filial. Foram 200 preços diferentes de zero na Transmissão, 196 na filial 2 da Chevrolet e nenhum na filial 3 da Chevrolet. A leitura de duas páginas de 150 produtos coincidiu com a releitura por suas chaves no mesmo snapshot. Em duas execuções do coletor de catálogo, cada casa gravou 800 produtos, com 800 saldos na Transmissão e 1.600 na Chevrolet. O serviço na VPS copia o catálogo após a carga de movimentos da respectiva casa. A publicação depende de reconciliar movimentos e catálogo na mesma versão de origem, construir a consulta por data e conferir os resultados e o tempo no navegador.

A reconciliação conjunta instalada na VPS lê movimentos alterados e produtos afetados no mesmo snapshot. Ela confirma os saldos atuais, a lista de preços e as referências de operação junto com os movimentos. Uma falha em qualquer parte deixa os dois marcadores na versão anterior. No teste isolado com alterações reais, a Transmissão processou 18 chaves de movimento e 26 produtos em 3,89 s. A Chevrolet processou 53 chaves de movimento e 57 produtos em 3,54 s. O teste confirmou a mesma versão e o mesmo horário de origem no catálogo e nos movimentos.

A preparação local do saldo padrão trabalha com milésimos inteiros, conforme as colunas `decimal(10,3)` dos dois bancos. A consulta usa o último acumulado mensal antes do mês pedido, mais os movimentos do próprio mês até o corte, para obter a variação posterior. Na renovação local, uma correção de filial, produto ou data desfaz a contribuição antiga e aplica a nova. A alteração e os acumulados são gravados na mesma transação que confirma o marcador do RSYS.

O programa instalado na VPS foi exercitado com 5,4 milhões de movimentos sintéticos e 61.000 produtos por filial. Nos seis recortes por data e filial, a variação em milésimos coincidiu com a soma direta da tabela bruta. O cálculo da variação levou de 88 a 195 ms. A preparação da base sintética levou 32,40 s. O ensaio não inclui busca de custos, montagem da resposta, rede ou navegador. O teste automatizado também confirmou a remoção de um movimento e a transferência de outro de filial e mês sem reconstruir a base inteira.

A consulta completa localiza o custo de fornecedor na última entrada e mantém em tabela própria as entradas aptas ao custo médio. Inclusões, exclusões e mudanças de operação atualizam essa tabela junto com o marcador. A saída final da réplica coincidiu com a consulta independente ao RSYS em 8 combinações de produto e filial na Transmissão e 30 na Chevrolet. Foram comparados o saldo, os quatro custos totais, o custo unitário e o preço de venda. O ensaio operou sobre uma réplica parcial isolada, construída com os movimentos reais dos produtos amostrados.

Na carga de teste com 5,4 milhões de movimentos e 61.000 produtos por filial, a resposta HTTP interna compactada levou de 1,37 a 2,00 s por filial. A leitura das duas filiais da Chevrolet retornou 122.000 linhas em 3,32 s, ou 3,97 s incluindo a leitura e interpretação do JSON pelo cliente Python. A montagem única dos índices e acumulados levou 49,12 s. A carga de teste não inclui autenticação pública, rede externa ou navegador.

O serviço privado `pelegrini-estoque-retroativo.service` e a rota protegida `/api/operacional/preparado/estoque-retroativo` estão instalados. A rota pública responde HTTP 401 sem sessão. O serviço recusa uma filial de outra casa e responde HTTP 503 quando a réplica ainda não foi conciliada. A versão pública `2.12.1` (`af6ad82`) está preservada. A interface candidata usa a rota quando `VITE_ESTOQUE_RETROATIVO_PREPARADO` está ativo para a empresa. A ativação na tela e a medição autenticada aguardam a base completa.

A versão `2.12.9` (`a29324830423ce712edbcb0403861fb839b980f4`) ativou a réplica para a Transmissão. A origem tinha 1.513.852 movimentos no arquivo reconciliado. Com sessão Master, as consultas de 10/01/2001, 31/12/2004, 31/12/2016, 26/11/2026 e 02/12/2026 exibiram os indicadores e liberaram a busca no catálogo de 59.093 produtos em 3,538, 3,960, 3,289, 3,402 e 3,137 s após o clique, respectivamente. A primeira data coincide com o movimento mais antigo da réplica. O navegador manteve o cache normal de arquivos estáticos e as chamadas de dados observadas retornaram HTTP 200 pela rota preparada. A Chevrolet permanece na carga inicial e a medição em sessão de gerente da Transmissão segue pendente.

Na Chevrolet, a captura passou de 5.000 para 10.000 chaves por lote, com a mesma pausa de oito segundos e uma conexão de leitura. Os últimos 12 lotes de 5.000 e os primeiros sete lotes de 10.000 tiveram cadências medianas de 28.840 e 52.126 chaves por minuto, respectivamente. O coletor volta para 5.000 chaves se uma leitura maior atingir o limite de tempo e repete a partir do último marcador salvo. O teste simulado confirmou a retomada sem lacunas. A versão instalada gravou a primeira faixa de 440.001 a 450.001 e seguiu ativa; a duração do restante depende da densidade dos movimentos e da carga do RSYS.

#### Vendas Perdidas

A versão 2.11.8 devolvia o status `venda_perdida` da origem e a tela o rejeitava. A versão 2.11.10 passou a aceitar e exibir esse status em Vendas Perdidas. Na busca autenticada pela Transmissão de 26 a 28/11, a tela passou à consulta das justificativas. A API de dados do projeto de produção devolveu HTTP 404 com código `PGRST205` para a tabela `comercial_motivos_perda`.

Na versão 2.11.12, a falta dessa tabela deixou de bloquear os registros do RSYS. A tela indica a indisponibilidade das justificativas e desativa sua edição enquanto a consulta retornar `PGRST205`. Foram exibidos uma perda da Transmissão entre 26 e 28/11/2026 em 5,307 s e uma da Chevrolet entre 22 e 29/03/2022 em 6,018 s. Cada medida é um clique em Aplicar na sessão autenticada, com a página aberta, até o status da perda aparecer. A configuração da tabela de justificativas e a medição de todo o histórico no navegador permanecem pendentes.

A aquisição direta por filial reproduziu os campos e as linhas da procedure na mesma transação, inclusive duplicidades, em 26 a 28/11/2026 na Transmissão e em 22 a 29/03/2022 na Chevrolet. Cada recorte continha uma perda. A aquisição levou 0,288 e 1,361 s, respectivamente. Na Transmissão, a aquisição de todo o histórico retornou 4.932 registros de 24/04/2000 a 26/11/2026 em 6,71 s, sem a projeção da API ou o navegador. O histórico da Chevrolet ultrapassou o limite de consulta de 9 s.

Na Chevrolet, a partir da faixa 3.840.001, quatro leituras consecutivas de 10.000 chaves levaram de 127,62 a 141,54 s, ante cerca de três segundos nas faixas anteriores. O processo foi observado aguardando pacotes do túnel. Duas conexões novas leram amostras de 500 chaves em faixas do mesmo trecho em 0,65 e 0,54 s, após a conexão. O coletor agora grava o lote antes de renovar uma conexão com leitura de 30 s ou mais, e reconhece os códigos de falha que o driver entrega dentro de uma tupla. Os 14 testes do Estoque Retroativo passaram. O serviço recebeu a correção e reiniciou preservando o marcador 3.910.001 de 5.415.556. Após a troca, dois lotes de 10.000 chaves levaram 153,33 e 162,11 s. Uma leitura isolada de 2.500 chaves levou 0,75 s após conectar. O serviço retomou na chave 3.940.001 com lotes de 2.500, preservando a pausa de oito segundos. Os primeiros dois lotes menores levaram 33,20 e 38,45 s, com avanço até a chave 3.945.001. A configuração menor limita a leitura por lote. A vazão efetiva permanece próxima à dos lotes maiores no período observado, e uma sondagem adicional do túnel ainda encontrou fechamento intermitente da conexão.

O coletor privado valida a assinatura da procedure, limita cada consulta do SQL Server a um núcleo, grava cada lote junto com sua posição de retomada e conta a meia-noite só no lote iniciado nessa data. A carga inicial foi iniciada na VPS, uma casa por vez, com lotes de até 365 dias e pausa de 18 s. As bases em `/var/lib/pelegrini-vendas-perdidas` ficam fora do portal enquanto faltam a reconciliação e a atualização incremental.

A conciliação reaproveitou os pedidos encontrados na captura e leu as mudanças desde o primeiro lote. A Transmissão manteve as 4.932 linhas e todos os campos conferiram. A Chevrolet manteve as 866 linhas. O saldo atual de estoque de uma linha mudou entre as leituras e a conferência direta ao RSYS validou o valor mais recente. As chaves de movimento permitem aplicar exclusões e mudanças de pedido. A Chevrolet tem 38 lançamentos manuais incluídos na atualização do relatório. O portal usa a réplica conciliada em `/var/lib/pelegrini-vendas-perdidas-preparadas`. Os timers das duas casas mantêm o marcador e a hora de leitura atualizados.

A versão 2.11.15, revisão `5d9d7439917768afc83af0d828e7c6fab62abfc9`, ligou Vendas Perdidas à VPS nas duas casas e ativou a Central da Chevrolet. No serviço interno da VPS, o histórico da Transmissão retornou 4.932 registros distintos em 175 ms, com 431.320 bytes compactados e 5,28 s de idade. Na Chevrolet, 866 registros distintos retornaram em 22 ms, com 89.745 bytes compactados e 3,42 s de idade. A rota pública exige sessão e mantém a autorização por filial do módulo Comercial.

Na Central da Chevrolet, a captura reconciliada tem 56.548 produtos e 113.096 registros, com 56.548 registros em cada filial física. As chamadas internas levaram 2,47 s no Consolidado e 2,35 s no Detalhado. No Detalhado filtrado, as filiais 2 e 3 responderam em 1,46 e 1,68 s e só trouxeram itens da filial selecionada.

#### Central, Giro e Assistente da Transmissão

O rastreamento sinalizou uma alteração no arredondamento do custo de fornecedor. A definição da visão do RSYS confirmou que o parâmetro só controla esse campo. A VPS recalculou o custo a partir do catálogo de preços já replicado, preservando os demais campos e aplicando as mudanças de produtos e saldos na mesma transação. Em 110 produtos amostrados, os três custos, os dois campos de saldo e as três datas conferiram com o RSYS. O primeiro ciclo de produção conciliou os 59.070 produtos e aplicou as 137 alterações em 11,16 s. A recaptura integral que ainda aguardava na fila foi cancelada.

A versão pública 2.13.5 (`84d18a31d9adab351f2aa6d06e59c8355ac5740a`) ativou a Central, a análise do Giro e o Assistente pela VPS nas duas casas. Antes de antecipar o cálculo do Giro, uma das três aberturas da análise histórica levou 5,47 s. O processo de Estoque passou a preparar a análise sem filtros da Transmissão após a atualização normal da réplica, sem consultas adicionais ao Windows. A validade de 60 s da origem é conferida em cada leitura. Durante a retomada do serviço, uma abertura da Central detalhada expirou. Após a retomada, a sessão autenticada completou três rodadas.

| Tela na Transmissão | Três medições no navegador |
| --- | --- |
| Central consolidada | 1,90 / 1,96 / 2,28 s |
| Central detalhada | 1,83 / 1,97 / 1,94 s |
| Giro, lista de todo o histórico | 1,10 / 1,51 / 1,04 s |
| Giro, análise de todo o histórico | 0,98 / 0,87 / 0,88 s |
| Assistente, primeira página de insights | 1,30 / 1,13 / 1,13 s |
| Assistente, segunda página de insights | 1,31 / 1,18 / 1,18 s |

A cópia de títulos e baixas do Resumo Financeiro continua em andamento. O aceite completo ainda inclui o Resumo, Comissões, pedidos pendentes e faturados, a composição patrimonial da Variação e a medição de memória no Windows.

A captura histórica de Duplicatas reaproveita a conexão entre lotes, com cada snapshot encerrado antes da pausa de oito segundos. O teste simulou a queda da conexão após a primeira gravação e confirmou que o lote interrompido voltou pelo mesmo marcador. Na Transmissão, a mediana dos lotes de 2.000 títulos caiu de 13,25 s para 11,75 s depois da instalação. Para MovDuplicata, a leitura de 5.000 linhas coincidiu nas primeiras 2.000 chaves com a leitura menor. Ela levou 3,71 s na Transmissão e 2,89 s na Chevrolet, contra 2,81 s e 1,81 s no lote de 2.000, incluindo a ativação do snapshot. O limite maior foi instalado somente para os movimentos de baixa. A cadência, o limite de um núcleo no SQL Server e o tamanho dos lotes de títulos continuam iguais.

Vendas Perdidas, na sessão Master da versão pública 2.13.5, exibiu os resultados e liberou a exportação para o período de 01/01/1900 a 03/12/2026 em 1,77 s na Chevrolet e 2,96 s na Transmissão. A medição foi por casa, da aplicação dos filtros à lista disponível para exportação.

As 29 linhas configuráveis da Variação usam o agrupamento padrão nas duas casas. Nenhuma conta do arquivo de demonstração coincidiu simultaneamente em código e descrição com o plano de contas das réplicas. A tabela temporária de fluxo do RSYS estava vazia nas duas casas e guarda apenas vencimento, valor, usuário e pedido de compra. O cálculo patrimonial precisa de uma DFC oficial com o vínculo das contas e os saldos de abertura e fechamento de cada casa.

#### Visitas a oficinas

O gateway público ainda encaminhava sessão, históricos, gravação e administração de visitadores ao Windows. A busca de oficinas rodava na VPS e consultava esse mesmo serviço do Windows. A API de Visitas foi instalada em uma porta privada da VPS, com acesso às tabelas existentes pelo túnel e conta dedicada sem permissão de exclusão física de relatórios ou de alteração de usuários do banco. A leitura conferiu Unicode, texto com mais de 5.000 caracteres e datas no SQL Server real. Os endereços continuam armazenados no JSON da avaliação, compatível com o esquema encontrado.

Com a contagem e a página agrupadas na mesma consulta, o teste interno percorreu todo o histórico nas duas casas. Foram dez registros na Chevrolet em 2,10 s e zero na Transmissão em 4,27 s. Uma página após o fim do histórico conciliou o total de dez com zero itens em 1,73 s. Os testes de contrato passaram com 39 cenários executados e três condicionados a um banco isolado. A porta privada respondeu 401 sem sessão em todos os três endpoints sondados. O pico do serviço na VPS foi de 37,6 MB nesta etapa. Publicação e teste autenticado no navegador dependem da cópia do banco local de exclusões do Windows para preservar os relatórios já ocultados.

A inspeção das consultas do Resumo, da carteira e da cobrança confirmou que elas usam os títulos, suas referências e os valores de baixa já registrados em `Duplicatas`. A montagem dessas telas consulta também os pedidos pendentes nos recortes que exigem o funil. A extração de `MovDuplicata` estava na etapa anterior da fila, mas nenhuma projeção do portal consulta essa tabela. O coletor de produção foi configurado para conciliar apenas as fontes usadas. Os movimentos já coletados foram preservados no arquivo, com a marcação de carga incompleta.

Uma cópia isolada com 551.846 títulos e 355.000 movimentos recebeu duas alterações reais de título e manteve as mesmas contagens. Passaram os 26 testes de carga, retomada e carteira. Na VPS, a Transmissão reconciliou os 551.846 títulos e retomou a atualização incremental. A primeira rodada depois da conciliação aplicou zero alterações e confirmou a origem. A Chevrolet iniciou o rastreamento de `Duplicatas` e gravou os dois primeiros lotes de 2.000 títulos. Pedidos em Aberto, Comissões e Pedidos Faturados continuam na mesma fila.

Na API privada da Transmissão, a fila de cobrança entregou 50 registros em 1,465 e 1,054 s. O simulador entregou 50 em 0,095 e 0,003 s. A consulta do Resumo completo devolveu 503 enquanto faltavam os pedidos. Fila e simulador ainda precisam de validação no portal autenticado.

Na Chevrolet, o histórico público de Visitas retornou zero relatórios no navegador Master, enquanto a leitura direta do SQL pela API privada apresentou dez. A troca de rota continua condicionada à importação das exclusões registradas no Windows. O importador foi testado com repetição e conflito. Uma importação conflitante reverte a gravação inteira. A configuração candidata do gateway passou na verificação do Nginx.

A versão 2.13.6 (`a54162a392c056626e7b96158e897dafbd2493a3`) passou a abrir Faturado a Receber, Agente e Acompanhamento na Transmissão usando as fontes independentes dos pedidos pendentes. A página de títulos usa o mesmo controle de acesso do Resumo. Uma solicitação pública sem sessão retornou HTTP 401. A rota anterior do diagnóstico e dos pedidos foi preservada.

O perfil da consulta inicial mostrou que a ordenação de vencimentos percorria e ordenava todo o histórico. O novo índice preservou os mesmos 25 títulos e eliminou essa ordenação no recorte de uma filial. O coletor grava, junto à versão dos títulos, os totais do histórico e a lista dos anos disponíveis. Filtros e paginação continuam aplicados na VPS. Em três leituras com o cache de disco da cópia isolada descartado, a página inicial ou a segunda página levou de 12 a 24 ms. As primeiras medições antes dos ajustes chegaram a 6,54 s. Na API privada de produção as duas aberturas da primeira página levaram 21 e 2 ms.

No navegador Master, Faturado a Receber exibiu 301.949 títulos em 0,636, 0,713 e 0,652 s após o clique. Na repetição da paginação, a segunda página levou 0,613 s e o retorno à primeira levou 1,023 s. O filtro de vencimento em 2025 exibiu os 14.891 títulos confirmados na réplica em 1,108 s. A fila do Agente abriu em 3,148 s, sem disparar cobrança. Foram verificados oito testes de interface e 19 do backend. A réplica da Chevrolet segue capturando os títulos. O diagnóstico completo e as abas que cruzam pedidos dependem das cargas seguintes.

Na Chevrolet, dois lotes de 5.000 títulos levaram 4,50 s e 4,29 s, incluindo as consultas auxiliares. Os lotes de 2.000 levaram 2,71 s e 2,57 s. As primeiras 2.000 linhas e suas referências fiscais coincidiram nos dois tamanhos. O serviço da Chevrolet passou a usar 5.000, preservando a pausa de oito segundos e o limite de um núcleo. A configuração retoma do marcador gravado com 2.000 se cair a primeira tentativa com o lote maior. O serviço avançou de 182.000 para 267.000 títulos após a troca.

Em Pedidos em Aberto, a captura passou a buscar até 500 registros por vez em vez de avançar por faixas de 5.000 códigos. O teste isolado percorreu duas páginas na Transmissão e duas na Chevrolet filial 2, gravando marcadores crescentes. Os primeiros 1.000 registros brutos produziram zero pedidos elegíveis pelas regras comerciais na Transmissão e um na Chevrolet filial 2. A filial 3 encerrou a sonda sem registros candidatos. Os dois arquivos da captura foram instalados na VPS antes do início do serviço, que aguarda a conclusão de Duplicatas.

No navegador Master, Evolução de Distribuidores ainda acionou a rota antiga. Duas solicitações receberam HTTP 504 após aproximadamente 50 s no gateway. O caminho alternativo da tela calcula uma prévia de vendas e devoluções com os dados de Produtos. O relatório completo depende da montagem na VPS das medidas de estoque, compras e prazos com as regras dos filtros da tela.

A versão 2.13.7 (`7ec83b99858b7464f1232a362ab0eebc05ff1f03`) corrigiu a tela em branco do Acompanhamento. A página e a aba abriam a mesma assinatura de atualizações em tempo real, o que interrompia a renderização. A aba passou a receber os dados da assinatura criada pela página. No navegador Master da Transmissão, a Central de acompanhamento abriu em 0,342, 0,339 e 0,393 s. O filtro Todas permaneceu funcional e o seletor de duplicatas reais do Simulador abriu em 3,51 s. A fonte do Acompanhamento segue com a janela existente de até 200 intervenções. As quatro verificações da interface passaram no código usado no build público.

O coletor `Medir-Memoria-Windows.ps1` foi disponibilizado na pasta compartilhada para medir o conjunto residente e a memória privada do ApiSql, do SQL Server e dos processos Python durante a validação. O CSV ainda depende de execução no servidor Windows via Remmina.

#### Evolução de Distribuidores

O preparo mensal de estoque usa o catálogo da Central e o Estoque Retroativo da Transmissão, ambos reconciliados na VPS. Ele aplica os mesmos saldos e a mesma regra de custo de fornecedor do Estoque Retroativo, com agrupamento por marca e grupo. A captura histórica foi lida localmente na VPS e incluiu 19.557 produtos de distribuidores. Os fechamentos de outubro e novembro de 2026 coincidiram com o Estoque Retroativo nos 58 e 59 grupos de cada mês, respectivamente.

O ensaio de preparação dos meses fechados percorreu 311 datas em 40,16 s, em segundo plano. O arquivo candidato final contém 16.511 posições em 309 meses com valores, de abril de 2001 a dezembro de 2026, incluindo o mês atual parcial. A leitura e serialização de todo o arquivo variaram de 17,33 a 18,08 ms na VPS e produziram 865.412 bytes. São tempos da leitura local. O relatório público ainda depende das regras de compra e venda, dos prazos e dos filtros fiscais e de transferência, além da medição no navegador. A consulta de catálogo no RSYS não encontrou uma rotina de Distribuidores com esse nome entre os objetos visíveis à conta de leitura.

A cópia confirmada de Produtos da Transmissão contém 897.154 linhas de venda e 20.131 de devolução. Ela preserva CFOP, valores, data, número de lançamento e nome de grupo, mas o código da operação pode ser obtido no movimento de estoque. Em maio de 2001, as 933 linhas de distribuidores se ligaram ao movimento. Em novembro de 2026, a ligação cobriu 2.239 de 2.240. A linha sem vínculo precisa permanecer no total amplo e ser tratada explicitamente quando houver filtro por código de operação. A amostra de movimentos de novembro tem valor total, pedido, controle e operação disponíveis nas 1.523 entradas de estoque da filial.

O coletor candidato de movimentos preparou 217.469 posições diárias em 7,74 s na VPS. A cobertura vai de maio de 2001 a dezembro de 2026. As somas de vendas, devoluções, custo das mercadorias e compras coincidiram com a leitura independente das fontes em novembro de 2026 e no histórico inteiro. O agrupamento mensal de todo o histórico retornou 10.186 linhas em 179,4 a 198,5 ms. A receita candidata herda o recorte comercial de vendedores já aplicado pela réplica de Produtos. A equivalência desse recorte com o relatório de Distribuidores do RSYS ainda precisa ser verificada. Os 14 testes de movimentos, estoque e Estoque Retroativo passaram na VPS.

Para prazos, a chave da nota de venda ligou 695 das 714 notas de distribuidores de novembro a 1.147 duplicatas a receber com emissão e vencimento. Nas compras, 262 dos 282 controles corresponderam a 680 duplicatas a pagar no entorno de novembro. Falta conferir com o RSYS o tratamento de notas sem parcela e a ponderação dos prazos. O preparo segue isolado na VPS e ainda não atende a rota pública de Distribuidores.

O candidato passou a calcular o vencimento médio de cada nota pelo valor positivo das parcelas. O prazo usa a data de faturamento ou entrada da mercadoria. A média por marca e grupo pondera o prazo pelo valor do item. Notas sem parcela válida ficam fora da média, com o valor total da operação preservado. Em novembro de 2026, a conferência independente encontrou 46,3186 dias para vendas e 33,6921 dias para compras. A base válida cobriu 99,54% do valor das vendas e 99,12% das compras. Usar a data do documento em vez da data de entrada nas duplicatas a pagar aumentaria a média ponderada das próprias parcelas em 6,92 dias na mesma amostra. A fórmula precisa ser confirmada com o relatório oficial.

O primeiro teste integral com prazos excedeu 100 s. A junção por duas chaves de igualdade reduziu o preparo na VPS para 11,75 s. A comparação das versões confirmou que as 217.469 linhas mantiveram os valores já preparados de venda, devolução, CMV e compra. O agrupamento de todo o histórico com prazos devolveu 10.186 linhas em 217,5 a 238,9 ms. Os 15 testes focados passaram. A API pública e a medição autenticada seguem pendentes.

A consulta interna de Distribuidores passou a combinar os fechamentos com movimentos e prazos. Na primeira composição, a fonte venceu durante o preparo e a API recusou os dados com HTTP 503. O cálculo passou a percorrer uma vez os saldos acumulados e os preços mensais. Preservou as 16.452 posições dos 308 meses fechados em relação ao cálculo anterior. A prova isolada do novo preparo levou 5,19 s para os meses fechados. O mês corrente ainda usa o corte pela hora efetiva do preparo.

Com fontes atuais, o HTTP em loopback entregou 17.107 linhas de abril de 2001 a 3 de dezembro de 2026 em 498,6 ms. Quatro leituras simultâneas da mesma consulta levaram 405,1 a 425,6 ms com reaproveitamento da resposta preparada. O corpo comprimido ficou em 1,49 MB. Os 33 testes focados de Distribuidores, Estoque Retroativo, Resumo e Pedidos em Aberto passaram. A porta interna valida o token, o escopo da Transmissão, a versão e a idade dos dados. A rota pública ainda precisa ligar os filtros de pedidos em aberto e de imputação de transferências, validar as fórmulas com o RSYS e medir a tela no navegador.

Na versão pública 2.13.7, a sessão Master da Chevrolet mediu a Central em seis rodadas. Cinco aberturas do Consolidado ficaram entre 0,77 e 4,55 s e quatro aberturas do Detalhado entre 0,76 e 4,65 s. Uma abertura de cada modo excedeu o tempo de observação. Nas duas falhas, a requisição da API preparada recebeu 503 antes de uma resposta posterior 200. No Detalhado, essa resposta posterior levou 5,15 s só na rede. As requisições aferidas foram da rota da VPS. A Central da Chevrolet ainda não passou no aceite de desempenho em todas as tentativas.

A Central passou a reaproveitar itens, opções de filtro e totais quando as versões do catálogo e dos movimentos são iguais. A origem continua sendo consultada e validada a cada leitura, inclusive nas consultas reaproveitadas. Na VPS, a consulta inicial da Chevrolet levou 1,69 s no Consolidado e 1,92 s no Detalhado. As leituras seguintes devolveram os mesmos itens e totais em 1,58 a 3,51 ms. No navegador Master, depois da publicação do ajuste, o Consolidado levou 2,504, 0,755 e 0,766 s. O Detalhado levou 0,849, 0,754 e 0,760 s. As seis aberturas concluíram sem erro.

A captura de Duplicatas da Chevrolet e a de Pedidos em Aberto nas três filiais terminaram e foram reconciliadas. O SQL do RSYS confirmou 1.221.800 duplicatas na filial 2, sendo 1.028.842 a receber. Nenhuma duplicata apareceu na filial 3. As contagens coincidiram integralmente com a VPS. O Resumo de pedidos confirmou 26 registros na Transmissão, 218 na Chevrolet filial 2 e zero na filial 3. Comissões retomou do último ponto gravado depois dos erros de conexão. O coletor passou a tentar novamente sem repetir o lote já confirmado e a carga avançou até maio de 2003 na Transmissão. Pedidos Faturados segue aguardando a conclusão de Comissões na mesma fila.

A versão pública 2.13.8 (`2f9796cf6f1fe8e9dc20e4d8e0b0e3692e20b46f`) habilitou Faturado a Receber da Chevrolet na VPS. A primeira abertura de todas as filiais levou 6,85 s. O serviço passou a consultar apenas as filiais com títulos para evitar ordenação global quando a filial 3 está vazia. Na base real, as duas primeiras páginas preservaram os mesmos itens do recorte da filial 2 e passaram a ser consultadas em 0,8 a 1,1 ms. A versão da lista também passou a mudar apenas com alterações nos dados ou na data de referência, evitando respostas 409 quando se renova apenas a data de leitura. No navegador Master, a abertura de todo o histórico consolidado levou 2,993 s. As transições para a segunda página, volta e nova ida levaram 3,109, 3,051 e 1,436 s. A consulta separada da filial 3 devolveu zero pela API. O aceite visual separado por filial segue pendente, assim como a ativação das outras abas do Resumo.

A versão pública 2.13.9 (`17ff29208a14e9797e62f8452e83707cbf821986`) passou a usar as fontes da VPS nas seis abas do Resumo Financeiro. Em Aberto preservou a exclusão de pedidos que já têm duplicata ligada diretamente ou por nota fiscal. A listagem passou a calcular apenas as linhas e os totais de pedidos. O teste na VPS devolveu 26 pedidos na Transmissão, 218 na Chevrolet filial 2 e zero na filial 3, em 4,43, 2,14 e 0,72 ms. Diagnóstico e Análise de Cliente responderam pela API interna nas duas casas e nas três filiais.

A primeira leitura do Agente no navegador levou 9,27 s na Chevrolet. A VPS passou a buscar separadamente os títulos por faixa de vencimento, usando um índice apenas para os títulos em aberto. As linhas e os totalizadores coincidiram com a consulta anterior. Na Chevrolet, a fila completa caiu de 1.529,05 para 6,77 ms na VPS. A medição no navegador aguardou o total na aba Fila de cobranças e levou 0,836, 0,864 e 0,841 s na Chevrolet e 0,934, 0,843 e 0,853 s na Transmissão.

Na sessão Master, Diagnóstico, Em Aberto, Análise de Cliente, Faturado a Receber e Acompanhamento levaram, na Chevrolet, 1,028, 2,273, 0,822, 3,028 e 0,707 s. Na Transmissão, as mesmas telas levaram 0,900, 2,162, 0,860, 3,228 e 0,743 s. A versão 2.13.10 (`cd8ad13ff527a8b6894385362b9652dadeb40d24`) corrigiu o seletor de filial que continuava cobrindo o painel após a escolha. Na Chevrolet filial 2, Faturado a Receber e Em Aberto abriram em 2,869 e 2,137 s. Na filial 3, o estado sem títulos e sem pedidos apareceu em 0,631 e 0,608 s.

A captura histórica de Comissões passou a ampliar o intervalo até 93 dias quando o volume permite. O limite de linhas de cada consulta, a pausa de oito segundos e o limite de um núcleo no SQL Server foram preservados. Na Transmissão, uma janela de 93 dias trouxe exatamente as mesmas 2.395 vendas e 1.381 devoluções de três janelas de 31 dias, em 1,247 s contra 2,197 s. A fila retomou o marcador de outubro de 2006 e gravou os primeiros períodos de 31, 62 e 93 dias em sequência. Em Distribuidores, a réplica da Transmissão mostrou 245 movimentos de saída de pedidos ainda abertos, nenhum produto selecionado com quantidade de saída reservada e nenhuma operação classificada como transferência. Essa diferença orienta a validação do filtro de pedidos em aberto no estoque.

#### Distribuidores e Comissões da Transmissão

A versão pública 2.13.13 (`a6c759b35451bcec20a71c679e99375ae2ddd2cc`) usa a réplica da VPS em Distribuidores. A atualização de estoque e movimentos reaproveita as réplicas de Central, Estoque Retroativo, Produtos e Duplicatas. Ela não cria uma leitura extra no Windows. O relatório aceita o custo de fornecedor, a faixa de operações, as marcas, os três controles de pedidos e transferências e o fechamento em um dia intermediário. A regra de pedidos preservou as 16.452 posições mensais já verificadas e alterou 224 posições quando excluídos os pedidos em aberto. A Transferência foi exercitada com dados de teste. A base da Transmissão não apresentou operações daquele tipo para comparar.

No navegador Master, o intervalo de 01/04/2001 a 03/12/2026 (17.107 linhas) ficou pronto para exportação em 3,077, 0,924 e 0,917 s. Em três consultas de todo o histórico com fechamento intermediário em novembro e sem pedidos em aberto, a tela ficou disponível em 3,306, 3,314 e 3,533 s. O detalhamento por grupo abriu e fechou em cada rodada. A redução de tempo veio do índice local que preservou as 437 linhas da consulta de ajustes, e do formato de transporte que reduziu uma resposta de 1.486.027 para 1.087.032 bytes comprimidos. As fontes brutas e as fórmulas amostradas foram conferidas. O relatório original de Distribuidores via Windows não completou a consulta, então segue pendente a conferência integral contra a saída oficial da tela do RSYS.

A mesma versão habilitou Comissões da Transmissão pela VPS, usando as duas réplicas reconciliadas de Comissões e Pedidos em Aberto. A consulta interna de 01/01/1900 a 03/12/2026 retornou 2.417 linhas em 0,777 s. No navegador Master, a tela de Comissões mostrou as 12 linhas de dezembro de 2026 em 0,850, 0,636 e 0,641 s, do clique em Buscar à tabela. A interface consulta um mês por vez. O cartão de faturamento do Dashboard da Transmissão ficou disponível no recorte padrão em 4,122, 3,135 e 3,099 s. O Dashboard ainda tem leituras que dependem da réplica de Pedidos Faturados. A carga inicial da Chevrolet está em execução sob o limite de 5.000 linhas por consulta, uma conexão de leitura e a pausa de oito segundos entre lotes.

A carga da Chevrolet retomou do marcador de 07/03/2012 com ajuste proporcional da janela ao volume do lote anterior. Os três primeiros intervalos gravados tiveram 15, 24 e 25 dias, com 2.411, 3.812 e 3.473 vendas. A pausa de oito segundos e o limite de 5.000 linhas por consulta foram mantidos. Ao ler mais dias dentro desse limite, o coletor reduz o número de consultas e de pausas necessárias. Os sete testes de Comissões passaram.

#### Próxima carga de Pedidos Faturados e Geografia de Clientes

O coletor de Pedidos Faturados foi atualizado antes do início da carga. A janela começa em 14 dias e se ajusta ao volume lido para trabalhar perto de 4.000 linhas. Ela respeita os 31 dias máximos e termina na virada do mês quando é necessário consultar metas. O limite de 5.000 linhas por página e a pausa de oito segundos entre lotes seguem em vigor. Em um ensaio, a janela passou de 14 para 28 dias, preservou as cinco linhas de origem e gravou cada conjunto de metas uma vez por mês. Os 13 testes de Faturados passaram, inclusive os de retomada e reconciliação. O processo está na fila após Comissões.

Na sessão Master da Transmissão, o ranking de Clientes no recorte padrão do mês levou 5,973, 5,168 e 5,302 s. O histórico dessa tela ainda depende da substituição das consultas de carteira. A versão pública 2.13.14 (`57e38a4e7437fc0751f4b305245efa66ca3ed570`) carrega a carteira da subaba Geográfica gerencial apenas se a própria fonte geográfica estiver indisponível. Os 19 testes de Clientes passaram. Atualmente a rota geográfica pública devolve 503, o gateway aponta para uma configuração sem a rota geográfica no serviço interno e a fonte fiscal e cadastral específica do serviço está sem configuração. A tela mostrou a distribuição comercial de contingência em 5,686, 16,323 e 14,768 s. A meta de tempo e a cobertura fiscal da Geografia continuam pendentes.

A versão pública 2.13.15 (`7fab32b34bb9ec2f5dca0f2e87599b97548e5542`) eliminou a solicitação separada de devoluções na Carteira e na Geografia de contingência da Pelegrini. A consulta de pedidos já traz as devoluções fiscais que essas duas telas usam. A configuração de outras empresas e os consumidores que precisam da consulta separada foram preservados. Os 32 testes de carteira, filtros e seleção de fontes passaram. O navegador Master mostrou pedidos no ranking e não registrou chamada ao caminho separado de devoluções na validação. O recorte padrão do ranking da Transmissão ficou entre 5,143 e 6,592 s nas três medições. A Geografia de contingência ficou entre 5,236 e 16,754 s. A migração do ranking para a réplica de faturados e a fonte fiscal própria da Geografia continuam necessárias.

#### Carteira de Clientes na réplica de pedidos faturados

O serviço privado de Pedidos Faturados recebeu a consulta `visao=clientes`. Ela prepara o ranking, o total de pedidos e de devoluções por cliente, a primeira compra na réplica inteira, a última compra no recorte, os vendedores disponíveis e a série mensal dos cinco primeiros clientes. A leitura preserva as filiais autorizadas pelo gateway e exige a réplica reconciliada. A interface candidata tem a opção `VITE_CARTEIRA_PREPARADA`, ainda desligada em produção.

No ensaio com 740.000 movimentos sintéticos e 38.737 clientes, o histórico consultado de janeiro de 2002 a dezembro de 2026 levou 4,60 e 4,58 s na VPS. Com serialização e compressão, as rodadas ficaram em 4,70 e 4,73 s, com 906.017 bytes. O recorte mensal de 243 clientes ficou entre 8 e 33 ms com a compressão. Passaram os 13 testes de Faturados e os 25 testes da carteira e consultas comerciais. O serviço privado está ativo e retorna 503 para a carteira enquanto a réplica aguarda carga. Faltam a comparação com as vendas e devoluções reais de cada casa e o aceite no navegador antes de ativar a opção.

O coletor de Pedidos Faturados agora reaproveita a conexão de leitura entre lotes. Cada snapshot é encerrado antes da pausa. Se a conexão cair no meio de uma página, o lote e as metas são revertidos juntos e a leitura tenta novamente a partir do último marcador confirmado. O teste interrompeu o segundo lote depois de gravar uma linha, confirmou a reabertura da conexão e verificou que o resultado final preservou as duas notas, sem duplicatas, e as duas metas mensais. Os 14 testes de Faturados passaram. O arquivo foi instalado na VPS enquanto a carga ainda aguardava Comissões.

A atualização de Pedidos em Aberto passou a usar WAL nas três filiais. Ler o Resumo Financeiro ou Comissões deixou de travar a gravação da réplica. O teste manteve uma leitura aberta enquanto a atualização gravava a nova versão e verificou as duas versões em sequência. Passaram os 26 testes de Pedidos em Aberto, Resumo e Comissões. Depois da conversão, as três bases estavam reconciliadas, com idade de 3, 33 e 14 segundos. As rotas internas autenticadas de Pedidos em Aberto, Resumo Financeiro e Comissões responderam com HTTP 200.

#### Comissões da Chevrolet e início de Pedidos Faturados

A versão pública 2.14.0 (`5e3201328765bf15564bd50f7ef2dafe16115270`) habilitou Comissões da Chevrolet pela VPS após a reconciliação das filiais 2 e 3. A consulta interna de 01/01/1900 a 03/12/2026 retornou 1.122 linhas consolidadas em 0,519 s, 1.122 na filial 2 em 0,119 s e zero na filial 3 em 0,003 s. A mesma consulta retornou 2.417 linhas da Transmissão em 0,354 s. Nas três aberturas do mês corrente no navegador Master da Chevrolet, as dez linhas ficaram disponíveis em 1,680, 0,670 e 0,564 s. Como a tela consulta um mês por vez, os números de todo o histórico são da API interna. Os quatro testes do fluxo de Comissões passaram.

A captura de Pedidos Faturados iniciou automaticamente depois de Comissões. As primeiras janelas da Transmissão gravaram 763, 1.151 e 1.394 linhas. A Chevrolet está na mesma fila. O ranking da Carteira, os indicadores restantes do Dashboard e as demais leituras de pedidos ainda aguardam a réplica reconciliada.

A versão 2.14.1 (`7b318223f1347686d22c00c55440e6ec5a4fbf3d`) deixou de executar as consultas da Visão Geral enquanto a aba Metas está aberta. Na Pelegrini, Metas Diárias passou a iniciar no mês aplicado, sem consultar primeiro o mês anterior nem buscar uma fonte separada de devoluções. Os 46 testes de Dashboard e troca de empresa passaram. No navegador Master da Chevrolet, a aba que apresentou erro na 2.14.0 exibiu a lista em 7,613, 10,466 e 8,361 s na 2.14.1, desde a navegação. O carregamento ainda usa a consulta de compatibilidade de pedidos e ultrapassa 5 s.

O atualizador de Faturados foi preparado para usar WAL antes da reconciliação inicial ou incremental. Os 14 testes de Faturados passaram. O arquivo da VPS foi atualizado sem reiniciar a carga em execução da Transmissão. A primeira rotina incremental aplicará a mudança à filial que já estava em carga.

O log dos dois encaminhamentos ao executável Windows registrou três solicitações de Distribuidores com HTTP 504 entre 04:23 e 04:25 UTC. A consulta ao log às 07:22 UTC não encontrou acesso posterior. Essa verificação cobre somente os dois encaminhamentos monitorados. O pico de RAM do Windows ainda depende da medição na loja.

O Comparativo do Dashboard passou a reaproveitar a consulta candidata de Pedidos Faturados e os indicadores de Produtos usados na Visão Geral. O teste mostra a projeção do vendedor com os totais preparados e confirma que a consulta de pedidos brutos fica desativada. Passaram 39 testes do Dashboard. A parte de Faturados depende da mesma opção de publicação e da liberação da réplica por casa.

A Carteira e o Dashboard candidatos oferecem Todo o histórico no filtro, da data mínima do RSYS até o dia atual. Os testes confirmam que Buscar consulta a réplica da filial e mantém desativada a consulta de pedidos brutos. Passaram 60 testes da Carteira, da consulta autenticada e do Dashboard. Em cópias parciais dos primeiros anos da Transmissão, o Dashboard devolveu 40.654 registros em 127 a 141 ms e a Carteira devolveu 4.742 clientes em 329 a 423 ms. A troca do plano de leitura não trouxe melhora consistente nesses ensaios. A base parcial serve para preparar a consulta e não substitui a validação do histórico completo.

#### Recuperação de Cotações Abertas da Transmissão

Uma atualização de `ParamControle` na filial 1 reteve o marcador de Cotações Abertas. O RSYS rastreava a tabela sem identificar as colunas alteradas. A Transmissão ganhou uma réplica nova em 306,53 s, com uma leitura limitada por vez. A reconciliação conferiu os pedidos por intervalo de código e confirmou as 77.243 cotações. A réplica anterior foi preservada. Nas bases conciliadas, o atualizador passou a verificar o período contábil e os dois parâmetros de ICMS usados no cálculo de margem. Alterações sem efeito nesses valores deixam a atualização prosseguir. Alterações relevantes e mudanças durante a carga inicial continuam exigindo nova conferência. Os três testes focados passaram.

Na versão pública 2.14.1, o navegador Master da Transmissão abriu o histórico completo em 1,018, 0,791 e 0,668 s. A segunda página abriu em 0,841, 0,714 e 0,759 s. Na Chevrolet, o navegador abriu o histórico de 452.193 cotações em 1,045 s e a segunda página em 0,850 s. A primeira consulta interna da Transmissão levou 53 ms e a da Chevrolet 259 ms. A carga de Pedidos Faturados retomou automaticamente na Transmissão em julho de 2011, a partir do último marcador confirmado.

O host do SQL Server reportou 1.080 MiB disponíveis de 32.767 MiB na consulta pontual durante a migração. A consulta não mediu o consumo de `api_sql_server.exe`.

#### Metas Diárias a partir da réplica de Faturados

A consulta privada de Faturados passou a preparar por vendedor o faturamento líquido e a maior meta do mês de referência. Ela preserva o critério do mês parcial e calcula a lista de vendedores antes de aplicar a seleção. Na interface candidata, gerentes e Master consultam esse resultado e deixam de solicitar pedidos brutos na aba Metas. A opção de publicação é `VITE_METAS_DIARIAS_PREPARADAS`, ainda desativada no portal público.

Na cópia parcial da Transmissão, a apuração de novembro de 2013 devolveu 24 vendedores em 9 a 10 ms. O intervalo de 2001 a janeiro de 2014 devolveu 135 vendedores em 0,581 a 0,660 s. Os 14 testes da réplica e os 48 testes de Metas e Dashboard passaram. A API interna já está instalada e devolve HTTP 503 para uma filial ainda em carga, sem interromper o coletor. A produção aguarda a réplica conciliada, a conferência dos totais reais e a medição no navegador.

#### Geografia comercial a partir da réplica de Faturados

A Geografia comercial candidata passou a receber o mapa, os clientes, a série por localidade e os dados de inatividade em uma consulta. A VPS apura notas, devoluções, vendedores e datas sobre a réplica; o navegador aplica apenas os recortes da seleção geográfica aos dados agrupados. Quando essa opção está disponível, a subaba não dispara a consulta de pedidos brutos nem uma segunda consulta da Carteira. A Geografia gerencial com a fonte fiscal própria continua sendo a primeira opção para os perfis autorizados.

Na cópia parcial da Transmissão, novembro de 2016 devolveu 396 clientes ativos no recorte, sem divergência de total líquido, número de pedidos ou última compra em relação à Carteira. O recorte de maio de 2001 a março de 2017 conferiu para os 13.274 clientes. Os tempos com serialização e compressão foram 0,249 a 0,278 s no mês e 2,330 a 2,683 s no recorte histórico disponível, com 68.682 e 604.997 bytes. Passaram 14 testes da réplica de Faturados e 29 testes da interface. A consulta interna está instalada. A publicação e o aceite no navegador dependem da conciliação.

Na cópia até janeiro de 2023, a consulta geográfica passou de 4,009 para 2,962 s ao ler os campos já projetados. Os 19.228 clientes, a série mensal e as opções de vendedor coincidiram. Também conferiram o mês de junho de 2022 e o ano de 2021. Os 14 testes de Faturados passaram e a API interna já usa essa projeção.

#### Cadência de sincronização durante a carga de Faturados

O túnel de leitura do RSYS atingiu nove conexões concorrentes, acima dos oito canais configurados no Windows. A VPS passou a escalonar 18 atualizadores em intervalos de 30 s nos arquivos `67-pelegrini-cadencia-vps.conf` dos timers. Em janelas de quatro minutos antes e depois, as falhas de início desses serviços passaram de 28 para 10. O pico da primeira amostra após o escalonamento foi de oito conexões. A atualização de Vendas Perdidas da Chevrolet passou para os segundos 10 e 40, após a medição indicar um pico nos segundos 20 e 50.

Na Chevrolet, a réplica de títulos passou a usar WAL para que a leitura e a gravação possam ocorrer simultaneamente. O serviço do Resumo Financeiro recebeu acesso aos arquivos auxiliares do SQLite no diretório da réplica. Três ciclos seguidos concluíram. A API de títulos devolveu HTTP 200 para as duas filiais físicas da Chevrolet e para a Transmissão, com 5 a 22 s de idade. No navegador Master, a tabela Faturado a Receber da Chevrolet abriu em 2,268 s após o clique.

#### Histórico de Pedidos Faturados no portal

A Transmissão concluiu e conciliou a captura na VPS. A versão pública 2.14.2 habilitou a Carteira, o Dashboard, Metas e a Geografia comercial a partir dessa réplica. A consulta integral conferiu 22.530 clientes e o faturamento líquido da Carteira coincidiu com a Geografia. O navegador recebeu a participação por cliente em formato numérico, inclusive para percentuais antes serializados como texto em notação científica. O gateway de Faturados passou a tolerar até 10 s de consulta na VPS, preservando a medição de 5 s no navegador como critério de aceite.

A VPS prepara a Carteira e a Geografia histórica antes da abertura e atualiza os resultados com base na versão da réplica. No navegador Master da Transmissão, o histórico completo ficou visível em 1,907 s na Carteira, 3,440 s no Dashboard, 4,037 s em Metas e 1,521 s na Geografia comercial. Os quatro testes observaram HTTP 200 na rota preparada após o filtro. Na API interna, três consultas da Carteira preparada devolveram os 22.530 clientes entre 0,238 e 0,275 s. A primeira leitura da lista privada de Faturados levou 7,170 s. A Chevrolet iniciou a carga pela filial física 2 depois da conciliação da Transmissão.

A versão 2.14.4 passou a carregar as vendas de Campanhas pela réplica de Produtos. As páginas usam a mesma versão e preservam a distinção entre pedidos e devoluções da origem. No navegador Master, a Transmissão abriu em 2,487 s com três páginas autenticadas e a Chevrolet em 0,778 s com uma. Os testes de valores, vendedores, filtros e paginação passaram. O teste de margem por marca falhou também no código anterior, em uma execução isolada.

Durante a carga da Chevrolet, o processo da VPS chegou ao limite de 192 MiB por causa do cache dos arquivos locais. O limite aumentou para 384 MiB com o processo em execução. O coletor manteve a mesma conexão de origem e a pausa de oito segundos entre lotes.

A versão 2.14.5 usa os ajustes da réplica de Produtos na receita de Metas. O histórico abriu em 2,945 s no navegador Master da Transmissão, com pedidos, comissões e ajustes atendidos pelas rotas preparadas. Os itens do detalhe de clientes também passaram a ser consultados na réplica com o código do cliente aplicado na VPS. A API interna conferiu o filtro nas duas casas em 21 e 32 ms no recorte de novembro.

A atualização de Faturados registra a revisão do conteúdo na mesma transação das notas, metas e marcador. A Carteira e a Geografia históricas reaproveitam os resultados quando a verificação na origem avança sem alterar as notas ou metas. Em uma cópia parcial da Chevrolet até junho de 2010, com 292.670 fatos, as consultas locais de Carteira, Dashboard, Metas e Geografia levaram entre 0,434 e 1,216 s. Esse ensaio usou apenas os anos já copiados.

A VPS passou a manter a série diária dos itens de Produtos. O atualizador recalcula os dias de origem e de destino quando uma nota é movida e conserva os grupos mensais ao abrir Detalhes com todo o histórico. A série de novembro e os indicadores coincidiram com a consulta diária anterior nas duas casas. A API interna leu a série integral em 0,959 s na Transmissão e 1,918 s na Chevrolet. A versão pública 2.14.7 abriu Detalhes no navegador Master da Transmissão em 2,854 s, usando as consultas preparadas de Produtos, Faturados e Comissões. A opção da Chevrolet aguarda a conclusão de Faturados.

#### Reteste do Resumo Financeiro nas duas casas

Na versão 2.14.7, a sessão Master abriu as seis abas do Resumo Financeiro sem restringir o período. O Diagnóstico, Em Aberto, Análise de Cliente, Faturado a Receber e a fila do Agente receberam HTTP 200 das rotas preparadas. A fila mostrou a tabela sem disparar uma cobrança. O Acompanhamento consultou as intervenções pela integração existente, com o limite de 200 registros.

| Aba | Chevrolet | Transmissão |
| --- | ---: | ---: |
| Diagnóstico | 0,947 s | 1,016 s |
| Em Aberto | 2,238 s | 2,347 s |
| Análise de Cliente | 1,063 s | 0,885 s |
| Faturado a Receber | 3,197 s | 3,216 s |
| Agente, primeira abertura da fila | 1,386 s | 0,880 s |
| Acompanhamento | 0,706 s | 0,699 s |

Comparativos da Transmissão exibiu os cenários do histórico completo em 2,204 s. A consulta de Pedidos Faturados retornou HTTP 200 em 2,036 s.

#### Preparo dos totais históricos da Chevrolet

A VPS passou a guardar os totais de todo o histórico da Chevrolet que alimentam Visão geral e Comparativos sem filtro de vendedor ou de movimento. Em uma cópia isolada com 258.692 registros até setembro de 2016, a primeira leitura sem preparo levou 8,454 s. O processo em segundo plano calculou o resultado em 2,049 s e três leituras do mesmo conteúdo levaram aproximadamente 1 ms cada. Os totais, a versão e o instante de origem coincidiram. Passaram 15 testes, incluindo o acesso com filtros de vendedor e de devoluções. A ativação da interface aguarda a conciliação da carga e a validação da API nas duas filiais físicas.

O limite de cache do coletor na VPS passou a 768 MiB quando a cópia chegou a janeiro de 2019. O processo continuou com o mesmo PID e nenhum reinício. A leitura do RSYS manteve uma conexão, páginas de até 5.000 linhas e oito segundos de pausa entre os lotes.

Os históricos de Carteira e Geografia aplicam a seleção de vendedor antes de agrupar os movimentos quando já existe uma lista de vendedores da mesma versão dos fatos. O Dashboard escolhe a leitura sequencial da cópia local quando o recorte cobre o arquivo inteiro. Em uma cópia da Chevrolet até abril de 2021, as respostas coincidiram nos seis ensaios com um ou três vendedores. O Dashboard passou de 9,825 e 1,221 s para 0,865 e 1,072 s. A Carteira passou de 4,394 e 4,193 s para 0,935 e 2,973 s. A Geografia passou de 4,611 e 4,723 s para 1,142 e 2,452 s. Passaram os 15 testes. A medição do recorte final no navegador aguarda a carga.

Após a troca no servidor, o navegador Master da Transmissão voltou a abrir todo o histórico na Carteira em 2,323 s, no Dashboard em 2,532 s, em Metas em 0,996 s, na Geografia comercial em 1,255 s e em Comparativos em 2,032 s. As cinco consultas novas retornaram HTTP 200.

#### Produtos em produção com todo o histórico

Na versão 2.14.7, o navegador Master confirmou cinco abas das duas casas. Cada medição exigiu HTTP 200 da rota preparada, sem restrição de datas, e conteúdo da aba visível.

| Aba | Transmissão | Chevrolet |
| --- | ---: | ---: |
| Marcas | 1,176 s | 1,424 s |
| Top Produtos | 0,742 s | 0,761 s |
| Categorias | 0,587 s | 0,577 s |
| Sem Giro | 0,582 s | 0,577 s |
| Resumo NF | 0,591 s | 0,713 s |

#### Memória medida no Windows da Pelegrini

Em 12 amostras do Windows às 07h40–07h42 de 03/12/2026, o processo `api_sql_server.exe` ficou ausente e o uso total de RAM foi de aproximadamente 97%. A consulta no servidor confirmou `ApiSqlServer` parado. O portal manteve os relatórios já migrados na VPS e a captura de Pedidos Faturados da Chevrolet continuou pelo túnel SQL. O log dos encaminhamentos monitorados ao executável permaneceu sem novas chamadas de relatório após 01h25.

O próprio SQL Server reportou 25.003 MiB de memória física em uso, dos quais 24.534 MiB estavam em páginas bloqueadas. Na mesma medição, o Windows tinha 1.026 MiB livres de 32.767 MiB. Esses números são do servidor da loja. A configuração de memória do SQL Server permaneceu como estava.

Com `ApiSqlServer` parado, o navegador Master abriu todo o histórico de Cotações em 1,244 s na Transmissão, com 77.243 registros, e em 3,609 s na Chevrolet, com 452.193 registros. As chamadas das duas casas e das duas páginas seguintes devolveram HTTP 200 pela VPS.

#### Pedidos Faturados da Chevrolet em produção

A captura terminou e conciliou as filiais físicas 2 e 3 em 03/12/2026. O Dashboard da filial 2 contou 771.669 registros e a filial 3 ficou vazia. Carteira e Geografia da filial 2 devolveram os mesmos 62.284 clientes e o total de R$ 122.005.716,97. As respostas internas de todo o histórico ficaram entre 0,005 e 1,327 s para as quatro visões. A idade da origem no teste foi de até 14,9 s.

O preparo da VPS passou a registrar a versão do conteúdo na mesma leitura usada para o cálculo. Quando a cópia avança sem alterar os fatos, a consulta pode aproveitar o cálculo e devolver a data da leitura atual. O primeiro preparo esbarrou no limite de tempo com o disco frio. O serviço ganhou 90 segundos e até 1.200 MiB na VPS. O serviço de consulta recebeu até 896 MiB. Passaram 15 testes e o preparo voltou a concluir normalmente.

A versão pública 2.14.8 (`56179b47c0f9c14c63bd66a66fb569c1179b26d6`) ativou a réplica na Chevrolet. No navegador Master, cada medição começou no clique em Buscar com Todo o histórico selecionado e exigiu uma nova resposta HTTP 200 e conteúdo visível.

| Tela | Chevrolet |
| --- | ---: |
| Carteira | 3,765 s |
| Dashboard | 1,236 s |
| Metas | 0,807 s |
| Geografia comercial | 1,932 s |
| Comparativos | 1,185 s |
| Detalhes | 2,952 s |

#### Carteira da Chevrolet durante a atualização

Em produção, uma consulta integral à Carteira atingiu o limite de 15 s quando a versão pronta envelheceu. O rastreamento direto na cópia da VPS mediu 31,334 s, com 22,348 s no agrupamento dos movimentos e 5,907 s na busca da primeira compra por cliente. Como o atualizador preparava várias telas em sequência, o recálculo podia concorrer com o próprio carregamento do portal.

A versão 2.14.9 (`a0550902fe6bc592032a63f101e68afa1f508d36`) lê o último relatório integral confirmado enquanto o serviço dedicado atualiza a Carteira da filial 2 da Chevrolet. A tela mostra o horário real da última leitura e volta a consultar em oito segundos quando recebe a indicação de atualização. Essa versão anterior fica disponível por até cinco minutos, com a origem da réplica ativa. Ao atingir o limite ou ficar sem um relatório preparado, a API retorna indisponibilidade imediatamente. A busca do histórico sem filtro de vendedor deixou de executar a agregação durante o acesso ao portal.

Em três consultas HTTP isoladas com o relatório real de 62.285 clientes e uma atualização em curso simulada, a API publicada devolveu o mesmo conteúdo e o horário antigo em 0,692, 0,699 e 0,717 s. Com a versão preparada vigente, a mesma consulta interna de produção levou 0,665 s. O primeiro ciclo dedicado refez a Carteira em 32 s sob carga, enquanto o relatório anterior continuou disponível. Passaram 15 testes do serviço e 23 da interface.

A réplica passou a indexar somente os fatos elegíveis para a primeira compra da Chevrolet. Em uma cópia isolada, a consulta das 62.285 primeiras compras devolveu as mesmas datas e passou de 292 ms para 136 ms. O plano na réplica de produção confirmou o uso do novo índice, com a atualização incremental em execução.

Na verificação em produção após a troca, quatro consultas com uma versão mais nova ainda em preparo devolveram a lista integral em 0,726, 0,873, 1,140 e 1,439 s. Todas retornaram HTTP 200 e 62.285 clientes. A quinta leitura, com a versão já preparada, levou 0,984 s. A sessão autenticada no navegador interno precisa ser restabelecida para medir a renderização da nova versão.

#### Limite de memória do SQL Server da Pelegrini

O SQL Server 2012 tinha limite de 26.000 MiB, aproximadamente 25.314 MiB de RAM física em uso e 910 MiB disponíveis no Windows antes da alteração. O cache de páginas do banco era o maior consumidor interno, com 23.632 MiB. O limite foi reduzido para 24.576 MiB sem reiniciar o SQL Server. Três amostras após o ajuste registraram de 1.662 a 1.671 MiB disponíveis no Windows, sem indicação de pressão de memória do processo e sem consultas esperando concessão de memória. As amostras cobrem o período imediato após a mudança.

#### Abertura do Dashboard da Chevrolet

Em 03/12, às 08h50, o Dashboard exibiu erro na versão 2.14.8. No mesmo intervalo, a consulta de Produtos da Chevrolet retornou HTTP 500 ao conectar ao SQL Server. A versão publicada 2.14.10 (`e4767187b13fb6983b71bbe486ef6a74196ee0b8`) usa a réplica da VPS também quando precisa das linhas de Produtos para completar o Dashboard e seus filtros. A tela de erro permite tentar de novo e uma falha transitória na réplica recebe uma tentativa automática adicional.

O atualizador passou a reaproveitar os agregados quando os documentos notificados não removem nem inserem linhas no relatório. Um ciclo lento que termine com uma leitura vencida conserva o marcador confirmado, e os endpoints continuam conferindo o frescor antes de servir. O serviço recebeu mais espaço para o cache na VPS. Passaram 17 testes de Produtos em Python. Os testes da interface registraram 52 aprovações e uma falha em Campanhas que também foi reproduzida no código anterior.

Três rodadas com as rotas internas de produção para o período de 1 a 3 de dezembro retornaram nove respostas HTTP 200. O painel de Produtos levou de 0,112 a 0,535 s, as linhas de Produtos de 0,067 a 0,379 s e o painel de Pedidos Faturados de 0,009 a 0,016 s. A aba do navegador interno aguardava autenticação para o teste da interface.
