set -euo pipefail
umask 077
commit=$1
mode=${2:-verificar}
profile=${3:-indicadores}
[[ "$commit" =~ ^[a-f0-9]{40}$ ]]
[[ "$mode" == ativar || "$mode" == verificar ]]
root=/docker/pelegrini-web-vps
case "$profile" in
    indicadores)
        base_commit=b478952269509ce9990e24174b874a183c540aec
        base_version=3.0.1
        version=3.0.2
        current="$root/releases/variacao-caixa-3.0.1.L9biIl/web-dist"
        work="$root/releases/indicadores-vendedor-$version-${commit:0:7}"
        ;;
    visao-geral)
        base_commit=df5b212cfaedc8767ad13e3241827d4ca493db42
        base_version=3.0.2
        version=3.0.3
        current="$root/releases/indicadores-vendedor-3.0.2-df5b212/web-dist"
        work="$root/releases/visao-geral-$version-${commit:0:7}"
        ;;
    interface)
        base_commit=1d838caba30b84ada3da09815c743d523c7aa88e
        base_version=3.0.3
        version=3.0.4
        current="$root/releases/visao-geral-3.0.3-1d838ca/web-dist"
        work="$root/releases/interface-$version-${commit:0:7}"
        ;;
    card-vendedor)
        base_commit=572bce8dcd0ae1aad0df37cbe05cfd50375f90a9
        base_version=3.0.4
        version=3.0.5
        current="$root/releases/interface-3.0.4-572bce8/web-dist"
        work="$root/releases/card-vendedor-$version-${commit:0:7}"
        ;;
    periodo-mensal)
        base_commit=e34392b1dc778a0cb2f36855874594b5ed315135
        base_version=3.0.44
        version=3.0.45
        current="$root/releases/tv-display-3.0.44/web-dist"
        work="$root/releases/periodo-mensal-$version-${commit:0:7}"
        config="$root/releases/expedicao-3.0.23/site.conf"
        ;;
    filtro-periodo)
        base_commit=ca6b13f2441b686bfd60cd1425f018de08ae7783
        base_version=3.0.45
        version=3.0.46
        current="$root/releases/periodo-mensal-3.0.45-ca6b13f/web-dist"
        work="$root/releases/filtro-periodo-$version-${commit:0:7}"
        config="$root/releases/expedicao-3.0.23/site.conf"
        ;;
    filtro-cotacoes)
        base_commit=7fa5176c3e377ea81edf9402165a98e5513710fc
        base_version=3.0.46
        version=3.0.47
        current="$root/releases/filtro-periodo-3.0.46-7fa5176/web-dist"
        work="$root/releases/filtro-cotacoes-$version-${commit:0:7}"
        config="$root/releases/expedicao-3.0.23/site.conf"
        ;;
    variacao-fornecedores)
        base_commit=c06b2111d0e95e7f9ffcee035302942e242c5a0d
        base_version=3.0.47
        version=3.0.48
        current="$root/releases/filtro-cotacoes-3.0.47-c06b211/web-dist"
        work="$root/releases/variacao-fornecedores-$version-${commit:0:7}"
        config="$root/releases/expedicao-3.0.23/site.conf"
        ;;
    detalhes-cotacoes)
        base_commit=8501283d1e2536db4851ca175c5a1646a52db960
        base_version=3.0.48
        version=3.0.49
        current="$root/releases/variacao-fornecedores-3.0.48-8501283/web-dist"
        work="$root/releases/detalhes-cotacoes-$version-${commit:0:7}"
        config="$root/releases/expedicao-3.0.23/site.conf"
        ;;
    vendedor-cotacao)
        base_commit=b40c54e7a7b5defa25bb30f7c09a2adf40b6ff9a
        base_version=3.0.49
        version=3.0.50
        current="$root/releases/detalhes-cotacoes-3.0.49-b40c54e/web-dist"
        work="$root/releases/vendedor-cotacao-$version-${commit:0:7}"
        config="$root/releases/expedicao-3.0.23/site.conf"
        ;;
    *) exit 2 ;;
esac
config="${config:-$root/releases/financeiro-r19-2.15.12.QpzzyL/site.conf}"
compose="$root/docker-compose.yml"
web=pelegrini-web-vps-web-1
next="$work/web-dist"
delta="$work/.deploy/delta"
previous="$work/.deploy/compose.previous.yml"
staged="$work/.deploy/compose.next.yml"
cd "$root"
exec 8>.web-release.lock
flock -x -w 20 8
exec 9>/var/lock/pelegrini-web-deploy.lock
flock -x -w 20 9
dc() { docker compose --project-name pelegrini-web-vps --project-directory "$root" -f "$1" "${@:2}"; }
mounted=$(docker inspect --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}' "$web")
grep -Fx "$current /usr/share/nginx/html" <<< "$mounted" >/dev/null
grep -Fx "$config /etc/nginx/conf.d/default.conf" <<< "$mounted" >/dev/null
test ! -e "$previous"
test ! -e "$staged"
test ! -e "$next"
test -s "$delta/verificacao.json"
for script in "$delta"/assets/*.js; do node --input-type=module --check < "$script"; done
cp -al "$current" "$next"
python3 - "$commit" "$base_commit" "$base_version" "$version" "$profile" "$compose" "$staged" "$current" "$next" "$delta" <<'PY'
from hashlib import sha256
from pathlib import Path
import json
import os
import sys

commit, base_commit, base_version, version, profile = sys.argv[1:6]
compose, staged, current, target, delta = map(Path, sys.argv[6:])
reports = json.loads((delta / 'verificacao.json').read_bytes())
base = json.loads((current / 'app-version.json').read_bytes())
assert (base['version'], base['commit']) == (base_version, base_commit)
assert (reports['version'], reports['commit'], reports['base']) == (version, commit, base_commit)
files = set(reports['files'])
assert files == {file.relative_to(delta).as_posix() for file in delta.rglob('*') if file.is_file()
                 and file != delta / 'verificacao.json'}
expected = {
    'indicadores': {'MetasVendedoresPage-Cy3fRN5-.js', 'portal-CX-6ZvSu.js'},
    'visao-geral': {'portal-CX-6ZvSu-df5b212.js'},
    'interface': {
        'portal-CX-6ZvSu-df5b212-1d838ca.js',
        'entrada-comum-B0fL7DoJ.js',
        'textarea-BJzvNOZ0.js',
        'ConfiguracoesPage-BruZ4LLT-df5b212-1d838ca.js',
        'MetasVendedoresPage-Cy3fRN5--df5b212-1d838ca.js',
    },
    'card-vendedor': {
        'MetasVendedoresPage-Cy3fRN5--df5b212-1d838ca-572bce8.js',
        'entrada-comum-B0fL7DoJ-572bce8.js',
        'portal-CX-6ZvSu-df5b212-1d838ca-572bce8.js',
    },
    'periodo-mensal': {
        prefix + '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560'
        '-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7.js'
        for prefix in ('portal-CX-6ZvSu', 'VendasPerdidasPage-lehZ1Exc', 'cotacoesExcel-zjDzw4wJ', 'DistributorEvolutionTab-Dz_pdDcw')
    },
    'filtro-periodo': {
        prefix + '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560'
        '-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f.js'
        for prefix in ('portal-CX-6ZvSu', 'VendasPerdidasPage-lehZ1Exc', 'cotacoesExcel-zjDzw4wJ')
    },
    'filtro-cotacoes': {
        prefix + '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560'
        '-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f-7fa5176.js'
        for prefix in ('portal-CX-6ZvSu', 'CotacoesAbertasPage-CnxDbXFd')
    },
    'variacao-fornecedores': {
        prefix + '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560'
        '-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f-7fa5176-c06b211.js'
        for prefix in ('portal-CX-6ZvSu', 'DistributorEvolutionTab-Dz_pdDcw')
    },
    'detalhes-cotacoes': {
        prefix + '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560'
        '-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f-7fa5176-c06b211-8501283.js'
        for prefix in ('portal-CX-6ZvSu', 'CotacoesAbertasPage-CnxDbXFd', 'cotacoesExcel-zjDzw4wJ')
    },
    'vendedor-cotacao': {
        prefix + '-df5b212-1d838ca-572bce8-9884884-be89656-1bd7cda-f2fb480-45a5560'
        '-78b2603-paginacao-9c5a9c2-a6ad42d-70b0e3c-9b8efc7-ca6b13f-7fa5176-c06b211-8501283-b40c54e.js'
        for prefix in ('portal-CX-6ZvSu', 'cotacoesExcel-zjDzw4wJ')
    },
}[profile]
assert set(reports['changed']) == expected
css_prefixes = {
    'indicadores': (),
    'visao-geral': ('visao-geral-',),
    'interface': ('interface-global-', 'interface-modulos-', 'interface-dashboard-'),
    'card-vendedor': ('card-vendedor-',),
    'periodo-mensal': (),
    'filtro-periodo': (),
    'filtro-cotacoes': (),
    'variacao-fornecedores': (),
    'detalhes-cotacoes': (),
    'vendedor-cotacao': (),
}[profile]
if profile in ('interface', 'card-vendedor'):
    assert len([name for name in files if name.endswith('.css')]) == len(css_prefixes)
    assert all(any(name.startswith('assets/' + prefix) for name in files) for prefix in css_prefixes)
if profile == 'periodo-mensal':
    helpers = [name for name, record in reports['files'].items()
               if name.startswith('assets/periodo-mensal-pelegrini-') and record.get('original') is None]
    assert len(helpers) == 1
if profile == 'variacao-fornecedores':
    helpers = [name for name, record in reports['files'].items()
               if name.startswith('assets/fechamento-estoque-distribuidores-') and record.get('original') is None]
    assert len(helpers) == 1
if profile == 'card-vendedor':
    adapters = [name for name, record in reports['files'].items()
                if name.startswith('assets/indicadoresVendedorRsys-') and record.get('original') is None]
    assert len(adapters) == 1
def digest(data):
    return sha256(data).hexdigest()
for name, info in reports['files'].items():
    relative = Path(name)
    asset = len(relative.parts) == 2 and relative.parts[0] == 'assets' and (
        relative.suffix == '.js'
        or relative.name.startswith(css_prefixes) and relative.suffix == '.css'
    )
    assert asset or name in ('index.html', 'app-version.json')
    assert '..' not in relative.parts
    data = (delta / relative).read_bytes()
    assert digest(data) == info['after'], name
    if info.get('before'):
        origin = current / ('assets/' + info['original'] if 'original' in info else name)
        assert digest(origin.read_bytes()) == info['before'], name
    destination = target / relative
    if name not in ('index.html', 'app-version.json'):
        assert not destination.exists(), name
    temporary = destination.with_name(destination.name + '.next')
    with temporary.open('xb') as stream:
        stream.write(data)
    os.chmod(temporary, 0o644)
    os.replace(temporary, destination)
for path in current.iterdir():
    if path.name in ('index.html', 'app-version.json', 'assets'):
        continue
    new = target / path.name
    assert path.stat().st_ino == new.stat().st_ino or path.is_dir(), path.name
text = compose.read_bytes()
old_mount = f'{current}:/usr/share/nginx/html:ro'.encode()
new_mount = f'{target}:/usr/share/nginx/html:ro'.encode()
assert text.count(old_mount) == 1
with staged.open('xb') as stream:
    stream.write(text.replace(old_mount, new_mount, 1))
print('Arquivos e versão-base conferidos. Configuração alterada somente na pasta estática.')
PY
dc "$compose" config --format json > "$work/.deploy/active.json"
dc "$staged" config --format json > "$work/.deploy/staged.json"
python3 - "$work/.deploy/active.json" "$work/.deploy/staged.json" "$current" "$next" <<'PY'
from pathlib import Path
import json, sys
before, after = (json.loads(Path(path).read_bytes()) for path in sys.argv[1:3])
entries = [v for v in before['services']['web']['volumes'] if v['target'] == '/usr/share/nginx/html']
assert len(entries) == 1 and entries[0]['source'] == sys.argv[3] and entries[0]['read_only']
entries[0]['source'] = sys.argv[4]
assert before == after, 'Mudança fora da interface.'
PY
tunnel=$(dc "$compose" ps -q tunnel)
test -n "$tunnel"
image=$(docker inspect --format '{{.Config.Image}}' "$web")
network=$(docker inspect --format '{{range $name, $net := .NetworkSettings.Networks}}{{$name}}{{end}}' "$web")
ip_of() { docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"; }
wait_health() {
    for attempt in $(seq 1 "$2"); do
        if docker exec "$1" wget -q --spider http://127.0.0.1:8080/healthz 2>/dev/null; then return 0; fi
        sleep 1
    done
    return 1
}
check() {
    python3 - "$(ip_of "$1")" "$delta" "$current" <<'PY'
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen
import json, re, sys

ip, work, current = sys.argv[1:]
work, current = Path(work), Path(current)
def read(path):
    with urlopen(f'http://{ip}:8080/{path.lstrip("/")}', timeout=10) as response:
        assert response.status == 200, path
        return response.read()
reports = json.loads((work / 'verificacao.json').read_bytes())
for path, record in reports['files'].items():
    assert sha256(read(path)).hexdigest() == record['after'], path
html = (work / 'index.html').read_bytes()
for path in ('/', '/login', '/comercial/dashboard', '/comercial/produtos', '/comercial/clientes', '/comercial/visitas',
             '/comercial/cotacoes', '/comercial/perdidas', '/operacional/distribuidores',
             '/financeiro/resumo', '/financeiro/variacao', '/financeiro/dre', '/operacional/estoque', '/configuracoes'):
    assert read(path) == html, path
visitas = current / 'visitas.html'
assert read('/visitas') == (visitas.read_bytes() if visitas.exists() else html)
originais = set()
for asset in re.findall(rb'["\x27](/assets/[^"\x27]+)', html):
    path = asset.decode().lstrip('/')
    if path not in reports['files']:
        assert read(path) == (current / path).read_bytes(), path
        originais.add(path)
assert originais
print(f'Painel, Produtos, Financeiro, Estoque, Configurações, Visitas e {len(reports["files"])} arquivos conferidos.')
PY
}
probe=
changed=0
finish() {
    status=$?
    trap - EXIT
    set +e
    if [ -n "$probe" ]; then docker stop "$probe" >/dev/null 2>&1; fi
    if [ "$status" -ne 0 ] && [ "$changed" -eq 1 ]; then
        back=$(mktemp "$root/.retorno-vendedor.XXXXXX")
        if install -m 0600 "$previous" "$back" && mv -T "$back" "$compose" \
            && dc "$compose" up -d --no-deps --pull never --force-recreate web && wait_health "$web" 30; then
            echo "A $base_version foi restaurada automaticamente." >&2
        else
            echo 'A reversão precisa ser conferida.' >&2
        fi
    fi
    exit "$status"
}
trap finish EXIT
probe=$(docker run -d --rm --network "$network" --read-only --user 101:101 --cap-drop ALL \
  --tmpfs /var/cache/nginx:rw,noexec,nosuid,size=16m,uid=101,gid=101 \
  --tmpfs /var/run:rw,noexec,nosuid,size=1m,uid=101,gid=101 \
  --mount "type=bind,source=$next,target=/usr/share/nginx/html,readonly" \
  --mount "type=bind,source=$config,target=/etc/nginx/conf.d/default.conf,readonly" "$image")
wait_health "$probe" 20
docker exec "$probe" nginx -t
check "$probe"
docker stop "$probe" >/dev/null
probe=
if [ "$mode" == verificar ]; then exit 0; fi
cp --preserve=mode,ownership,timestamps "$compose" "$previous"
pending=$(mktemp "$root/.indicadores-vendedor.XXXXXX")
install -m 0600 "$staged" "$pending"
mv -T "$pending" "$compose"
changed=1
dc "$compose" up -d --no-deps --pull never --force-recreate web
wait_health "$web" 40
check "$web"
test "$(dc "$compose" ps -q tunnel)" = "$tunnel"
changed=0
date -u '+%Y-%m-%dT%H:%M:%SZ' > "$work/.deploy/activated"
echo "$version ativada com o túnel e as rotas existentes."
