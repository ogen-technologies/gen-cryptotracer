import { fork, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';

const mode = process.argv[2];
if (mode && mode !== 'dev' && mode !== 'local') throw Error('Mode de démarrage inconnu.');

// Keep the default library independent of Docker availability. A stopped
// installation must never turn into a fresh SQLite database on the next start.
if (!mode && !process.env.DATABASE_URL && !process.env.TRACER_SQLITE) {
  if (existsSync('.data/projects.sqlite'))
    console.warn('npm start ouvre PostgreSQL via Docker. Pour retrouver les projets SQLite locaux, utilisez npm run start:local.');
  const result = spawnSync('sh', ['./cryptotracer.sh', 'start'], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
  if (process.exitCode) {
    console.error('Démarrage Docker impossible. Vérifiez Docker Compose et ./cryptotracer.sh status.');
    console.error('Hors Docker, npm run start:local utilise par défaut une bibliothèque SQLite distincte.');
  }
} else {
  startServices(mode === 'dev');
}

function startServices(dev: boolean) {
  if (!process.env.DATABASE_URL && process.env.TRACER_SQLITE === ':memory:')
    throw Error('La console et le collecteur doivent partager un fichier SQLite.');
  const children = new Set<ChildProcess>();
  let stopping = false;
  function stop(code: number) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) child.kill('SIGTERM');
  }
  function supervise(child: ChildProcess) {
    children.add(child);
    child.once('error', (error) => {
      console.error(error.message);
      stop(1);
    });
    child.once('exit', (code) => {
      children.delete(child);
      stop(code || 1);
    });
  }
  process.once('SIGINT', () => stop(0));
  process.once('SIGTERM', () => stop(0));

  // Only start readers after database setup and a successful bind. In
  // particular, a second launch on a busy port must not claim any jobs.
  const api = fork('apps/server/main.ts', [], { execArgv: [] });
  supervise(api);
  api.once('message', (message) => {
    if (message !== 'listening' || stopping) return;
    for (const script of ['apps/server/worker.ts', 'apps/server/simulation-worker.ts'])
      supervise(spawn(process.execPath, [script], { stdio: 'inherit' }));
    if (dev) {
      const vite = ['node_modules/vite/bin/vite.js', '--config', 'apps/web/vite.config.ts'];
      supervise(spawn(process.execPath, vite, { stdio: 'inherit' }));
    }
  });
}
