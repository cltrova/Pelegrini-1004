import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const hash = (content) => createHash('sha256').update(content).digest('hex');

export async function lerScripts(base, html) {
  if (html !== undefined) {
    const path = join(base, 'assets');
    const available = new Set(await readdir(path));
    const scripts = new Map();
    const pending = html.match(/[\w.-]+\.js\b/g) ?? [];
    for (const name of pending) {
      if (scripts.has(name) || !available.has(name)) continue;
      const source = await readFile(join(path, name), 'utf8');
      scripts.set(name, source);
      pending.push(...(source.match(/[\w.-]+\.js\b/g) ?? []));
    }
    return scripts;
  }
  const scripts = new Map();
  for (const name of await readdir(join(base, 'assets'))) {
    if (name.endsWith('.js')) scripts.set(name, await readFile(join(base, 'assets', name), 'utf8'));
  }
  return scripts;
}

export function aplicarVersaoDoPortal(source, baseVersion, newVersion) {
  const marker = '"aria-label":"Versão ' + baseVersion + '","data-testid":"sidebar-version"';
  const start = source.indexOf(marker);
  const end = source.indexOf('}', start);
  assert(start >= 0 && end > start && end - start < 300, 'Indicador de versão divergente.');
  const label = source.slice(start, end);
  assert(label.includes('children:"' + baseVersion + '"'), 'Versão visível divergente.');
  return source.slice(0, start) + label.replaceAll(baseVersion, newVersion) + source.slice(end);
}

export async function gravarDelta({ target, sources, changed, assets, cssNames = new Map(), html, alterarHtml, baseCommit, commit, version }) {
  const regex = /[\w.-]+\.(?:js|css)\b/g;
  const references = new Map([...sources].map(([name, content]) => [name, content.match(regex) ?? []]));
  const affected = new Set([...changed.keys(), ...cssNames.keys()]);
  let size;
  do {
    size = affected.size;
    for (const [name, dependencies] of references) {
      if (dependencies.some((dependency) => affected.has(dependency))) affected.add(name);
    }
  } while (affected.size > size);

  const names = new Map(cssNames);
  for (const name of affected) {
    if (sources.has(name)) names.set(name, name.slice(0, -3) + '-' + commit.slice(0, 7) + '.js');
  }
  const originals = new Map([...names].map(([oldName, newName]) => [newName, oldName]));
  const rewrite = (content, map) => content.replace(regex, (name) => map.get(name) ?? name);
  const report = { base: baseCommit, commit, version, files: {}, changed: [...changed.keys()] };
  async function save(file, content, metadata = {}) {
    await writeFile(join(target, file), content, { flag: 'wx' });
    report.files[file] = { ...metadata, after: hash(content) };
  }
  for (const [oldName, newName] of names) {
    if (!sources.has(oldName)) continue;
    assert(!sources.has(newName), 'Nome de arquivo já existe: ' + newName);
    const content = changed.get(oldName) ?? sources.get(oldName);
    const next = rewrite(content, names);
    assert.equal(rewrite(next, originals), content, 'A alteração das referências precisa ser reversível.');
    await save('assets/' + newName, next, { original: oldName, before: hash(sources.get(oldName)) });
  }

  for (const [name, content] of assets) await save('assets/' + name, content);

  const nextHtml = rewrite(html, names);
  assert.notEqual(nextHtml, html, 'O HTML não aponta para o pacote correto.');
  assert.equal(rewrite(nextHtml, originals), html);
  await save('index.html', alterarHtml ? alterarHtml(nextHtml) : nextHtml, { before: hash(html) });
  await save('app-version.json', JSON.stringify({
    version, commit, baseCommit, builtAt: new Date().toISOString(),
  }, null, 2) + '\n');
  await writeFile(join(target, 'verificacao.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}
