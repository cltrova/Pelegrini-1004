"""Página e totalizadores de pedidos faturados com a réplica reconciliada da VPS."""
from collections import Counter, defaultdict
from contextlib import closing
from datetime import date, datetime, timezone
from decimal import Decimal
import json
import sqlite3
import unicodedata

from carregar_pedidos_faturados import ESCALA_FATOS, estado_atual, ler_metas_locais
from estoque_rsys import ESCOPOS
from historico import RelatorioVencido, VALIDADE, VersaoTrocada
from pedidos_faturados import Somatorio, _metas_por_vendedor, _registros
from produtos_rsys import BLOCKED_NAMES, BLOCKED_SELLERS


FATOS_DO_RECORTE = '''WITH F AS (
    SELECT F.grupo,F.tipo,V.meta,F.totais,CASE WHEN F.tipo=1 THEN 1
        ELSE COALESCE(V.quantidade,M.quantidade,1) END repeticoes
    FROM fatos F LEFT JOIN metas_mes M ON F.tipo=2 AND M.mes=substr(F.data,1,7)
    LEFT JOIN metas_vendedor V ON V.mes=M.mes AND V.vendedor=CAST(json_extract(F.grupo,'$[8]') AS TEXT)
    WHERE F.data>=:inicio AND F.data<:fim
      AND (:vendedores='[]' OR CAST(json_extract(F.grupo,'$[8]') AS TEXT) IN
            (SELECT value FROM json_each(:vendedores)))
      AND (:movimento IS NULL OR F.tipo=:movimento))'''


def _multiplicadores(db, inicio, fim):
    metas = _metas_por_vendedor(ler_metas_locais(db, inicio[:7], fim[:7]))
    for (ano, mes), (codigos, vendedores) in metas.items():
        ch = f'{ano:04d}-{mes:02d}'
        if not codigos:
            continue
        db.execute('INSERT INTO metas_mes VALUES (?,?)', (ch,len(codigos)))
        for vendedor, registros in vendedores.items():
            valores = Counter(v for codigo in codigos for v in registros.get(codigo,[None]))
            db.executemany('INSERT INTO metas_vendedor VALUES (?,?,?,?)',
                           ((ch,str(vendedor),None if v is None else str(v.normalize()),n) for v,n in valores.items()))


def _decimal(v):
    return Decimal(v) / ESCALA_FATOS if v is not None else None


def _dashboard(db, empresa, filial, params):
    escopo_transmissao = '''HAVING COALESCE(nullif(trim(nome),''),codigo)<>''
        AND ((tipo=1 AND ABS(valor)>0) OR (tipo=2 AND nullif(trim(pedido),'') IS NOT NULL
            AND (ABS(valor)>0 OR ABS(SUM(repeticoes*json_extract(totais,'$[6]')))>0)))''' if empresa == '1004' else ''
    db.execute('CREATE TEMP TABLE recorte_dashboard AS ' + FATOS_DO_RECORTE + '''
        SELECT tipo,meta,substr(MAX(json_extract(totais,'$[1]')),1,7) mes,
            nullif(CAST(json_extract(grupo,'$[2]') AS TEXT),'0') pedido,
            COALESCE(CAST(json_extract(grupo,'$[3]') AS TEXT),'') cliente,
            COALESCE(CAST(json_extract(grupo,'$[8]') AS TEXT),'') codigo,
            json_extract(grupo,'$[9]') nome,
            MAX(json_extract(totais,'$[2]')) nota,
            SUM(repeticoes*json_extract(totais,'$[7]')) valor
        FROM F GROUP BY grupo,tipo,meta ''' + escopo_transmissao, params)
    if empresa == '1004':
        vendedores_bloqueados = []
        codigos_bloqueados = set(map(str, BLOCKED_SELLERS))
        for codigo, nome in db.execute('SELECT DISTINCT codigo,nome FROM recorte_dashboard'):
            nome_normalizado = ''.join(c for c in unicodedata.normalize('NFD', nome or '').upper()
                                       if not unicodedata.combining(c))
            if codigo in codigos_bloqueados or any(termo in nome_normalizado for termo in BLOCKED_NAMES):
                vendedores_bloqueados.append((codigo, nome))
        db.executemany('DELETE FROM recorte_dashboard WHERE codigo=? AND nome IS ?', vendedores_bloqueados)
    total, pedidos, clientes, distintos = db.execute('''SELECT COUNT(*),COUNT(*) FILTER (WHERE tipo=2),
        COUNT(DISTINCT cliente),
        COUNT(DISTINCT COALESCE('P:'||pedido, 'NF:'||nullif(nota,0), 'ID:'||rowid)) FILTER (WHERE tipo=2)
        FROM recorte_dashboard''').fetchone()
    metas = defaultdict(Decimal)
    for codigo, meta in db.execute('''SELECT codigo,MAX(CAST(meta AS NUMERIC)) FROM recorte_dashboard
            WHERE tipo=2 AND meta IS NOT NULL AND CAST(meta AS NUMERIC)>0 GROUP BY codigo,mes'''):
        metas[codigo] += Decimal(str(meta))
    vendedores = [
        dict(codigo=codigo, nome=nome, meta=metas[codigo], movimentos=quantidade,
             faturado=_decimal(vendas or 0), devolucoes=_decimal(devolucoes or 0))
        for codigo, nome, quantidade, vendas, devolucoes in db.execute('''SELECT codigo,MIN(nome),
            COUNT(*) FILTER (WHERE tipo=2),SUM(ABS(valor)) FILTER (WHERE tipo=2),
            SUM(ABS(valor)) FILTER (WHERE tipo=1) FROM recorte_dashboard GROUP BY codigo ORDER BY codigo''')
    ]
    return dict(empresa=empresa, filial=filial, registros=total, clientes=clientes, movimentos_venda=pedidos,
                pedidos_distintos=distintos, vendedores=vendedores)


def consultar(diretorio, empresa, filial, *, inicio=None, fim=None, limite=50, offset=0, versao=None, agora=None,
              visao='lista', vendedores=(), movimento=None):
    if (empresa not in ESCOPOS or type(filial) is not int or filial not in ESCOPOS[empresa].filiais
            or (inicio is not None and type(inicio) is not date) or (fim is not None and type(fim) is not date)
            or (inicio is not None and fim is not None and inicio > fim)
            or type(limite) is not int or not 1 <= limite <= 100 or type(offset) is not int or not 0 <= offset <= 2_147_483_647
            or visao not in ('lista', 'dashboard') or movimento not in (None, 1, 2)
            or not isinstance(vendedores, (tuple, list)) or len(vendedores)>64
            or any(not isinstance(v, str) or not v.isascii() or not v.isdecimal() or len(v)>12 for v in vendedores)
            or (visao == 'lista' and (vendedores or movimento is not None))):
        raise ValueError('Filtro de pedidos faturados inválido')
    params = dict(inicio=(inicio or date.min).isoformat(), fim=(fim or date.max).isoformat()+'Z',
                  limite=limite, offset=offset, vendedores=json.dumps(vendedores), movimento=movimento)
    agora = agora or datetime.now(timezone.utc)
    try:
        arquivo = diretorio / f'faturados-{empresa}-{filial}.sqlite'
        with closing(sqlite3.connect(arquivo.resolve().as_uri()+'?mode=ro',uri=True,timeout=2)) as db:
            db.executescript('''CREATE TEMP TABLE metas_vendedor (mes TEXT, vendedor TEXT, meta TEXT, quantidade INTEGER);
                CREATE INDEX metas_vendedor_mes ON metas_vendedor(mes,vendedor);
                CREATE TEMP TABLE metas_mes (mes TEXT PRIMARY KEY,quantidade INTEGER NOT NULL) WITHOUT ROWID;''')
            db.execute('BEGIN')
            estado = estado_atual(db)
            if (not estado or (estado['empresa'],estado['filial']) != (empresa,filial) or estado['proximo'] is not None
                    or not estado['reconciliada'] or db.execute('PRAGMA user_version').fetchone()[0] != 2):
                raise RelatorioVencido('Pedidos faturados aguardam a carga e a reconciliação da filial')
            origem = datetime.fromisoformat(estado['origem'])
            if not 0 <= (agora-origem).total_seconds() < VALIDADE.total_seconds():
                raise RelatorioVencido('Pedidos faturados aguardam atualização')
            revisao = f"{estado['identidade']}:{estado['watermark']}@{estado['origem']}"
            if versao is not None and versao != revisao:
                raise VersaoTrocada('A versão dos faturados mudou')
            _multiplicadores(db, params['inicio'], params['fim'])
            if visao == 'dashboard':
                return dict(dados=_dashboard(db, empresa, filial, params), origem=origem, versao=revisao)
            db.execute('CREATE TEMP TABLE recorte AS ' + FATOS_DO_RECORTE + '''
                SELECT grupo,tipo,meta,MIN(json_extract(totais,'$[0]')) inicio,MAX(json_extract(totais,'$[1]')) fim,
                    MAX(json_extract(totais,'$[2]')) documento,
                    SUM(repeticoes*json_extract(totais,'$[3]')) bruto,SUM(repeticoes*json_extract(totais,'$[4]')) desconto,
                    SUM(repeticoes*json_extract(totais,'$[5]')) liquido,SUM(repeticoes*json_extract(totais,'$[6]')) venda,
                    SUM(repeticoes*json_extract(totais,'$[7]')) liquido_final,SUM(repeticoes*json_extract(totais,'$[8]')) custo,
                    MAX(json_extract(totais,'$[9]')) comissao,MAX(json_extract(totais,'$[10]')) nota
                FROM F GROUP BY grupo,tipo,meta ORDER BY grupo,tipo,meta''', params)
            total, pedidos, devolucoes, vendas = db.execute('''SELECT COUNT(*),COUNT(*) FILTER (WHERE tipo=2),
                SUM(liquido_final) FILTER (WHERE tipo=1),SUM(liquido_final) FILTER (WHERE tipo=2) FROM recorte''').fetchone()
            grupos = {}
            for chave, meta, primeira, ultima, doc, *valores in db.execute('''WITH P AS (
                    SELECT rowid id FROM recorte ORDER BY fim DESC,rowid LIMIT :limite OFFSET :offset)
                SELECT R.grupo,R.meta,R.inicio,R.fim,R.documento,R.bruto,R.desconto,R.liquido,R.venda,R.liquido_final,
                    R.custo,R.comissao,R.nota FROM P JOIN recorte R ON R.rowid=P.id ORDER BY R.fim DESC,R.rowid''', params):
                chave = json.loads(chave)
                if chave[-1] is not None:
                    chave[-1] = datetime.fromisoformat(chave[-1])
                grupos[(*chave, Decimal(meta) if meta is not None else None)] = Somatorio(datetime.fromisoformat(primeira),
                    datetime.fromisoformat(ultima),doc,*(_decimal(v) for v in valores))
    except sqlite3.DatabaseError as erro:
        raise RelatorioVencido('Réplica de pedidos faturados indisponível') from erro
    dados = dict(empresa=empresa, filial=filial, itens=_registros(empresa, grupos), total=total, pedidos=pedidos,
                 vendas=_decimal(vendas or 0), devolucoes=_decimal(devolucoes or 0))
    return dict(dados=dados, origem=origem, versao=revisao)
