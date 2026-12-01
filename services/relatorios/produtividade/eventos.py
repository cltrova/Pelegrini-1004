"""Relações mínimas para atualizar só pedidos afetados, incluindo o lado antigo de exclusões."""
from hashlib import sha256
import json
from pathlib import Path

FONTES = {
    # (chave rastreada, associação atual ao pedido, condição sobre o período de CT).
    'AppLogistica.Separacao': ('IdSeparacao', 'JOIN AppLogistica.PedidoSeparacao p ON p.IdSeparacao=c.IdSeparacao', 'p.IdEmpresaCliente'),
    'AppLogistica.PedidoSeparacao': ('IdPedidoSeparacao', 'JOIN AppLogistica.PedidoSeparacao p ON p.IdPedidoSeparacao=c.IdPedidoSeparacao', 'p.IdEmpresaCliente'),
    'AppLogistica.PedidoSeparacaoItem': ('IdPedidoSeparacaoItem', 'JOIN AppLogistica.PedidoSeparacaoItem i ON i.IdPedidoSeparacaoItem=c.IdPedidoSeparacaoItem JOIN AppLogistica.PedidoSeparacao p ON p.IdPedidoSeparacao=i.IdPedidoSeparacao', 'p.IdEmpresaCliente'),
    'AppLogistica.Produtivo': ('IdProdutivo', 'JOIN AppLogistica.Produtivo v ON v.IdProdutivo=c.IdProdutivo JOIN AppLogistica.PedidoSeparacao p ON p.IdSeparacao=v.IdSeparacao', 'p.IdEmpresaCliente'),
    'dbo.MovEstoque': ('NumLancamento', 'JOIN dbo.MovEstoque m ON m.Empresa=c.Empresa AND m.NumLancamento=c.NumLancamento JOIN AppLogistica.PedidoSeparacao p ON p.IdEmpresaCliente=m.Empresa AND p.IdPedidoCliente=m.CodPedido', 'p.IdEmpresaCliente'),
    'dbo.ConferenciaLog': ('NumSequencia', 'JOIN dbo.ConferenciaLog l ON l.Empresa=c.Empresa AND l.NumSequencia=c.NumSequencia JOIN AppLogistica.PedidoSeparacao p ON p.IdEmpresaCliente=l.Empresa AND p.IdPedidoCliente=l.CodPedido', 'p.IdEmpresaCliente'),
}
DIMENSOES = ('dbo.Usuarios', 'dbo.Colaborador', 'AppLogistica.Usuario', 'dbo.Grupos')
CAMINHO = Path(__file__).resolve().parents[3] / 'deploy/operacional/consultas/eventos.sql'


def tabela_ids(c, nome, ids):
    c.execute(f"CREATE TABLE #{nome}(id int PRIMARY KEY)")
    # Somente chaves inteiras internas. Lotes de VALUES limitados pelo SQL Server.
    ids = tuple(sorted(set(map(int, ids))))
    for pos in range(0, len(ids), 400):
        c.execute(f'INSERT INTO #{nome} VALUES ' + ','.join(f'({n})' for n in ids[pos:pos+400]))


def dimensoes_alteradas(c, db, desde):
    relevantes = {
        'dbo.Usuarios': 'Codigo,CodColaborador,Nome',
        'AppLogistica.Usuario': 'IdUsuario,IdColaborador,Nome',
        'dbo.Colaborador': 'Codigo,Nome',
        'dbo.Grupos': "Codigo,CASE WHEN Nome COLLATE Latin1_General_CI_AI LIKE '%FORCA P%' OR Nome COLLATE Latin1_General_CI_AI LIKE '% FP' THEN 1 ELSE 0 END",
    }
    alteradas=set()
    mudaram=set(relevantes)
    if desde is not None:
        c.execute(' UNION ALL '.join(
            f"SELECT '{t}' WHERE EXISTS (SELECT 1 FROM CHANGETABLE(CHANGES {t},%s) c)"
            for t in relevantes), (desde,) * len(relevantes))
        mudaram={t for (t,) in c}
    for tabela, campos in relevantes.items():
        ultima=db.execute('SELECT assinatura FROM assinaturas WHERE tabela=?',(tabela,)).fetchone()
        mudou = tabela in mudaram
        if ultima and not mudou:
            continue
        c.execute(f'SELECT {campos} FROM {tabela} ORDER BY 1')
        assinatura=sha256(json.dumps(c.fetchall(),ensure_ascii=False,default=str).encode()).digest()
        if ultima != (assinatura,):
            if mudou:
                alteradas.add(tabela)
            db.execute('INSERT OR REPLACE INTO assinaturas VALUES(?,?)',(tabela,assinatura))
    return alteradas


def afetados(c, replica, filial, anterior):
    """As dependências antigas ficam na mesma transação SQLite dos fatos."""
    chaves = [f"SELECT 'pedido', {pk} FROM CHANGETABLE(CHANGES {tab},%s) c WHERE c.Empresa=%s"
              for tab, pk in [('dbo.Pedidos','CodPedido'),('dbo.StatusPedidoLog','CodPedido')]]
    args = [anterior, filial, anterior, filial]
    for tab, (pk, _, _) in FONTES.items():
        pred = ' WHERE c.Empresa=%s' if tab.startswith('dbo.') else ''
        chaves.append(f"SELECT '{tab}', c.{pk} FROM CHANGETABLE(CHANGES {tab},%s) c"+pred)
        args.extend((anterior,filial) if pred else (anterior,))
    chaves.append("SELECT 'dbo.Produtos', Codigo FROM CHANGETABLE(CHANGES dbo.Produtos,%s) c")
    c.execute(' UNION ALL '.join(chaves), (*args,anterior))
    por_tabela = {}
    for tabela, chave in c:
        por_tabela.setdefault(tabela, set()).add(chave)
    pedidos = por_tabela.pop('pedido', set())
    atuais = []
    for tab, keys in por_tabela.items():
        keys = list(keys)
        for start in range(0,len(keys),400):
            part = keys[start:start+400]
            marks=','.join('?' for _ in part)
            pedidos.update(r[0] for r in replica.execute(f'SELECT doc FROM elo WHERE tabela=? AND chave IN ({marks})',[tab,*part]))
        if tab in FONTES:
            _, rel, empresa = FONTES[tab]
            atuais.append(f'SELECT DISTINCT p.IdPedidoCliente FROM CHANGETABLE(CHANGES {tab},%s) c {rel} WHERE {empresa}=%s')
    if atuais:
        c.execute(' UNION ALL '.join(atuais), (anterior,filial)*len(atuais))
        pedidos.update(r[0] for r in c)
    return pedidos


def ler(c, filial, pedidos):
    if pedidos is not None:
        tabela_ids(c,'afetados',pedidos)
    cond = '' if pedidos is None else ' AND EXISTS(SELECT 1 FROM #afetados f WHERE f.id=PS.IdPedidoCliente)'
    sql = CAMINHO.read_text()
    sql = sql.replace('S.DataCadastro >= ? AND S.DataCadastro < ?', 'S.DataCadastro IS NOT NULL')
    sql = sql.replace('S.IdEmpresa BETWEEN ? AND ?', 'S.IdEmpresa=%s'+cond)
    sql = sql[:sql.rindex('ORDER BY cod_empresa')]
    # Agrega eventos da mesma pessoa/pedido/dia. A primeira conferência será escolhida
    # dentro do período solicitado, inclusive quando um pedido possui várias alocações.
    marker = "SELECT 'separacao' atividade"
    sql = sql.replace(marker, ", Fatos AS (\n"+marker,1)
    sql = sql.replace('A.unidades, NULL unidades_brutas_pedido','A.unidades AS unidades, CAST(NULL AS numeric(28,8)) unidades_brutas_pedido',1)
    sql += """) SELECT documento,atividade,CONVERT(char(10),data_atividade,23),cod_usuario,cod_colaborador,nome_responsavel,
        SUM(CASE WHEN atividade='conferencia_status' THEN 0 ELSE unidades END),
        MAX(unidades_brutas_pedido),MIN(data_execucao),
        MIN(evento_id) FROM Fatos WHERE atividade<>'conferencia_status'
        GROUP BY documento,atividade,data_atividade,cod_usuario,cod_colaborador,nome_responsavel
        UNION ALL SELECT documento,atividade,CONVERT(char(10),data_atividade,23),cod_usuario,cod_colaborador,
        nome_responsavel,0,unidades_brutas_pedido,data_execucao,evento_id FROM Fatos WHERE atividade='conferencia_status'
        OPTION(MAXDOP 1);"""
    # Evita executar a parte cara da CTE duas vezes para conferir o mesmo evento.
    part=sql.index(') SELECT documento,atividade,CONVERT')
    sql=sql[:part]+') SELECT * INTO #fatos_pd FROM Fatos; '+sql[part+2:].replace('FROM Fatos','FROM #fatos_pd')
    c.execute(sql.replace('%s','?').replace('%','%%').replace('?','%s'),(filial,))
    while c.description is None and c.nextset():
        pass
    return c


def preparar_elos(c):
    # O SQL Server 2012 só permite criar esses índices fora da transação SNAPSHOT.
    c.execute("""CREATE TABLE #elos(doc int NOT NULL,ps int NOT NULL,s int NOT NULL,filial int NOT NULL);
        CREATE INDEX IX_elo_doc ON #elos(doc); CREATE INDEX IX_elo_ps ON #elos(ps);
        CREATE INDEX IX_elo_s ON #elos(s)""")


def gravar_elos(c, db, filial, parcial):
    cond = ' AND EXISTS (SELECT 1 FROM #afetados a WHERE a.id=p.IdPedidoCliente)' if parcial else ''
    c.execute("""INSERT INTO #elos SELECT p.IdPedidoCliente,p.IdPedidoSeparacao,p.IdSeparacao,p.IdEmpresaCliente
        FROM AppLogistica.PedidoSeparacao p WHERE p.IdEmpresaCliente=%s"""+cond,(filial,))
    fontes = (
        ('AppLogistica.PedidoSeparacao', 'ps,doc FROM #elos'),
        ('AppLogistica.Separacao', 's,doc FROM #elos'),
        ('AppLogistica.PedidoSeparacaoItem', 'i.IdPedidoSeparacaoItem,p.doc FROM #elos p JOIN AppLogistica.PedidoSeparacaoItem i ON i.IdPedidoSeparacao=p.ps'),
        ('AppLogistica.Produtivo', 'v.IdProdutivo,p.doc FROM #elos p JOIN AppLogistica.Produtivo v ON v.IdSeparacao=p.s'),
        ('dbo.MovEstoque', 'm.NumLancamento,p.doc FROM #elos p JOIN dbo.MovEstoque m ON m.Empresa=p.filial AND m.CodPedido=p.doc'),
        ('dbo.ConferenciaLog', 'l.NumSequencia,p.doc FROM #elos p JOIN dbo.ConferenciaLog l ON l.Empresa=p.filial AND l.CodPedido=p.doc'),
        ('dbo.Produtos', 'i.IdProduto,p.doc FROM #elos p JOIN AppLogistica.PedidoSeparacaoItem i ON i.IdPedidoSeparacao=p.ps WHERE i.IdProduto IS NOT NULL'),
        ('dbo.Produtos', 'm.CodProduto,p.doc FROM #elos p JOIN dbo.MovEstoque m ON m.Empresa=p.filial AND m.CodPedido=p.doc WHERE m.CodProduto IS NOT NULL'),
    )
    if parcial:
        consultas = [f"SELECT '{nome}', "+sql for nome,sql in fontes]
        c.execute(' UNION ALL '.join(consultas)+' OPTION(MAXDOP 1)')
        while lote := c.fetchmany(2048):
            db.executemany('INSERT OR IGNORE INTO elo VALUES(?,?,?)',lote)
        return
    for nome, sql in fontes:
        c.execute('SELECT '+sql+' OPTION(MAXDOP 1)')
        while lote := c.fetchmany(2048):
            db.executemany('INSERT OR IGNORE INTO elo VALUES(?,?,?)',((nome,chave,doc) for chave,doc in lote))
