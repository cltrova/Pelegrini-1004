"""Captura contábil privada, por filial física e chave primária do RSYS."""
from datetime import datetime
from decimal import Decimal

from estoque_rsys import ESCOPOS


CHAVE_LANCAMENTO = ('NumLote', 'NumLancamento', 'NumSequencia', 'TipoLancamento', 'CodConta', 'CodContrapartida')
LIMITES_LANCAMENTO = (999, 999_999_999, 999_999, None, 999_999, 999_999)


def _filial(empresa, filial):
    if empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais:
        raise ValueError('Filial fora do escopo financeiro')


def _periodo(periodo):
    if type(periodo) is not str or not 1 <= len(periodo) <= 20 or not periodo.strip() or periodo != periodo.strip():
        raise ValueError('Período contábil inválido')


def _chave(chave):
    if not isinstance(chave, tuple) or len(chave) != len(CHAVE_LANCAMENTO):
        raise ValueError('Chave de lançamento inválida')
    for parte, limite in zip(chave, LIMITES_LANCAMENTO, strict=True):
        if limite is None:
            if type(parte) is not str or len(parte) != 1:
                raise ValueError('Tipo de lançamento inválido')
        elif type(parte) is not int or not -limite <= parte <= limite:
            raise ValueError('Código fora da chave de lançamento')


def exercicios(cursor, empresa, filial):
    _filial(empresa, filial)
    cursor.execute('''SELECT Periodo, EmpresaPlano FROM dbo.ExercicioContabil
        WHERE Empresa=%s ORDER BY Periodo OPTION (MAXDOP 1)''', (filial,))
    return {periodo: int(plano) for periodo, plano in cursor.fetchall()}


def contas(cursor, empresa, filial, periodo):
    _filial(empresa, filial)
    _periodo(periodo)
    cursor.execute('''SELECT P.Tradutor,P.NumConta,P.Nivel,P.Descricao
        FROM dbo.ExercicioContabil X JOIN dbo.PlanoContas P ON P.Empresa=X.EmpresaPlano AND P.Periodo=X.Periodo
        WHERE X.Empresa=%s AND X.Periodo=CONVERT(varchar(20),%s) ORDER BY P.Tradutor OPTION (MAXDOP 1)''', (filial, periodo))
    return [(int(codigo), numero, int(nivel) if nivel is not None else None, descricao)
            for codigo, numero, nivel, descricao in cursor.fetchall()]


def lancamentos(cursor, empresa, filial, periodo, *, depois=None, tamanho=500):
    _filial(empresa, filial)
    _periodo(periodo)
    if type(tamanho) is not int or not 1 <= tamanho <= 2000:
        raise ValueError('Tamanho do lote contábil inválido')
    params = [filial, periodo]
    filtro = ''
    if depois is not None:
        _chave(depois)
        partes = []
        for posicao, coluna in enumerate(CHAVE_LANCAMENTO):
            partes.append('(' + ' AND '.join([*(f'{c}=%s' for c in CHAVE_LANCAMENTO[:posicao]), f'{coluna}>%s']) + ')')
            params.extend(depois[:posicao + 1])
        filtro = ' AND (' + ' OR '.join(partes) + ') AND NumLote>=%s'
        params.append(depois[0])
    chave_sql = ','.join(CHAVE_LANCAMENTO)
    cursor.execute(f'''SELECT TOP ({tamanho}) Empresa,Periodo,{chave_sql},DataMovimento,TipoGravacao,ValorMovimento
        FROM dbo.LancamentosContabeis WITH (INDEX(PK_LancamentosContabeis), FORCESEEK)
        WHERE Empresa=%s AND Periodo=CONVERT(varchar(20),%s){filtro}
        ORDER BY {chave_sql} OPTION (MAXDOP 1, RECOMPILE)''', tuple(params))
    linhas = []
    for loja, exercicio, lote, numero, sequencia, tipo, conta, contraparte, data, gravacao, valor in cursor.fetchall():
        if int(loja) != filial or exercicio != periodo:
            raise ValueError('Lançamento fora do escopo de captura')
        chave = (int(lote), int(numero), int(sequencia), tipo, int(conta), int(contraparte))
        _chave(chave)
        if (linhas and chave == linhas[-1][:6]) or chave == depois:
            raise ValueError('A leitura repetiu a chave primária contábil')
        if data is not None and not isinstance(data, datetime):
            raise ValueError('Data contábil inválida')
        centavos = Decimal(valor) * 100 if valor is not None else None
        if centavos is not None and centavos != centavos.to_integral_value():
            raise ValueError('Valor contábil tem fração de centavo')
        linhas.append((*chave, data.isoformat() if data else None, int(gravacao) if gravacao is not None else None,
                      int(centavos) if centavos is not None else None))
    return linhas
