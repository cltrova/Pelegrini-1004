"""Consulta paginada da Central sobre o catálogo e os movimentos locais."""
from collections import OrderedDict, defaultdict
from contextlib import closing
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from heapq import nsmallest
import json
import sqlite3
from threading import Lock
from unicodedata import combining, normalize
from zoneinfo import ZoneInfo

from central_estoque_metricas import consumo_recente, situacao
from estoque_painel import origem_reconciliada
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE


LISTAS = {'grupo', 'marca', 'filial', 'localizacao', 'situacao', 'linha', 'classe_abc'}
NUMEROS = ('quantidade', 'valor', 'custo_medio')
DATAS = ('ultima_movimentacao', 'ultima_compra', 'ultima_venda')
ORDENS = {'grupo_marca_produto', 'produto_asc', 'produto_desc', 'quantidade_asc',
          'quantidade_desc', 'valor_asc', 'valor_desc'}
PARAMETROS = ({'cod_empresa_bi', 'cod_empresa', 'painel', 'modo', 'formato', 'pagina',
               'tamanho_pagina', 'ordem', 'busca', 'produto', 'estoque'} | LISTAS |
              {f'{campo}_{sufixo}' for campo in NUMEROS for sufixo in ('min', 'max')} |
              {f'{campo}_{sufixo}' for campo in DATAS for sufixo in ('ini', 'fim', 'sem_data')})
ESTADOS = {'out', 'critical', 'low', 'available'}
_RESULTADOS = OrderedDict()
_RESULTADOS_LOCK = Lock()


def _decimal(texto):
    if not texto:
        return None
    try:
        valor = Decimal(texto)
    except InvalidOperation as erro:
        raise ValueError('Número inválido') from erro
    if not valor.is_finite() or not Decimal('-1e18') <= valor <= Decimal('1e18'):
        raise ValueError('Número inválido')
    return valor


def _data(texto):
    if not texto:
        return None
    if texto != date.fromisoformat(texto).isoformat():
        raise ValueError('Data fora do formato ISO')
    return texto


def _limites(minimo, maximo):
    if minimo is not None and maximo is not None and minimo > maximo:
        raise ValueError('Limites invertidos')
    return minimo, maximo


def _texto(valor):
    return str(valor if valor is not None else '').strip()


def _comparar(valor):
    return normalize('NFC', _texto(valor)).casefold()


@lru_cache(maxsize=4096)
def _ordenar_texto(valor):
    if valor.isascii():
        return (valor, valor)
    decomposto = normalize('NFD', valor)
    return (''.join(c for c in decomposto if not combining(c)), decomposto)


@dataclass(frozen=True, slots=True)
class Filtros:
    cod_empresa: int | None
    detalhado: bool
    pagina: int
    tamanho: int
    ordem: str
    listas: dict
    busca: str
    produto: str
    estoque: str
    numeros: tuple
    datas: tuple


def ler_filtros(pares, empresa):
    if set(pares) - PARAMETROS or any(len(valores) > (30 if nome in LISTAS else 1) or
            any(len(valor) > 160 for valor in valores) for nome, valores in pares.items()):
        raise ValueError('Filtro inválido')
    unicos = {nome: valores[0] for nome, valores in pares.items() if nome not in LISTAS}
    listas = {nome: {_comparar(v) for v in pares[nome]} for nome in LISTAS if nome in pares}
    permitidas = ESCOPOS[empresa].filiais
    cod_empresa = int(unicos['cod_empresa']) if 'cod_empresa' in unicos else None
    modo, formato = unicos.get('modo'), unicos.get('formato')
    ordem = unicos.get('ordem', 'grupo_marca_produto')
    pagina, tamanho = int(unicos.get('pagina', '1')), int(unicos.get('tamanho_pagina', '50'))
    estoque = unicos.get('estoque', 'todos')
    if (modo not in ('consolidado', 'detalhado') or formato != 'pagina' or ordem not in ORDENS
            or not 1 <= pagina <= 2_147_483_647 or not 1 <= tamanho <= 200 or estoque not in ('todos', 'com', 'sem')
            or (cod_empresa is not None and cod_empresa not in permitidas)
            or not listas.get('filial', set()) <= set(map(str, permitidas))
            or not listas.get('situacao', set()) <= ESTADOS):
        raise ValueError('Página ou filial inválida')
    numeros = tuple(_limites(_decimal(unicos.get(f'{nome}_min')), _decimal(unicos.get(f'{nome}_max')))
                    for nome in NUMEROS)
    datas = []
    for nome in DATAS:
        inicio, fim = _limites(_data(unicos.get(f'{nome}_ini')), _data(unicos.get(f'{nome}_fim')))
        ausente = unicos.get(f'{nome}_sem_data')
        if ausente not in (None, 'true', 'false'):
            raise ValueError('Filtro de data inválido')
        datas.append((inicio, fim, ausente == 'true'))
    return Filtros(cod_empresa, modo == 'detalhado', pagina, tamanho, ordem, listas,
                   _comparar(unicos.get('busca')), _comparar(unicos.get('produto')), estoque, numeros, tuple(datas))


@dataclass(frozen=True, slots=True)
class Chave:
    produto: int
    filial: int
    ordem: tuple
    quantidade: Decimal
    valor: Decimal
    custo: Decimal | None
    datas: tuple


def _chaves(catalogo, filtros):
    opcoes = {nome: set() for nome in ('grupos', 'marcas', 'linhas', 'localizacoes')}
    filiais = {}
    candidatas = defaultdict(list)
    listas = filtros.listas
    seletores = {nome: valores for nome, valores in listas.items() if nome != 'situacao'}
    campos_datas = tuple(f'data_{nome}' for nome, limites in zip(DATAS, filtros.datas, strict=True) if any(limites))
    filtra_custo = any(v is not None for v in filtros.numeros[2])
    ordem_por_descricao = filtros.ordem == 'grupo_marca_produto'
    for produto, filial, fonte in catalogo.execute('SELECT produto,filial,registro FROM itens'):
        linha = json.loads(fonte)
        grupo = _texto(linha.get('grupo'))
        marca = _texto(linha.get('marca'))
        linha_nome = _texto(linha.get('linha'))
        localizacao = _texto(linha.get('localizacao_produto'))
        if grupo:
            opcoes['grupos'].add(grupo)
        if marca and ('grupo' not in listas or _comparar(grupo) in listas['grupo']):
            opcoes['marcas'].add(marca)
        if linha_nome:
            opcoes['linhas'].add(linha_nome)
        if localizacao:
            opcoes['localizacoes'].add(localizacao)
        filiais[filial] = _texto(linha.get('empresa'))
        if filtros.cod_empresa is not None and filial != filtros.cod_empresa:
            continue
        if seletores:
            selecoes = {'grupo': grupo, 'marca': marca, 'linha': linha_nome, 'localizacao': localizacao,
                        'filial': str(filial), 'classe_abc': linha.get('classe_abc')}
            if any(_comparar(selecoes[nome]) not in valores for nome, valores in seletores.items()):
                continue
        if filtros.busca or filtros.produto:
            identificacao = tuple(_comparar(v) for v in (produto, linha.get('produto'), linha.get('nr_fabricante'),
                                                         linha.get('nr_original')))
            if filtros.produto and not any(filtros.produto in campo for campo in identificacao):
                continue
            if filtros.busca and not any(filtros.busca in campo for campo in
                    (*identificacao, _comparar(linha.get('aplicacao_produto')), _comparar(marca))):
                continue
        quantidade = Decimal(linha['quantidade_estoque'])
        if (filtros.estoque == 'com' and quantidade <= 0) or (filtros.estoque == 'sem' and quantidade > 0):
            continue
        local = _comparar(localizacao)
        ordem_texto = (_comparar(grupo), _comparar(marca), _comparar(linha.get('produto')), local) if ordem_por_descricao else ('', '', '', local)
        datas = tuple((linha.get(nome) or '')[:10] for nome in campos_datas) if campos_datas else ()
        chave = Chave(produto, filial, ordem_texto, quantidade, Decimal(linha['valor_estoque']),
                      Decimal(linha['custo_medio']) if filtra_custo else None, datas)
        candidatas[(filial, produto) if filtros.detalhado else (produto,)].append(chave)
    opcoes = {campo: sorted(valores, key=str.casefold) for campo, valores in opcoes.items()}
    opcoes['filiais'] = [{'codigo': codigo, 'nome': nome} for codigo, nome in sorted(filiais.items())]
    return candidatas, opcoes


def _consumo_do_produto(consumos, produto, filiais):
    dados = [consumos[filial, produto] for filial in filiais if (filial, produto) in consumos]
    if dados:
        return sum(v for v, _ in dados), min(d for _, d in dados)
    return None


def _entre(valor, minimo, maximo):
    return ((minimo is None or (valor is not None and valor >= minimo)) and
            (maximo is None or (valor is not None and valor <= maximo)))


def _data_confere(valor, inicio, fim, ausente):
    if not any((inicio, fim, ausente)):
        return True
    return (not valor and ausente) or (bool(valor) and bool(inicio or fim) and _entre(valor, inicio, fim))


def _ordenacao(chave, ordem, quantidade, valor):
    produto, filial = chave.produto, chave.filial
    grupo, marca, nome, local = chave.ordem
    desempate = (produto, filial, _ordenar_texto(local))
    if ordem == 'grupo_marca_produto':
        return (*map(_ordenar_texto, (grupo, marca, nome)), *desempate)
    if ordem.startswith('produto'):
        return (produto if ordem.endswith('asc') else -produto, *desempate)
    valor_ordem = quantidade if ordem.startswith('quantidade') else valor
    return (valor_ordem if ordem.endswith('asc') else -valor_ordem, *desempate)


def consultar_catalogo(catalogo, empresa, filtros, consumos, hoje):
    candidatas, opcoes = _chaves(catalogo, filtros)
    estoque = ESCOPOS[empresa].filiais
    totais = dict(quantidade_estoque=Decimal(0), valor_estoque=Decimal(0), produtos_com_estoque=0,
                  produtos_sem_estoque=0, total_produtos=0)
    contagem, produtos, linhas_paginaveis = 0, set(), []
    estados = filtros.listas.get('situacao')
    datas = tuple(limites for limites in filtros.datas if any(limites))
    limites_quantidade, limites_valor, limites_custo = filtros.numeros
    filtra_quantidade = limites_quantidade != (None, None)
    filtra_valor = limites_valor != (None, None)
    filtra_custo = limites_custo != (None, None)
    for grupo, linhas in candidatas.items():
        quantidade = sum(linha.quantidade for linha in linhas)
        valor = sum(linha.valor for linha in linhas)
        if (filtra_quantidade and not _entre(quantidade, *limites_quantidade)
                or filtra_valor and not _entre(valor, *limites_valor)):
            continue
        if filtra_custo:
            custo = (max(linha.custo for linha in linhas) if filtros.detalhado else
                     valor / quantidade if quantidade else None)
            if not _entre(custo, *limites_custo):
                continue
        if datas and not all(_data_confere(max(linha.datas[i] for linha in linhas), *limites)
                             for i, limites in enumerate(datas)):
            continue
        produto = grupo[-1]
        if estados:
            consumo = consumos.get(grupo) if filtros.detalhado else _consumo_do_produto(consumos, produto, estoque)
            if situacao(quantidade, consumo, hoje) not in estados:
                continue
        contagem += len(linhas)
        produtos.add(produto)
        com_estoque = sum(linha.quantidade > 0 for linha in linhas)
        totais['quantidade_estoque'] += quantidade
        totais['valor_estoque'] += valor
        totais['produtos_com_estoque'] += com_estoque
        totais['produtos_sem_estoque'] += len(linhas) - com_estoque
        if filtros.detalhado:
            linhas_paginaveis.extend((_ordenacao(ln, filtros.ordem, ln.quantidade, ln.valor), ln) for ln in linhas)
        else:
            linhas_paginaveis.append((_ordenacao(linhas[0], filtros.ordem, quantidade, valor), linhas))
    totais['total_produtos'] = len(produtos)
    inicio = (filtros.pagina - 1) * filtros.tamanho
    pagina = nsmallest(inicio + filtros.tamanho, linhas_paginaveis, key=lambda par: par[0])[inicio:]
    chaves_pagina = defaultdict(list)
    for _, selecionado in pagina:
        for ln in ((selecionado,) if filtros.detalhado else selecionado):
            chaves_pagina[(ln.filial, ln.produto)].append(ln)
    status = _situacoes_pagina(candidatas, chaves_pagina, filtros, consumos, hoje)
    itens = _itens_pagina(catalogo, chaves_pagina, status, filtros.detalhado)
    total_itens = contagem if filtros.detalhado else len(produtos)
    return dict(release='pelegrini-central-replica', cod_empresa_bi=int(empresa), cod_empresas=list(estoque),
                totais={k: float(v) if isinstance(v, Decimal) else v for k, v in totais.items()}, opcoes=opcoes,
                itens=itens, pagina=filtros.pagina, tamanho_pagina=filtros.tamanho, total_registros=contagem,
                total_itens=total_itens, total_paginas=(total_itens + filtros.tamanho - 1) // filtros.tamanho)


def _situacoes_pagina(candidatas, chaves, filtros, consumos, hoje):
    status = {}
    if filtros.detalhado:
        for chave, selecionadas in chaves.items():
            quantidade = sum(ln.quantidade for ln in candidatas[chave]) * len(selecionadas)
            status[chave] = {'situacao': situacao(quantidade, consumos.get(chave), hoje)}
        return status
    por_produto = defaultdict(list)
    for filial, produto in chaves:
        por_produto[produto].append(filial)
    for produto, filiais in por_produto.items():
        repeticoes = {filial: len(chaves[filial, produto]) for filial in filiais}
        linhas = candidatas[produto,]
        quantidade = sum(ln.quantidade * repeticoes[ln.filial] for ln in linhas)
        valor = sum(ln.valor * repeticoes[ln.filial] for ln in linhas)
        consumo = _consumo_do_produto(consumos, produto, filiais)
        status[produto,] = dict(situacao=situacao(quantidade, consumo, hoje), quantidade_consolidada=float(quantidade),
                                valor_estoque_consolidado=float(valor),
                                custo_medio_consolidado=float(valor / quantidade) if quantidade else None)
    return status


def _itens_pagina(catalogo, chaves, status, detalhado):
    if not chaves:
        return []
    marcadores = ','.join(['(?,?)'] * len(chaves))
    params = tuple(v for chave in chaves for v in chave)
    linhas = catalogo.execute(f'''WITH selecao(filial,produto) AS (VALUES {marcadores})
        SELECT I.filial,I.produto,I.registro FROM selecao S JOIN itens I
        ON I.produto=S.produto AND I.filial=S.filial ORDER BY I.produto,I.filial,I.ordinal''', params)
    ordem = {chave: i for i, chave in enumerate(chaves)}
    itens = []
    for filial, produto, fonte in linhas:
        linha = json.loads(fonte)
        linha.update(status[(filial, produto) if detalhado else (produto,)])
        linha.update(cod_empresa_bi=int(linha['cod_empresa_bi']), cod_empresa=filial, cod_produto=produto)
        for campo in ('quantidade_estoque', 'valor_estoque', 'custo_medio', 'custo_fornecedor', 'custo_ultima_compra'):
            linha[campo] = float(linha[campo])
        linha.update(custo=linha['custo_medio'], tipo_relatorio='ESTOQUE ATUAL - CUSTO MEDIO',
                     operacao_ultima_compra=None, operacao_ultima_transferencia=None, cod_cliente_ultima_venda=None,
                     cliente_ultima_venda=None, quantidade_compra_produto=None)
        itens.append(linha)
    return sorted(itens, key=lambda ln: ordem[ln['cod_empresa'], ln['cod_produto']])


def consultar_central(base, diretorio, filtros, *, instante=None):
    instante = instante or datetime.now(timezone.utc)
    hoje = instante.astimezone(ZoneInfo('America/Sao_Paulo')).date()
    arquivo = (diretorio / f'central-{base.empresa}.sqlite').resolve()
    if not arquivo.is_file():
        raise RelatorioVencido('O catálogo da Central ainda não está disponível')
    try:
        return _consultar_arquivos(base, arquivo, filtros, instante, hoje)
    except (sqlite3.Error, OSError) as erro:
        raise RelatorioVencido('Catálogo da Central indisponível') from erro


def estado_catalogo(catalogo, empresa, instante):
    _, versao, origem = _estado_catalogo(catalogo, empresa, instante)
    return versao, origem


def _estado_catalogo(catalogo, empresa, instante):
    estado = catalogo.execute('SELECT identidade,watermark,origem,carregado,reconciliado FROM estado WHERE empresa=?',
                              (empresa,)).fetchone()
    if not estado or not (estado[3] and estado[4]):
        raise RelatorioVencido('O catálogo da Central ainda não foi reconciliado')
    origem = datetime.fromisoformat(estado[2])
    if not timedelta(0) <= instante - origem < VALIDADE:
        raise RelatorioVencido('O catálogo da Central venceu')
    return estado[0], estado[1], origem


def _chave_filtros(filtros):
    listas = tuple((nome, tuple(sorted(valores))) for nome, valores in sorted(filtros.listas.items()))
    return (filtros.cod_empresa, filtros.detalhado, filtros.pagina, filtros.tamanho, filtros.ordem,
            listas, filtros.busca, filtros.produto, filtros.estoque, filtros.numeros, filtros.datas)


def _consultar_arquivos(base, arquivo, filtros, instante, hoje):
    estatistica = arquivo.stat()
    with closing(sqlite3.connect(arquivo.as_uri() + '?mode=ro', uri=True, timeout=2)) as catalogo:
        catalogo.execute('BEGIN')
        identidade_catalogo, versao_catalogo, origem_catalogo = _estado_catalogo(catalogo, base.empresa, instante)
        with closing(base._db.cursor()) as db:
            db.begin()
            origem_movimentos, versao_movimentos = origem_reconciliada(db, instante)
            identidade_movimentos, = db.execute('SELECT identidade FROM captura').fetchone()
            chave = (arquivo, estatistica.st_dev, estatistica.st_ino, base, hoje,
                     identidade_catalogo, versao_catalogo, identidade_movimentos, versao_movimentos,
                     _chave_filtros(filtros))
            with _RESULTADOS_LOCK:
                dados = _RESULTADOS.get(chave)
                if dados is not None:
                    _RESULTADOS.move_to_end(chave)
            if dados is None:
                consumos = consumo_recente(db, base.empresa, hoje)
            db.commit()
        origem = min(origem_catalogo, origem_movimentos)
        if dados is None:
            dados = consultar_catalogo(catalogo, base.empresa, filtros, consumos, hoje)
            with _RESULTADOS_LOCK:
                _RESULTADOS[chave] = dados
                _RESULTADOS.move_to_end(chave)
                while len(_RESULTADOS) > 16:
                    _RESULTADOS.popitem(last=False)
    dados = dict(dados, origem_dados=origem.isoformat(), atualizado_em=origem.isoformat(),
                 consulta_em=instante.isoformat())
    return {'dados': dados, 'origem': origem, 'versao': f'{versao_catalogo}:{versao_movimentos}'}
