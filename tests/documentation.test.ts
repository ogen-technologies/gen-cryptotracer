import assert from 'node:assert/strict';
import { glob, readFile, stat } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';

const repo = 'https://github.com/ogen-technologies/gen-cryptotracer';
const archive = repo + '/archive/refs/heads/main.zip';
const documents = new Map<string, string>();
for await (const path of glob(['*.md', 'docs/**/*.md', '.github/**/*.md', 'START.html'])) {
  documents.set(normalize(path), await readFile(path, 'utf8'));
}

test('Both languages and package metadata point to the public repository', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal(pkg.homepage, repo);
  assert.equal(pkg.bugs, repo + '/issues');
  assert.equal(pkg.repository.url, 'git+' + repo + '.git');
  for (const [file, text] of documents) {
    for (const [url] of text.matchAll(/https?:\/\/github\.com\/[^/\s]+\/gen-cryptotracer\b/g))
      assert.equal(url, repo, file);
  }
  for (const file of ['README.md', 'README.fr.md']) {
    const text = documents.get(file)!;
    assert.ok(text.includes('](' + archive + ')'), file);
    assert.ok(text.includes('START.html') && text.includes('npm run build:reader'), file);
  }
});

// Match the Markdown headings used in this repository. GitHub preserves accents
// in section IDs and numbers duplicate headings starting at -1.
function anchors(text: string) {
  const ids = new Set(Array.from(text.matchAll(/\bid="([^"]+)"/g), match => match[1]));
  for (const [, heading] of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = heading.trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-');
    let id = base;
    for (let i = 1; ids.has(id); i++) id = base + '-' + i;
    ids.add(id);
  }
  return ids;
}

test('Documentation links, images and section anchors resolve in a source ZIP', async t => {
  const sections = new Map(Array.from(documents, ([file, text]) => [file, anchors(text)]));
  let checked = 0;
  for (const [file, text] of documents) {
    for (const [, md, html] of text.matchAll(/\]\(([^)\s]+)\)|\b(?:src|href)="([^"]+)"/g)) {
      const link = md ?? html;
      const label = file + ' → ' + link;
      let target = link;
      // Release notes also appear outside the source tree on GitHub.
      if (link.startsWith(repo + '/blob/main/')) target = link.slice((repo + '/blob/main/').length);
      else if (link.startsWith(repo + '#')) target = 'README.md' + link.slice(repo.length);
      else if (/^https?:/.test(link)) {
        const { hostname } = new URL(link);
        if (['localhost', '127.0.0.1'].includes(hostname))
          assert.equal(file, 'START.html', label);
        continue;
      } else if (!link.startsWith('#')) target = join(dirname(file), link);
      const [path, fragment] = target.split('#');
      const dest = path ? normalize(decodeURIComponent(path)) : file;
      const entry = await stat(dest).catch(() => undefined);
      assert.ok(entry?.isDirectory() || (entry?.isFile() && entry.size > 0), label);
      if (fragment) assert.ok(sections.get(dest)?.has(decodeURIComponent(fragment)), label);
      checked++;
    }
  }
  t.diagnostic(checked + ' references across ' + documents.size + ' documents');
});
