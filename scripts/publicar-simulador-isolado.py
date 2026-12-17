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
    assets[shell] = portal_link(assets[shell])
    assets[shell] = re.sub(r'(Versão |children:")3\.0\.58', r'\g<1>' + version, assets[shell])

    affected = {shell}
    while True:
        upstream = {name for name, content in assets.items() if affected.intersection(ASSET.findall(content))}
        if upstream <= affected:
            break
        affected.update(upstream)
    names = {name: name[:-3] + '-simulador-' + version.replace('.', '-') + '.js' for name in affected}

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
    (output / 'index.html').unlink()
    (output / 'index.html').write_text(rewrite(index))
    (output / 'simulador-receita.html').write_text((build / 'index.html').read_text())
    (output / 'app-version.json').unlink()
    (output / 'app-version.json').write_text(json.dumps(marker, ensure_ascii=False) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('live', 'build', 'output'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    stage(args.live, args.build, args.output)
