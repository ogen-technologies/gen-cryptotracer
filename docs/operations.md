# Operations guide

## Start, stop and update

[Download the source ZIP](https://github.com/ogen-technologies/gen-cryptotracer/archive/refs/heads/main.zip), extract the whole folder, then open `START.html` in `gen-cryptotracer-main`. The [quick start](../README.md#quick-start) covers Windows PowerShell, macOS and Linux. The shell commands below are for macOS and Linux.

Run `sh ./cryptotracer.sh` in the folder containing `compose.yaml` to open the management menu. The first start builds the shared application image. Subsequent starts reuse it. After startup, open the URL printed in the terminal, normally `http://127.0.0.1:18473/`. Choose **Explore the demo** to [try the map](../README.md#try-the-demo) with synthetic data.

| Task | Command |
| --- | --- |
| Start PostgreSQL, the console, collector and simulation worker | `sh ./cryptotracer.sh start` |
| Start PostgreSQL, the console and collector, and stop the simulation worker if active | `sh ./cryptotracer.sh start --no-simulation` |
| Check all services and the published console address | `sh ./cryptotracer.sh status` |
| Read collector or simulation logs | `docker compose logs --tail=100 collecte simulation` |
| Pause all running investigations | `docker compose exec -T console npm run exploration:pause` |
| Stop the services and keep case data and exports | `sh ./cryptotracer.sh stop` |
| Apply source or configuration updates while preserving stopped services | `sh ./cryptotracer.sh update` |

The named volume `atlas-v3` holds PostgreSQL data, `exports-v3` holds prepared exports and `storage-status` holds the free-space probe. A normal stop keeps these volumes. Back up projects before an upgrade. Removing these volumes permanently deletes projects and prepared exports.

### Update an existing installation

[Back up your projects](#choose-an-export) and keep the downloaded `.ctbackup` files outside the app folder. Carry any private `.env` settings into the new folder on the same Docker engine. If the previous database uses `gen-cryptotracer_dossiers`, read the [legacy volume instructions](#docker-resource-limits) before updating. The Atlas storage layout opens a separate library.

**macOS and Linux** — Run `sh ./cryptotracer.sh update` from the new folder. It rebuilds the image and keeps stopped services stopped. Run `sh ./cryptotracer.sh start` to start all four.

**Windows PowerShell** — For a standard installation using the `gen-cryptotracer_atlas-v3` volume, run both commands from the new folder. The second command applies the changes and starts all four services.

```powershell
docker compose -p gen-cryptotracer build console
docker compose -p gen-cryptotracer up -d --wait --no-build
```

## Configuration

To override a provider, port or limit, copy `.env.example` to `.env` in the project root. Set the values you need, then run `sh ./cryptotracer.sh update` for Docker. Store provider keys in that server-side file. Live providers receive the public identifiers your trace visits. [Environment template](../.env.example)

| Setting | Default or purpose |
| --- | --- |
| `TRACER_WEB_PORT` | Host port for Docker Compose, default `18473` on loopback. |
| `TRACER_SQLITE` | Local development database, default `.data/projects.sqlite`. |
| `DATABASE_URL` | PostgreSQL connection for a source install. Compose supplies its own internal connection. |
| `TRACER_EXPORT_DIR` | Directory for exports and backups. Compose mounts the exports volume here. |
| `TRACER_CONCURRENCY` / `TRACER_CHAIN_CONCURRENCY` | Concurrent collector jobs per process / per chain, defaults `12` / `6`. |
| `TRACER_HTTP_CONCURRENCY` / `TRACER_HOST_CONCURRENCY` | Concurrent HTTP requests per process / per origin, defaults `12` / `4`. |
| `TRACER_SIM_THREADS` | Overrides automatic simulation worker thread selection. |

By default, `npm start` runs `sh ./cryptotracer.sh start` and uses the existing Docker PostgreSQL volume. If Docker fails, the command exits with an error. Start reuses existing containers. Run `sh ./cryptotracer.sh update` to apply image or configuration changes.

For a built source installation, run `npm run build` followed by `npm run start:local`. Setting `DATABASE_URL` or `TRACER_SQLITE` makes `npm start` use this same source launcher. The console, collector and simulation worker share the configured database. The built API and UI default to port `4173`. For development, `npm run dev` also starts Vite on port `5173`.

If you supervise processes individually, use `npm run console`, `npm run worker` and `npm run simulation` with the same database settings. The console alone can queue work. A collector connected to that database processes the queue.

## Project storage

The console, collector and simulation worker share one PostgreSQL database in Docker. A source installation defaults to SQLite in `.data/projects.sqlite` and keeps prepared exports in `.data/exports`. To reset a development installation using these defaults, stop its processes and remove the repository’s `.data` directory. Its next start creates an empty database.

The project storage meter includes shared evidence once and the private data of its folders and collections. A transfer discovered again may add a membership, a frontier entry and a discovery path. The default `TRACER_CASE_MIB` applies separately to the primary node, shared map, investigation folder and project. The project includes these partitions and the shared records. Their quotas do not add to the project allowance.

## Storage and branch removal

Removing primary status stops the dedicated collector and preserves its discovery paths. Deleting an investigation folder starts a background cleanup of its private records. The project still owns its entities, proofs and receipts.

**Project storage** shows shared data, calculations, physical database size and free space on the database and export volumes. Open **Exploration → Overview → Manage storage** to check the selected point’s usage and its own quota. Each partition and the enclosing project default to **2 GiB** apiece. The installation limit is **32 GiB**, with **5 GiB** of free space reserved per volume. The quota fields accept MiB (1 GiB = 1,024 MiB). Configure installation defaults with `TRACER_CASE_MIB`, `TRACER_INSTANCE_MIB` and `TRACER_RESERVE_MIB`. For source PostgreSQL, set `TRACER_DB_VOLUME` to a path on the database filesystem so the console can sample its free space. Compose measures it inside the database container.

Reconstructions, snapshots and targeted research share half of the effective case quota, initially **1 GiB**. A calculation that reaches this ceiling pauses at its last committed checkpoint. Collection can continue until the case or installation reaches its own capacity. Review the purge preview under **Calculations by size**, or raise the case quota and resume the calculation. Upgrading preserves existing results, including cases already above the new scenario ceiling.

On upgrade, a resumable inventory counts existing data before collection can add new records. Logical usage counts UTF-8 payloads plus a row allowance. PostgreSQL compression, indexes, reusable pages and write-ahead logs affect physical size. The console warns at 80%. A write that exceeds a budget rolls back and pauses the affected work. After freeing space or raising a limit, resume the desired collection or calculation explicitly. Export preparation and backup import also reserve their temporary peak space against the instance budget.

**Check storage** means a previous write rolled back and current usage allows a capacity check. Open **Project storage** and expand the affected primary node or folder. Retired nodes still own data. **Check space and unlock** checks one entry or the whole project, keeping entries at their limit blocked. Changing a quota also checks the affected entries. These actions leave collection and calculations paused. Resuming a collection checks capacity again. Retries keep warnings visible and checkpoint only the outstanding gaps of the paginated job being processed.

A primary node needs space in its own queue, on the shared map and within the project and instance budgets. A full local queue affects that node. The free-space check also accounts for database growth since the last sample and active export reservations. **Disk reading unavailable** means the required reading is missing, invalid or older than 60 seconds. Check the PostgreSQL volume or the Compose database health check. When a fresh reading is available, repeat the check.

- Under **Calculations by size**, review the calculation, its dependent research and any shared versions before confirming deletion. Cleanup proceeds in restartable batches. Raw case transactions remain available.
- Under **Prepared files**, remove individual server-side exports after downloading them.
- Use **Remove branch** on a node, or select several rows in the node table. The preview follows outgoing relationships and includes incoming branches that lose their last attachment. The primary root and unselected starting points are protected. The preview lists the affected notes, shared receipts and retained evidence versions.
- **Exclude from the case** keeps a reversible copy. Use **Excluded branches → Restore branch** to bring it back. **Permanently delete branch data** deletes its private data and keeps a record that prevents rediscovery. **Allow rediscovery** lets future exploration discover new evidence for those identifiers. Working backups include reversible copies. Shared readers contain the visible investigation and its archived scenarios.

Deleting rows frees database pages for future writes. To return pages to the filesystem, use the maintenance command during downtime. Preview PostgreSQL with `docker compose exec -T console npm run storage:compact -- sim_results`. Adding `--apply` takes an exclusive table lock and rewrites that table. SQLite uses `npm run storage:compact` against the configured file and rewrites the whole database when applied. The command checks for twice the current table or file size plus the free-space reserve before rewriting.

### Docker resource limits

On the first update from the point-based installation, `sh ./cryptotracer.sh update` builds the new image, stops the old writers and switches to `gen-cryptotracer_atlas-v3` and `gen-cryptotracer_exports-v3`. The previous database and exports stay on the detached `gen-cryptotracer_dossiers` and `gen-cryptotracer_transmissions` volumes. The previous application image is tagged `gen-cryptotracer:pre-atlas-v3`. Later starts and updates reuse the new volumes.

Start and update both reuse the Compose project `gen-cryptotracer` and check service ownership and volume mounts. Update preserves each existing service’s running or stopped state. The database and simulation service each default to 2 CPUs and 2 GiB of memory. The console and collector each default to 1 CPU and 1 GiB. Each service allows 256 processes and rotates local logs at 10 MiB across three files. The console and workers also acquire database-backed role locks. Configure service ceilings in the environment template. [Environment template](../.env.example)

## Blockchain sources

| Network or protocol | Settings | Coverage notes |
| --- | --- | --- |
| Bitcoin | `BTC_ESPLORA_URL` | An Esplora-compatible endpoint provides confirmed UTXO history and address balances. |
| Ethereum | `ETH_BLOCKSCOUT_URL`, `ETH_RPC_URL` | The explorer indexes addresses and tokens. RPC supplies blocks, receipts and native balances. Trace availability depends on the node. |
| Ethereum Classic | `ETC_BLOCKSCOUT_URL`, `ETC_RPC_URL`, `ETC_CONFIRMATIONS` | Default confirmation depth is 500 blocks. |
| BNB Smart Chain | `NODEREAL_API_KEY` or `BSC_RPC_URL` | Indexed history requires `nr_getAssetTransfers`. Indexed holdings require compatible NodeReal methods. A standard RPC can verify known contracts. |
| TRON | `TRON_API_URL`, `TRON_NODE_URL`, `TRONGRID_API_KEY`, `TRON_REQUEST_INTERVAL_MS` | TronGrid indexes ordinary transactions, token transfers and internal operations independently. Without a key the default node is PublicNode. A custom index also serves as the node unless a separate node URL is supplied. |
| TRONSCAN | `TRONSCAN_API_KEY`, `TRONSCAN_PUBLIC_NAMES` | Opening a TRON account sheet sends the inspected address to the [public tag endpoint](https://docs.tronscan.org/en/api/account/account-tag). Set `TRONSCAN_PUBLIC_NAMES=0` to disable. The [TRONSCAN key](https://docs.tronscan.org/en/api/api-keys) is separate from the TronGrid key. |
| Solana | `SOL_RPC_URL`, `SOL_OWNER_HISTORY`, `SOL_TRANSACTION_VERSION` | A standard RPC lists open token accounts. Enable owner history only for an endpoint implementing `getTransactionsForAddress`. |
| Wormhole WTT / Circle CCTP V2 | `WORMHOLESCAN_URL`, `CIRCLE_IRIS_URL` | Indexes locate candidate crossings, which are checked against on-chain evidence. |

Public TronGrid requests are spaced one second apart without a key and 80 ms apart with a key by default. A provider quota postpones its page and preserves the cursor. Consult the case’s coverage panel for missing data or an upcoming retry.

TRONSCAN documents authenticated access. If the service refuses a keyless request, configure `TRONSCAN_API_KEY` in the collector environment and restart the collector. Each successful identity lookup is cached for 24 hours. Pre-upgrade TRON identities refresh when first opened. Rendering a graph, opening an offline archive and refreshing balances do not request public names.

Open **Sources** to see confirmed blocks, transaction receipts and address history separately for each network. Each capability shows its configured host, the latest observed successful read and any current provider cooldown. The collector and console share cooldowns and TronGrid request spacing through the local database. BNB’s public RPC supports blocks and receipts. Address history requires the configured NodeReal-compatible index.

## Choose an export

Select the investigation folders to share. The preview counts their referenced discoveries, annotated nodes and scenario evidence. Choose **Entire map** for all project evidence, including a project with no folders. Private notes, bookmarks and tags are opt-in. The same selection applies to HTML/ZIP, resumable backups, JSON and the event CSV. A legacy backup is restored as a new project with paused collections.

In **Export project**, choose the active point, the visible layers or individual points. A scenario spanning several points needs all its contributing evidence. **Include required points** adds those layers to the selection. The HTML and ZIP readers let a recipient switch or overlay the exported layers offline.

The option to include private notes, bookmarks and node tags starts unchecked. It applies to project readers, working backups and project JSON. Select it when you want the recipient, or your restored project, to have those annotations.

| Goal | Format | What to expect |
| --- | --- | --- |
| Give someone an interactive case | Read-only HTML or ZIP64 | Map, evidence, saved account readings and archived simulations. Including private notes, bookmarks and node tags is optional. |
| Resume work on selected points | `.ctbackup` | Collection settings, cursors and simulation checkpoints. Notes, bookmarks and node tags follow the private-data checkbox. Restored points start paused in a new project. |
| Analyze the dataset in another tool | JSON or CSV | JSON includes point membership and the selected private data. Event CSV gives one row per relationship and preserves integer amounts. The journal and node table also export selected rows. |

1. Open **Export** and choose **Share with investigators** or **Back up work**. Preparation continues after you close the dialog. Reopen it to download the file and its SHA-256 checksum.
2. With up to 64 MiB of SQLite case data, a sharing copy opens directly as HTML. For a larger case, extract the ZIP, open `Ouvrir.html` and choose the accompanying `enquete.sqlite`. Keep the files together. The reader embeds its fonts, scripts and SQLite engine.
3. **Integrity verified** opens the manifest and coverage. To check a separately supplied checksum, place the downloaded file and its checksum side by side and run `sha256sum -c <checksum-file>` with the actual filename.
4. To resume work, open **Open a project → Restore backup**, select the `.ctbackup` file and open the restored project. Resume a point’s collection or a paused scenario when ready.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The console will not open | Run `sh ./cryptotracer.sh status`. At the published port, `/api/v1/health` should return `service: gen-cryptotracer` and `status: ok`. |
| Port 18473 is busy | Set `TRACER_WEB_PORT` to an available port in `.env`, then run `sh ./cryptotracer.sh update` followed by `sh ./cryptotracer.sh start`. |
| A project library looks empty | Check **Open a project → Current database**, the console URL and the `database` field at `/api/v1/health`. The Docker console defaults to port `18473` and reports `pg` for PostgreSQL. A local `sqlite` console has its own projects and queue. |
| A trace appears stuck | Open **Exploration → Overview → Queue and processes**. Check the collector state, the point’s limits and the next provider retry. In manual mode a point can be waiting for you to extend a branch. |
| A named token or balance is absent | Open the source details in **Assets**. Check the observation time, index coverage and any failed attempt. Some providers supply only raw quantities or known contracts. |
| An offline ZIP asks for a file | Extract it and choose the SQLite file from that same export. A file from another case will fail verification. |
| A source install reports an unsupported Node version | Check `node --version` and use Node 24.14 or newer before running `npm ci`. |
