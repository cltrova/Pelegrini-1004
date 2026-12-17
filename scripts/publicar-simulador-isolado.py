"""Stage the simulator on top of the live portal without replacing its other pages."""
import argparse
from collections import deque
from hashlib import sha256
import json
from os import link
from pathlib import Path
import re
from shutil import copytree

ASSET = re.compile(r'(?<![\w.-])[\w.-]+\.m?js(?![\w.-])')
PATH = '/financeiro/simulador-receita'


def replace_once(source, before, after):
    if source.count(before) != 1:
        raise ValueError(f'O portal publicado mudou no ponto de integração: {before}')
    return source.replace(before, after, 1)


def portal_link(source):
    menu = 'function xC(){const{filialAtiva:t}=at(),e=Ss(t),[s,r]=g.useState(!1);return d.jsx(Nn,{theme:e,items:_C,'
    simulator = '{label:"Simulador de Receita",path:' + json.dumps(PATH) + ',icon:Cy}'
    allowed = '(t==="transmissao"||t==="chevrolet")&&a&&u?.email?.trim().toLowerCase()==="ctrova@cyft.com.br"'
    source = replace_once(source, menu, menu.replace('const{filialAtiva:t}',
        'const{isMaster:a,user:u}=$e(),{filialAtiva:t}').replace('items:_C,',
        f'items:{allowed}?[..._C,{simulator}]:_C,'))
    return replace_once(source, 'd.jsxs(hr,{to:t.path,"aria-label":t.label,',
        'd.jsxs(hr,{to:t.path,reloadDocument:t.path===' + json.dumps(PATH) + ',"aria-label":t.label,')


def assets_from(entry, assets):
    found = {}
    pending = deque(ASSET.findall(entry))
    while pending:
        name = pending.popleft()
        path = assets / name
        if name not in found and path.is_file():
            source = path.read_text()
            found[name] = source
            pending.extend(ASSET.findall(source))
    return found


def update_live_views(assets):
    # Match the running release explicitly so a later layout cannot be patched by accident.
    edits = [
        ('produtos-', 'const v=await Rn(M,[]);return(Array.isArray(v)?v:(v==null?void 0:v.dados)||(v==null?void 0:v.data)||(v==null?void 0:v.comissoes)||(v==null?void 0:v.registros)||[]).map(rf)',
         'const v=await Rn(M,null),rows=Array.isArray(v)?v:[v?.dados,v?.data,v?.comissoes,v?.registros].find(Array.isArray);'
         'if(!rows||!rows.every(row=>row!==null&&typeof row==="object"&&!Array.isArray(row)))'
         'throw new Error("O RSYS devolveu um formato inválido para as comissões.");return rows.map(rf)'),
        ('MetasVendedoresPage-', 'const q=String(S.cliente_codigo),F=S.cliente_fantasia',
         'const q=String(S.cliente_codigo??"").trim();if(!q)continue;const F=S.cliente_fantasia'),
        ('ChatPage-', '({content:i,from_me:d,message_type:g}));return(await re("smart-replies"',
         '({content:i??null,from_me:d,message_type:g}));return(await re("smart-replies"'),
    ]
    changed = set()
    for prefix, old, new in edits:
        names = [name for name, source in assets.items() if name.startswith(prefix) and old in source]
        if len(names) != 1:
            raise ValueError(f'Não foi possível identificar o arquivo ativo da tela {prefix}')
        name = names[0]
        assets[name] = replace_once(assets[name], old, new)
        changed.add(name)
    return changed


def stage(live, build, output):
    marker = json.loads((build / 'app-version.json').read_text())
    version = marker['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('Versão inválida.')
    index = (live / 'index.html').read_text()
    assets = assets_from(index, live / 'assets')
    shells = [name for name in assets if name.startswith('portal-') and 'function xC(){' in assets[name]]
    if len(shells) != 1:
        raise ValueError('Não foi possível identificar a navegação ativa do Financeiro.')
    shell = shells[0]
    affected = {shell}
    updating = 'reloadDocument:t.path===' + json.dumps(PATH) in assets[shell]
    if updating:
        live_version = json.loads((live / 'app-version.json').read_text())['version']
        if live_version == '3.0.61':
            affected |= update_live_views(assets)
        elif live_version == '3.0.62':
            timeout = r'/api/operacional/preparado/expedicao\?[^`]+`,\{signal:AbortSignal\.any\(\[\w+,AbortSignal\.timeout\(2e4\)'
            corrected = {name.split('-', 1)[0] for name, source in assets.items() if re.search(timeout, source)}
            if corrected != {'ExpedicaoPage', 'TvDisplayPage'}:
                raise ValueError('O portal ativo precisa ter o prazo corrigido na Expedição e na TV.')
        else:
            raise ValueError('Versão do portal fora da sequência de publicação preparada.')
        version_label = live_version
    else:
        assets[shell] = portal_link(assets[shell])
        version_label = '3.0.58'
    for label in (f'Versão {version_label}', f'children:"{version_label}"'):
        assets[shell] = replace_once(assets[shell], label, label.replace(version_label, version))

    while True:
        upstream = {name for name, content in assets.items() if affected.intersection(ASSET.findall(content))}
        if upstream <= affected:
            break
        affected.update(upstream)
    names = {
        name: f"{name.split('-', 1)[0]}-simulador-{version.replace('.', '-')}-{sha256(name.encode()).hexdigest()[:12]}.js"
        for name in affected
    }

    def rewrite(source):
        return ASSET.sub(lambda match: names.get(match[0], match[0]), source)

    copytree(live, output, copy_function=link)
    for name in affected:
        (output / 'assets' / names[name]).write_text(rewrite(assets[name]))
    for asset in (build / 'assets').rglob('*'):
        if not asset.is_file():
            continue
        target = output / 'assets' / asset.relative_to(build / 'assets')
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            link(asset, target)
        elif sha256(target.read_bytes()).digest() != sha256(asset.read_bytes()).digest():
            raise ValueError(f'Conflito com asset em produção: {asset.name}')
    if updating and live_version == '3.0.61':
        style = 'operacional-menu-' + version.replace('.', '-') + '.css'
        (output / 'assets' / style).write_text(
            "[data-module-shell='operacional'] .sidebar-item-active{box-shadow:none}\n")
        index = replace_once(index, '</head>', f'<link rel="stylesheet" href="/assets/{style}">\n</head>')
    (output / 'index.html').unlink()
    (output / 'index.html').write_text(rewrite(index))
    (output / 'simulador-receita.html').unlink(missing_ok=True)
    (output / 'simulador-receita.html').write_text((build / 'index.html').read_text())
    (output / 'app-version.json').unlink()
    (output / 'app-version.json').write_text(json.dumps(marker, ensure_ascii=False) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('live', 'build', 'output'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    stage(args.live, args.build, args.output)
