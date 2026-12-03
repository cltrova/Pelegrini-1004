"""Captura contábil privada, por filial física e chave primária do RSYS."""
from datetime import datetime, timezone
from decimal import Decimal

from estoque_rsys import ESCOPOS


CHAVE_LANCAMENTO = ('NumLote', 'NumLancamento', 'NumSequencia', 'TipoLancamento', 'CodConta', 'CodContrapartida')
LIMITES_LANCAMENTO = (999, 999_999_999, 999_999, None, 999_999, 999_999)
TABELAS_CONTABEIS = ('ExercicioContabil', 'PlanoContas', 'LancamentosContabeis')
MAX_ALTERACOES = 10_000
MAX_LINHAS_LOTE = 10_000


def iniciar_snapshot(cursor, empresa, *, watermark=None, amostra=False):
    observado_em = datetime.now(timezone.utc)
    cursor.execute('''SET NOCOUNT ON; SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 1800;
        SET TRANSACTION ISOLATION LEVEL SNAPSHOT; BEGIN TRANSACTION;
        SELECT DB_NAME(),SYSUTCDATETIME(),CHANGE_TRACKING_CURRENT_VERSION(),
            CONVERT(varchar(36),database_guid),CONVERT(varchar(36),recovery_fork_guid)
        FROM sys.database_recovery_status WHERE database_id=DB_ID()''')
    banco, _, atual, guid, fork = cursor.fetchone()
    if banco != ESCOPOS[empresa].banco or not guid or not fork:
        raise ValueError('Banco de origem da captura contábil mudou')
    identidade = f'{guid}:{fork}'
    if amostra:
        return identidade, None, observado_em
    colunas = ','.join(f"CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('dbo.{tabela}'))" for tabela in TABELAS_CONTABEIS)
    cursor.execute('SELECT ' + colunas)
    minima = cursor.fetchone()
    ancora = atual if watermark is None else watermark
    if atual is None or any(v is None or not 0 <= v <= ancora <= atual for v in minima):
        raise ValueError('Change Tracking contábil ausente ou versão de captura vencida')
    return identidade, atual, observado_em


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


def _chave_origem(valores):
    chave = tuple(str(valor) if tipo is None else int(valor)
                  for valor, tipo in zip(valores, LIMITES_LANCAMENTO, strict=True))
    _chave(chave)
    return chave


def _valores_origem(data, gravacao, valor):
    if data is not None and not isinstance(data, datetime):
        raise ValueError('Data contábil inválida')
    centavos = Decimal(valor) * 100 if valor is not None else None
    if centavos is not None and centavos != centavos.to_integral_value():
        raise ValueError('Valor contábil tem fração de centavo')
    return (data.isoformat() if data else None, int(gravacao) if gravacao is not None else None,
            int(centavos) if centavos is not None else None)


def lancamentos(cursor, empresa, filial, periodo, *, depois=None, tamanho=500):
    _filial(empresa, filial)
    _periodo(periodo)
    if type(tamanho) is not int or not 1 <= tamanho <= MAX_LINHAS_LOTE:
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
    for loja, exercicio, *campos in cursor.fetchall():
        if int(loja) != filial or exercicio != periodo:
            raise ValueError('Lançamento fora do escopo de captura')
        chave = _chave_origem(campos[:6])
        if (linhas and chave == linhas[-1][:6]) or chave == depois:
            raise ValueError('A leitura repetiu a chave primária contábil')
        linhas.append((*chave, *_valores_origem(*campos[6:])))
    return linhas


def alteracoes(cursor, empresa, filial, periodo, anterior, atual):
    _filial(empresa, filial)
    _periodo(periodo)
    if type(anterior) is not int or type(atual) is not int or not 0 <= anterior <= atual:
        raise ValueError('Versões contábeis inválidas')
    colunas = ('Empresa', 'Periodo', *CHAVE_LANCAMENTO)
    selecao = ','.join(f'T.{c}' for c in colunas)
    chave_sql = ' AND '.join(f'L.{c}=T.{c}' for c in colunas)
    cursor.execute(f'''DECLARE @anterior bigint=%s,@atual bigint=%s,@filial numeric(2,0)=%s,@periodo varchar(20)=%s;
        SELECT TOP ({MAX_ALTERACOES + 1}) {selecao},L.Empresa,L.DataMovimento,L.TipoGravacao,L.ValorMovimento
        FROM CHANGETABLE(CHANGES dbo.LancamentosContabeis,@anterior) T
        LEFT JOIN dbo.LancamentosContabeis L ON {chave_sql}
        WHERE T.Empresa=@filial AND T.Periodo=@periodo AND T.SYS_CHANGE_VERSION<=@atual OPTION (MAXDOP 1)''',
                   (anterior, atual, filial, periodo))
    linhas = cursor.fetchall()
    if len(linhas) > MAX_ALTERACOES:
        raise ValueError('Volume de mudanças contábeis exige nova captura')
    exclusoes, atualizacoes = [], []
    for loja, exercicio, *campos in linhas:
        if int(loja) != filial or exercicio != periodo or (campos[6] is not None and int(campos[6]) != filial):
            raise ValueError('Alteração contábil fora do escopo')
        chave = _chave_origem(campos[:6])
        if campos[6] is None:
            exclusoes.append(chave)
        else:
            atualizacoes.append((*chave, *_valores_origem(*campos[7:])))
    cursor.execute('''DECLARE @anterior bigint=%s,@atual bigint=%s,@filial numeric(2,0)=%s,@periodo varchar(20)=%s;
        SELECT CASE WHEN EXISTS (SELECT 1 FROM CHANGETABLE(CHANGES dbo.ExercicioContabil,@anterior) T
            WHERE T.Empresa=@filial AND T.Periodo=@periodo AND T.SYS_CHANGE_VERSION<=@atual)
            OR EXISTS (SELECT 1 FROM CHANGETABLE(CHANGES dbo.PlanoContas,@anterior) T
                JOIN dbo.ExercicioContabil X ON X.EmpresaPlano=T.Empresa AND X.Periodo=T.Periodo
                WHERE X.Empresa=@filial AND X.Periodo=@periodo AND T.SYS_CHANGE_VERSION<=@atual)
        THEN 1 ELSE 0 END OPTION (MAXDOP 1)''', (anterior, atual, filial, periodo))
    recarregar, = cursor.fetchone()
    plano = contas(cursor, empresa, filial, periodo) if recarregar else None
    if plano == []:
        raise ValueError('Plano contábil deixou de existir')
    return exclusoes, atualizacoes, plano
