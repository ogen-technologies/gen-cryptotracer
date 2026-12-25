import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
const { name, version } = JSON.parse(await readFile('package.json', 'utf8'));
const tag = 'v' + version;
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== tag)
  throw Error('The Git tag must match the package version ' + tag);
if (git('status', '--porcelain', '--untracked-files=normal').trim())
  throw Error('Use a clean checkout to package the committed source and its matching demo.');

// Archive only committed paths. Reject accidentally tracked local data, including
// files added with git add --force. The two environment templates are public.
const commit = git('rev-parse', 'HEAD').trim();
const tracked = git('ls-tree', '-r', '-z', '--name-only', commit).split('\0');
const privatePath = /(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.aws|\.data|\.agents|\.codex|node_modules|exports|dist|id_rsa|id_ed25519)(?:\/|$)|\.(?:ctbackup|sqlite|db|env|pem|pfx|p12|key|dump|sql|log|bundle|zip)(?:$|[-.])/i;
for (const file of tracked) {
  if (file !== '.env.example' && file !== 'tests/storage.env' && privatePath.test(file))
    throw Error('Review this file before packaging: ' + file);
}

const out = 'dist/release';
const base = name + '-' + tag;
const zip = base + '.zip';
const demo = 'demo.html';
await mkdir(out, { recursive: true });
await copyFile('dist/web/demo.html', join(out, demo));
git('archive', '--format=zip', '--prefix=' + base + '/', '--add-file=' + join(out, demo),
  '--output=' + join(out, zip), commit);
const sums = await Promise.all([zip, demo].map(async file => {
  const sha256 = createHash('sha256').update(await readFile(join(out, file))).digest('hex');
  return sha256 + '  ' + file + '\n';
}));
await writeFile(join(out, 'SHA256SUMS'), sums.join(''));
console.log('Packaged ' + commit + ' in ' + out + '/' + zip);
