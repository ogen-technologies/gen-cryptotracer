# Contributing

For installation help, start with the [quick start](README.md#quick-start) or [guide en français](README.fr.md#démarrage-rapide). Use [GitHub Issues](https://github.com/ogen-technologies/gen-cryptotracer/issues) for bugs and feature requests. Follow the [security policy](SECURITY.md) for private reports.

For a bug report, include steps to reproduce it from an empty project using synthetic data or public identifiers. For a change to blockchain interpretation, identify the network, event type and receipt fields that support the proposed behavior.

The [public address directory](packages/core/labels.ts) pairs an exact address and network with the publisher’s label. To add an explorer tag, include the spelling shown on the address page, its URL and the date of the observation. Exchange disclosures carry their publication date so a historical address can be recognized in an investigation.

## Set up the project

Install Git, Node.js 24.14 or newer and npm. To contribute via a fork, substitute your fork URL in the first command.

```sh
git clone https://github.com/ogen-technologies/gen-cryptotracer.git
cd gen-cryptotracer
npm ci
npm run dev
```

Open the URL Vite prints in the terminal, usually `http://127.0.0.1:5173/`. The default SQLite file is `.data/projects.sqlite`. Use `TRACER_SQLITE` to select a separate scratch database. Press **Ctrl+C** in the terminal to stop all the processes started by the development launcher.

The atlas, API, collector and simulator start together. The lockfile resolves gen-vue from the archive included in `vendor/gen-vue/`. [Architecture and source directories](docs/architecture.md)

## Verify a change

```sh
npm test
```

The pretest step type-checks and builds both the application and the portable reader. The tests exercise public receipt fixtures, queue recovery, SQLite, graph queries, API behavior and archive integrity. To include browser tests, run `npx playwright install --with-deps chromium firefox` on Linux, or `npx playwright install chromium firefox` on other supported systems.

The PostgreSQL integration test starts a temporary server. Set `TEST_PG_BIN` to the directory containing `initdb` and `pg_ctl`, then run the suite as an ordinary user. On installations with PostgreSQL server tools, `pg_config --bindir` usually prints this directory. The test runner lists skipped integrations when executables are missing. CI provisions the browsers and PostgreSQL.

| Optional command | What it measures |
| --- | --- |
| `npm run bench:simulation` | Simulation performance on generated inputs. |
| `npm run bench:atlas` | Atlas indexing and reads for synthetic cases with 100,000 and 1,000,000 relationships. Allow several GiB of temporary space. |
| `npm run bench:zip64` | Large offline archives using a sparse SQLite file over 4 GiB. Requires `unzip`. |

## Submit a pull request

Open a pull request from your topic branch to `main`. Use the template to describe the user-visible change, how you verified it and any affected data formats. For visible changes, before-and-after screenshots from a synthetic project help reviewers. Keep private case exports, investigator annotations and provider credentials out of public attachments.

For interface changes, update the English and French copy together. The original interface messages are French and the English catalogue is in `apps/web/src/locales/en.json`. Translate application labels where they are displayed. Preserve addresses, transaction IDs, provider names, case titles and user notes as recorded.

To update gen-vue, replace its vendored package and license, update the root `file:` dependency and the web workspace version, regenerate `package-lock.json` with `npm install --package-lock-only`, then verify with `npm ci` and `npm test`.

Contributions to project code are made under GPL-3.0-only. [License](LICENSE) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security reports](SECURITY.md)

## Distribution

Open `START.html` from the extracted source tree to check installation instructions. After `npm ci`, use `npm run build:reader` to produce the offline example at `dist/web/demo.html`. Keep the two READMEs and both languages of the HTML guide in sync.

Run `node --test tests/documentation.test.ts` to check repository URLs, local links, headings and images without network access. For external references, verify the destination in a browser. See the [GitHub release checklist](docs/releasing.md) to prepare the distribution ZIP and demo locally.
