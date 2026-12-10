set -euo pipefail
umask 077
commit=$1
pacote=$2
[[ "$commit" =~ ^[a-f0-9]{40}$ && -d "$pacote" ]]
version=3.0.49
root=/docker/pelegrini-web-vps
base="$root/releases/variacao-fornecedores-3.0.48-8501283/web-dist"
stage="$root/releases/detalhes-cotacoes-$version-${commit:0:7}/.deploy"
service=pelegrini-cotacoes.service
current=/opt/pelegrini-cotacoes/perdas-preparadas
backend="/opt/pelegrini-cotacoes/detalhes-$version-${commit:0:7}"
dropin=/etc/systemd/system/pelegrini-cotacoes.service.d/99-z-detalhes-cotacoes.conf
probe="pelegrini-cotacoes-previa-${commit:0:7}"
token=relatorios-token:/etc/credstore.encrypted/pelegrini/relatorios-homologacao.cred
sql=sql.json:/etc/credstore.encrypted/pelegrini/sql.cred
history=/var/lib/pelegrini-cotacoes
losses=/var/lib/pelegrini-vendas-perdidas-preparadas
changed=0
testing=0

exec 7>/var/lock/pelegrini-cotacoes-release.lock
flock -x -w 20 7
test ! -e "$dropin"
test "$(systemctl show "$service" -p WorkingDirectory --value)" = "$current"
test "$(sha256sum "$current/cotacoes_abertas.py" | cut -d' ' -f1)" = 5194ec0700bd1163c04bad8aa6ae7100a8eeabf70ca516d80a0a7c35217dd8d9
test "$(sha256sum "$current/cotacoes_abertas.sql" | cut -d' ' -f1)" = 646cf0f1caf9170a801ba09515819a9e1ec36af2a6691352f13624b6fd08589d

finish() {
    status=$?
    trap - EXIT
    set +e
    if (( testing )); then systemctl stop "$probe" >/dev/null 2>&1; fi
    if (( status && changed )); then
        if rm -f -- "$dropin" && systemctl daemon-reload && systemctl restart "$service"; then
            echo 'Serviço anterior de cotações restaurado.' >&2
        else
            echo 'A reversão do serviço de cotações precisa ser verificada.' >&2
        fi
    fi
    exit "$status"
}
trap finish EXIT

mkdir "$backend"
for file in cotacoes_abertas.sql cotacoes_historico.py cotacoes_totalizadores.py vendas_perdidas_historico.py carregar_vendas_perdidas.py sincronizar_vendas_perdidas.py; do
    install -m 0600 "$current/$file" "$backend/$file"
done
install -m 0600 "$pacote/cotacoes_abertas.py" "$backend/cotacoes_abertas.py"
mkdir -p "$stage"
node "$pacote/prepararDetalhesCotacoes3048.mjs" "$base" "$stage/delta" "$pacote/itens-compilados.js" "$commit"

pythonpath='/opt/pelegrini-estoque/worker-historico-filial/services/relatorios:/opt/pelegrini-relatorios-homologacao/lib'
(cd "$backend" && PYTHONPATH="$pythonpath" /usr/bin/python3 -B -c 'import cotacoes_historico, vendas_perdidas_historico')
testing=1
systemd-run --quiet --collect --unit="$probe" --property="WorkingDirectory=$backend" \
    --property=ProtectSystem=strict --property=ProtectHome=yes --property=NoNewPrivileges=yes \
    --property='RestrictAddressFamilies=AF_INET AF_UNIX' \
    --property="LoadCredentialEncrypted=$token" --property="LoadCredentialEncrypted=$sql" \
    --setenv="PYTHONPATH=$pythonpath" --setenv=PYTHONDONTWRITEBYTECODE=1 \
    --expand-environment=no /usr/bin/python3 cotacoes_abertas.py --porta 18336 --tunel 15007 \
    --token-file "/run/credentials/$probe.service/relatorios-token" \
    --sql "/run/credentials/$probe.service/sql.json" --historico "$history" --vendas-perdidas "$losses"

conferir() {
    python3 - "$1" "$2" "$stage/status-perdas.json" <<'PY'
from contextlib import closing
from datetime import date
from http.client import HTTPConnection
from pathlib import Path
import json, sqlite3, sys, time

port, credential, caminho_perdas = sys.argv[1:]
arquivo_token = Path('/run/credentials') / credential / 'relatorios-token'
for _ in range(50):
    try:
        token = arquivo_token.read_text().strip()
        with closing(HTTPConnection('127.0.0.1', port, timeout=5)) as conn:
            conn.connect()
        break
    except OSError:
        time.sleep(0.2)
else:
    raise SystemExit('Serviço de cotações não iniciou')

def get(path, company, query, authorized=True):
    headers = {'Authorization': 'Bearer ' + token} if authorized else {}
    with closing(HTTPConnection('127.0.0.1', port, timeout=6)) as conn:
        conn.request('GET', f'/interno/relatorios/{path}?cod_empresa_bi={company}&{query}', headers=headers)
        response = conn.getresponse()
        return response.status, json.loads(response.read())

hoje = date.today()
periodo = f'data_ini={hoje.replace(day=1)}&data_fim={hoje}'
arquivo_perdas = Path(caminho_perdas)
if port == '18336':
    resposta_base = {}
    for company in ('1004', '10041'):
        with closing(HTTPConnection('127.0.0.1', 8336, timeout=6)) as conn:
            conn.request('GET', f'/interno/relatorios/vendas-perdidas?cod_empresa_bi={company}&{periodo}',
                         headers={'Authorization': 'Bearer ' + token})
            response = conn.getresponse()
            resposta_base[company] = response.status
    arquivo_perdas.write_text(json.dumps(resposta_base))
else:
    resposta_base = json.loads(arquivo_perdas.read_text())

def conferir_lista(company, params):
    limite = time.monotonic() + 70
    while True:
        status, _ = get('cotacoes-abertas', company, params)
        if status != 503 or time.monotonic() >= limite:
            assert status == 200, (company, params, status)
            return
        time.sleep(2)

for company in ('1004', '10041'):
    with closing(sqlite3.connect(f'file:/var/lib/pelegrini-cotacoes/cotacoes-{company}.sqlite?mode=ro', uri=True)) as db:
        sample = db.execute('SELECT pedido,valor FROM cotacoes ORDER BY data DESC,pedido DESC LIMIT 8').fetchall()
    for number, value in sample:
        status, detail = get('cotacoes-abertas', company, f'cotacao={number}')
        if status in (404, 503):
            if status == 503:
                time.sleep(1)
            continue
        assert status == 200, (company, status)
        if detail['itens'] and detail['valor_total'] == value:
            break
    else:
        raise RuntimeError(f'Sem amostra de cotação com itens e total conciliado para {company}')
    assert get('cotacoes-abertas', company, f'cotacao={number}', False)[0] == 401
    conferir_lista(company, 'historico=1&offset=0')
    conferir_lista(company, periodo)
    perdas = get('vendas-perdidas', company, periodo)[0]
    assert perdas in (200, resposta_base[company]), (company, 'vendas-perdidas', perdas)
    print(f'{company}: cotação {number}, {len(detail["itens"])} itens, R$ {value}; lista e histórico conferidos')
PY
}

conferir 18336 "$probe.service"
systemctl stop "$probe"
testing=0

cat > "$stage/cotacoes.conf" <<EOF
[Service]
WorkingDirectory=$backend
Environment=PYTHONDONTWRITEBYTECODE=1
LoadCredentialEncrypted=$sql
ExecStart=
ExecStart=/usr/bin/python3 cotacoes_abertas.py --porta 8336 --tunel 15007 --token-file %d/relatorios-token --sql %d/sql.json --historico $history --vendas-perdidas $losses
EOF
changed=1
install -m 0600 "$stage/cotacoes.conf" "$dropin"
systemctl daemon-reload
systemctl restart "$service"
conferir 8336 "$service"

bash "$pacote/publicarIndicadores301.sh" "$commit" ativar detalhes-cotacoes
changed=0
