# Inteligência geográfica

As rotas ficam no serviço interno existente. O portal encaminha o token de login para o servidor e recebe apenas a projeção autorizada. Os dados fiscais e cadastrais vêm de uma consulta de leitura ao RSYS.

## Configuração da fonte

No serviço Python, configure `GEOGRAFIA_RSYS_URL` com a URL HTTPS do endpoint de leitura do RSYS e `GEOGRAFIA_RSYS_TOKEN` com sua credencial de serviço. O endpoint recebe os parâmetros `cod_empresa_bi` e `data_fim`, ambos parametrizados, por exemplo `cod_empresa_bi=10041&data_fim=2026-11-30`. A leitura fiscal deve incluir o histórico elegível disponível até a data solicitada, com devoluções já assinadas. Aplique o escopo da empresa na consulta de origem.

Use o contrato `pelegrini-geografia-v1`. As propriedades são:

- `cod_empresa_bi` repete a empresa solicitada. Se enviado em cadastro ou movimento, precisa corresponder à mesma empresa.
- `clientes` tem uma linha por identificador global. Envie `id` estável, opaco e comum entre empresas, `nome`, `pais` ISO de duas letras, `uf`, `cidade`, `ibge` com sete dígitos, `atualizado_em` para escolher o cadastro mais recente e `responsaveis`. Use `cliente_ref` apenas para um código que possa abrir o perfil do cliente no Comercial da empresa consultada. Endereço, CNPJ, telefone e outros campos pessoais ficam fora do contrato.
- `movimentos` contém os valores fiscais líquidos por lançamento com `empresa_erp`, `tipo` (`venda` ou `devolucao`), `documento`, `data` fiscal, `cliente_id`, `valor` assinado e `vendedores`. Informe `vendedor_interno` da nota e `vendedor_interno_pedido` do pedido de origem quando houver vínculo confiável. Na devolução, envie `origem_vinculada: true` apenas quando a vinculação foi comprovada, com `vendedor_interno_origem` ou `documento_origem` e `empresa_erp_origem`. A mesma chave fiscal pode ter várias linhas.
- Cada `vendedores` ou `responsaveis` contém `id`, `nome`, `tipo` (`internal` ou `external`) e `situacao` (`active` ou `inactive`), conforme o cadastro.
- `mercado_livre` contém `mapeado: true` e a lista `vendedores_internos` com os códigos **verificados no RSYS da empresa**. A lista vazia deve indicar ausência confirmada do canal. O código usado em outro sistema é específico àquela base. Uma devolução sem origem comprovada permanece no cálculo identificada como não classificada.
- `cobertura` declara `inicio` e `fim` como datas civis inclusivas, `completa` quando o intervalo fiscal foi consultado integralmente, `historico_completo` quando cobre a história elegível até o dia final e `cadastro_completo` quando o cadastro da carteira está íntegro. `cidades` pode restringir a cobertura completa a geocódigos explícitos. Quando ausente ou nulo, a cobertura declarada se aplica a todas as cidades do catálogo.
- Publique `geografia_municipios.json` junto ao serviço. O índice deriva da mesma Malha Municipal do IBGE que o portal usa e reúne geocódigos, nomes e UF sem os polígonos. O campo `municipios` da fonte pode fornecer o catálogo no mesmo formato durante uma instalação de teste. A consulta de municípios sem compra considera apenas localidades com cobertura fiscal confirmada.

## Rotas do portal

- Gerência e Master usam `POST /api/geografia/gerencial/resumo`, `serie`, `opcoes`, `registros` e `exportacao`. Enviam `empresa` e `filters`. O resumo, os registros e a exportação aceitam `locality` como recorte adicional no detalhe. Registros e exportação também aceitam `kind`, `page`, `search`, `sort`, `descending` e `opportunity`. Cada página retorna até 50 linhas. A exportação consulta todo o resultado filtrado, incluindo a busca e a ordenação.
- Vendedor com Comercial liberado usa `GET /api/geografia/vendedor`. O servidor deriva o conjunto de empresas da sessão. Os parâmetros `uf`, `cidade`, `page` e `search` só recortam a carteira já autorizada. Cada página tem até 20 cidades ou, com a cidade selecionada, até 20 clientes. A lista individual devolve apenas `id` e `nome`.

As rotas precisam passar pelo gateway interno e usar o serviço de contas do portal já configurado. Para validar localmente com a API rodando, configure `GEOGRAFIA_API_TARGET` no Vite.
