"""Apuração mensal, em centavos, diretamente no razão contábil replicado."""
from collections import defaultdict
from contextlib import closing
from datetime import date, datetime, timezone
import json
import sqlite3
from unicodedata import normalize

from carregar_financeiro import estado_atual
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE


CONTA_AJUSTES_ANTERIORES = '9.9.9.99.91.00468'
LOTE_ENCERRAMENTO = 150

GRUPOS_POR_FILIAL = {
    '1004': {'3.1.1.01.04': 'Receitas Financeiros', '3.1.2.01.01.00402': 'Custos de Vendas de Serviços',
             '4.1.2.01.02': 'Impostos'},
    '10041': {'3.1.1.01.03': 'Receitas Financeiros', '3.1.1.02.04': 'Outras Receitas não Operacionais'},
}
GRUPOS_COMUNS = {
    CONTA_AJUSTES_ANTERIORES: 'Ajustes de Exercícios Anteriores',
    '3.1.1.01': 'Receitas', '3.1.1.02': 'Impostos', '3.1.1.03': 'Outras Receitas Operacionais',
    '3.1.2.01.02': 'Custos de Vendas de Serviços', '3.1.2.01': 'Custos de Vendas de Mercadorias',
    '3.1.2.02': 'Outras Despesas com vendas', '3.2.1': 'Despesas com Pessoal', '3.2.2': 'Despesas Gerais',
    '3.2.3': 'Despesas Financeiros', '3.2.4': 'Depreciações e Amortizações',
    '3.3': 'Outras Receitas e Despesas não Operacionais', '3.4': 'Provisão Para IRPJ e CSLL',
    '4.1.1.01.02': 'Custos de Vendas de Mercadorias', '4.1.1': 'Receitas',
    '4.1.2.01.01': 'Receitas Financeiros', '4.1.2': 'Outras Receitas Operacionais',
    '4.1.3': 'Outras Receitas não Operacionais',
    '5.1.1.02.01': 'Custos de Vendas de Serviços', '5.1.1.01.04': 'Despesas com Pessoal de Vendas',
    '5': 'Impostos', '6': 'Outras Despesas',
}


def grupo_contabil(empresa, codigo, descricao):
    nome_ascii = normalize('NFKD', descricao.casefold()).encode('ascii', 'ignore').decode()
    if codigo.startswith(('3.1.1.01.', '4.1.1.', '5.')) and 'devolu' in nome_ascii:
        return 'Devoluções'
    partes = codigo.split('.')
    especificos = GRUPOS_POR_FILIAL[empresa]
    for n in range(len(partes), 0, -1):
        prefixo = '.'.join(partes[:n])
        grupo = especificos.get(prefixo) or GRUPOS_COMUNS.get(prefixo)
        if grupo:
            return grupo
    return 'Outras contas de resultado'


def _livros(diretorio, empresa, filial):
    if empresa not in ESCOPOS or (filial is not None and filial not in ESCOPOS[empresa].filiais):
        raise ValueError('Filial fora do escopo financeiro')
    filiais = (filial,) if filial is not None else ESCOPOS[empresa].filiais
    arquivos = [(f, arquivo) for f in filiais for arquivo in sorted(diretorio.glob(f'livro-{empresa}-{f}-*.sqlite'))]
    if not arquivos:
        raise RelatorioVencido('O livro da filial ainda não está disponível')
    return arquivos


def consultar(diretorio, empresa, filial=None, *, inicio=None, fim=None, instante=None, somente_resultado=False):
    instante = instante or datetime.now(timezone.utc)
    livros = [(f, consultar_livro(arquivo, empresa, f, inicio=inicio, fim=fim, instante=instante))
              for f, arquivo in _livros(diretorio, empresa, filial)]
    dados = []
    if somente_resultado:
        totais = defaultdict(int)
        for f, livro in livros:
            for mes, _, _, _, centavos, _ in livro['dados']:
                totais[f, mes] += centavos
        dados = [dict(cod_empresa_bi=empresa, filial=f, ano_mes=mes, centavos=centavos)
                 for (f, mes), centavos in sorted(totais.items())]
    else:
        contas = sorted({codigo for _, livro in livros for _, codigo, *_ in livro['dados']})
        ordem = {codigo: n for n, codigo in enumerate(contas, 1)}
        grupos = {}
        for f, livro in livros:
            for mes, codigo, nivel, descricao, centavos, _ in livro['dados']:
                descricao = (descricao or '').rstrip()
                chave = codigo, descricao
                if chave not in grupos:
                    grupos[chave] = grupo_contabil(empresa, codigo, descricao)
                dados.append(dict(cod_empresa_bi=empresa, empresa=str(f), ano_mes=mes, codigo=codigo,
                                  descricao=descricao, nivel=nivel, grupo=grupos[chave], ordem=ordem[codigo],
                                  valor=centavos / 100, lancamento_direto=True))
    return {'dados': dados, 'origem': min(livro['origem'] for _, livro in livros),
            'versao': '|'.join(livro['versao'] for _, livro in livros)}


def consultar_patrimonio(diretorio, empresa, filial=None, *, inicio=None, fim=None, instante=None):
    instante = instante or datetime.now(timezone.utc)
    livros = [(f, consultar_livro(arquivo, empresa, f, inicio=inicio, fim=fim, instante=instante, patrimonio=True))
              for f, arquivo in _livros(diretorio, empresa, filial)]
    dados = [dict(cod_empresa_bi=empresa, filial=f, ano_mes=mes, tradutor=tradutor, codigo=codigo,
                  nivel=nivel, descricao=(descricao or '').rstrip(), tipo=tipo, gravacao=gravacao,
                  centavos=centavos, quantidade=quantidade, com_valor=com_valor)
             for f, livro in livros for (mes, tradutor, codigo, nivel, descricao, tipo, gravacao,
                                        centavos, quantidade, com_valor) in livro['dados']]
    return {'dados': dados, 'origem': min(livro['origem'] for _, livro in livros),
            'versao': '|'.join(livro['versao'] for _, livro in livros)}


def fechamentos_livro(destino):
    """O RSYS separa os zeramentos anuais das duas casas no lote de encerramento."""
    chaves = []
    for lote, numero, primeiro, ultimo, nulos in destino.execute('''SELECT lote,numero,
        MIN(substr(data,1,10)),MAX(substr(data,1,10)),SUM(data IS NULL)
        FROM livro WHERE lote=? GROUP BY lote,numero ORDER BY lote,numero''', (LOTE_ENCERRAMENTO,)):
        if nulos or not primeiro or primeiro != ultimo or not primeiro.endswith('-12-31'):
            raise RelatorioVencido('O lote de encerramento mudou no RSYS')
        chaves.append((lote, numero))
    return chaves


def consultar_livro(arquivo, empresa, filial, *, inicio=None, fim=None, instante=None, patrimonio=False):
    if empresa not in ESCOPOS or filial not in ESCOPOS[empresa].filiais:
        raise ValueError('Filial fora do escopo financeiro')
    instante = instante or datetime.now(timezone.utc)
    try:
        with closing(sqlite3.connect(arquivo.resolve().as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            db.execute('BEGIN')
            estado = estado_atual(db)
            if not estado or estado[1:3] != (empresa, filial) or not (estado[8] and estado[9]):
                raise RelatorioVencido('O livro contábil ainda não foi conciliado')
            origem = datetime.fromisoformat(estado[6])
            if not 0 <= (instante - origem).total_seconds() < VALIDADE.total_seconds():
                raise RelatorioVencido('O livro contábil está desatualizado')
            if patrimonio:
                dados = apurar_patrimonio(db, inicio=inicio, fim=fim)
            else:
                dados = apurar_livro(db, fechamentos_livro(db), inicio=inicio, fim=fim)
    except sqlite3.Error as erro:
        raise RelatorioVencido('O livro contábil está indisponível') from erro
    return {'dados': dados, 'origem': origem, 'versao': f'{estado[4]}:{estado[5]}'}


def _meses(inicio, fim):
    if ((inicio is not None and type(inicio) is not date) or (fim is not None and type(fim) is not date)
            or (inicio is not None and fim is not None and inicio > fim)):
        raise ValueError('Período contábil inválido')
    return (inicio.isoformat()[:7] if inicio else '0001-01', fim.isoformat()[:7] if fim else '9999-12')


def apurar_patrimonio(destino, *, inicio=None, fim=None):
    """Conserva os movimentos de ativo e passivo por mês, conta e tipo de gravação."""
    return destino.execute('''SELECT S.mes,S.conta,P.codigo,P.nivel,P.descricao,S.tipo,NULLIF(S.gravacao,-32768),
            CASE WHEN S.valores>0 THEN S.centavos END,S.total,S.valores
        FROM saldos S JOIN plano P ON P.tradutor=S.conta
        WHERE S.mes BETWEEN ? AND ? AND S.total>0 AND substr(P.codigo,1,2) IN ('1.','2.')
        ORDER BY S.mes,P.codigo,S.conta,S.tipo,S.gravacao''', _meses(inicio, fim)).fetchall()


def apurar_livro(destino, fechamentos, *, inicio=None, fim=None):
    """Subtrai apenas os lançamentos de encerramento confirmados na origem."""
    a_partir, ate = _meses(inicio, fim)
    chaves = set()
    for chave in fechamentos:
        if not isinstance(chave, (tuple, list)) or len(chave) != 2 or any(type(valor) is not int for valor in chave):
            raise ValueError('Chave de encerramento contábil inválida')
        chaves.add(tuple(chave))
    return destino.execute('''WITH ajustes_encerramento AS (
        SELECT substr(L.data,1,7) mes,L.conta,
            SUM(CASE WHEN L.tipo='C' THEN -L.centavos ELSE L.centavos END) centavos,
            -COUNT(*) linhas
        FROM json_each(:fechamentos) F
        JOIN livro L ON L.lote=json_extract(F.value,'$[0]') AND L.numero=json_extract(F.value,'$[1]')
        WHERE substr(L.data,1,7) BETWEEN :inicio AND :fim AND L.centavos IS NOT NULL
          AND ((L.tipo='C' AND L.gravacao IN (0,1)) OR (L.tipo='D' AND L.gravacao=0))
        GROUP BY substr(L.data,1,7),L.conta
    ), movimentos AS (
        SELECT S.mes,S.conta,CASE WHEN S.tipo='C' THEN S.centavos ELSE -S.centavos END centavos,S.valores linhas
        FROM saldos S WHERE S.mes BETWEEN :inicio AND :fim AND S.valores>0
          AND ((S.tipo='C' AND S.gravacao IN (0,1)) OR (S.tipo='D' AND S.gravacao=0))
        UNION ALL SELECT mes,conta,centavos,linhas FROM ajustes_encerramento
    )
    SELECT M.mes,P.codigo,P.nivel,P.descricao,SUM(M.centavos),SUM(M.linhas)
    FROM movimentos M JOIN plano P ON P.tradutor=M.conta
    WHERE substr(P.codigo,1,2) IN ('3.','4.','5.','6.') OR P.codigo=:ajustes_anteriores
    GROUP BY M.mes,P.tradutor HAVING SUM(M.linhas)>0
    ORDER BY M.mes,P.codigo,P.tradutor''', dict(inicio=a_partir, fim=ate, fechamentos=json.dumps(sorted(chaves)),
                                             ajustes_anteriores=CONTA_AJUSTES_ANTERIORES)).fetchall()
