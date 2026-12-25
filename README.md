<img src="apps/web/src/assets/cryptotracer.webp" align="right" width="64" height="64" alt="" />

# GEN CryptoTracer v1.1.0

**English** · [Lire en français](README.fr.md)

GEN CryptoTracer is a free, open-source app for **mapping transfers between public blockchain addresses**. Select a link to inspect its transaction, amount and supporting evidence. The app runs on your computer. Your projects and notes are stored there.

[**Download the ZIP**](https://github.com/ogen-technologies/gen-cryptotracer/archive/refs/heads/main.zip) · [Install and start](#quick-start) · [Try the demo](#try-the-demo) · [Your first investigation](#your-first-investigation) · [Network coverage](#network-coverage)

![Demo in Plan view with transfer arrows around the root address](docs/images/demo-en.png)

## Quick start

1. **Download and extract** the ZIP above, or use **Code → Download ZIP** on the [project page](https://github.com/ogen-technologies/gen-cryptotracer). Open the extracted `gen-cryptotracer-main` folder. Double-click `START.html` for the illustrated guide with copy buttons, or follow the steps below.
2. **Install and start [Docker with Compose](https://docs.docker.com/compose/install/)** 2.24 or newer. Docker Desktop includes Compose. On Linux you can also use Docker Engine with the Compose plugin. Docker handles Node.js and PostgreSQL for you.
3. **Start the app** from the folder containing `compose.yaml`. Choose your system below. The first launch requires internet access and may take a few minutes.

Already using Docker with CryptoTracer? [Update an existing installation](docs/operations.md#update-an-existing-installation) to load new code and keep your projects.

### macOS and Linux

On macOS, type `cd` followed by a space in Terminal, drag the extracted folder into the window and press Enter. On Linux, right-click in the folder and choose **Open in Terminal**. Run the following command.

```sh
sh ./cryptotracer.sh start
```

### Windows

In File Explorer, open the extracted folder, type `powershell` in the address bar and press Enter. Run the first command once to build the app. Wait for it to finish successfully before running the second command to start it.

```powershell
docker compose -p gen-cryptotracer build console
docker compose -p gen-cryptotracer up -d --wait --no-build --no-recreate
```

### Open and stop the app

After startup, enter `http://127.0.0.1:18473/` in your browser or click **Open CryptoTracer** in `START.html`. This address works only on the computer running the app. A new library starts empty and shows **Current database · PostgreSQL**.

| Task | macOS and Linux | Windows PowerShell |
| --- | --- | --- |
| Check all four services | `sh ./cryptotracer.sh status` | `docker compose -p gen-cryptotracer ps -a` |
| Stop everything and keep the data | `sh ./cryptotracer.sh stop` | `docker compose -p gen-cryptotracer stop` |
| Resume after a stop | `sh ./cryptotracer.sh start` | `docker compose -p gen-cryptotracer start` |

Closing the tab leaves collection running. With npm and a `sh` shell installed, `npm start` and `npm stop` also manage Docker by default. Setting `DATABASE_URL` or `TRACER_SQLITE` explicitly switches `npm start` to the [local source installation](#run-from-source).

**Missing a project?** Choose **Open a project** and check **Current database**. The Docker console uses PostgreSQL. Local Node.js sessions default to a separate SQLite library. Restart the original mode and keep your Docker volumes. [Troubleshooting](docs/operations.md#troubleshooting) · [Backups and recovery](docs/operations.md#choose-an-export)

## Try the demo

After startup, choose **Explore the demo** on the home screen or in **Open a project**. A new tab opens a read-only map with 43 synthetic nodes and 49 relationships. Select the central dot and choose **Inspector → Assets**. You should see **0.25 ETH**. Close the tab to return to your projects. The demo creates no project and makes no live blockchain requests.

**Standalone demo** — The build generates `demo.html`, so the GitHub source ZIP does not include that file. If you already have a copy, you can open it offline without installing anything. To create one from the ZIP without starting Docker, install [Node.js](https://nodejs.org/en/download) 24.14 or newer and run these commands in the extracted folder.

```sh
npm ci
npm run build:reader
```

Then open `dist/web/demo.html` in your browser.

## Your first investigation

Live lookups send public identifiers to external data providers. The Bitcoin example uses a default public source. Some providers impose quotas or charge for access. **Never enter a private key or recovery phrase.**

1. Choose **Create a project**, give it a name and confirm with **Create project**.
2. Choose **Add a primary node → Use the Bitcoin example**. **Manual** mode and an initial depth of **1** restrict the first exploration to immediate neighbors. Choose **Trace**, then **Bitcoin · Transaction**.
3. Select an outgoing link, then open its event. This transaction has two outputs, **10 BTC** and **40 BTC**, confirmed in **block 170**. Compare the output index and amount with the public record. [View the transaction on mempool.space](https://mempool.space/tx/f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16)
4. To continue, select a participant and choose **Extend from this node**. To add a separate starting point with its own settings, open **Primary nodes**. **Exploration → Coverage** shows what was collected and where evidence is missing.

To explore another public address, paste it instead of using the example. **Automatic** mode follows discovered branches with no default depth limit. Set limits in **Collection settings**. If the trace seems stuck, open **Exploration** to check the collector and **Tools → Sources** to review providers.

## Investigation tools

| What do you want to find out? | Where to look |
| --- | --- |
| Who interacted with this wallet? | In **Plan** (2D) or **Orbit** (3D), select a node and open **Neighbors**. Open **Edge types** and choose **Transactions and calls** for recorded activity or **Relationships** for discovery paths and participant roles. Select any visible link to inspect its evidence. |
| How can I read a dense map? | In **Edge types → Map density**, **Auto** groups nearby nodes. Hover over a ring to see its immediate neighbors. Zoom in to reveal the nodes and separate their edges. Turn on **# Counts** next to **Labels** to show group sizes in Orbit and both Plan layouts. **Essential** keeps priority connections. **Full** displays every node and edge in the current view. |
| How can I find a transaction? | Press `/`, enter its identifier, and choose **Search the journal** or press Ctrl + Enter (⌘ + Enter on Mac). |
| What is known about an address? | **Summary** lists available public names, their sources and contract details. **Assets** shows dated balances and token coverage. Add a searchable tag with your own title, text color and background, or mark the node with a colored bookmark. Both belong to the investigation layer. |
| Which transfers or wallets meet an amount threshold? | In **Flows**, choose an asset and set a minimum, maximum or exact amount for an individual transfer, a recorded wallet balance or observed wallet volume. The color spectrum dims out-of-range links. The UTC period limits which movements appear. |
| In what order did the funds move? | Replay the filtered period, or choose **Replay from this transaction** on an event. Replay pauses active collection and resumes it when playback ends. |
| Which earlier payments could explain a transfer? | In **Scenarios**, trace all or part of a payment back through its sender, or follow its proceeds forward. Compare splits, joins and unexplained amounts. Each hypothesis links to the receipts it uses. |
| How can I keep a branch current? | **Automatic** follows discovered branches within the point’s limits. **Manual** lets you choose where to expand. Refresh a previously explored node and optionally its neighbors, or enable periodic monitoring on that branch. |
| How do I work with several leads? | Add each identifier in **Primary nodes**. The map combines all evidence. Check the points to pause or resume together. **Arrange** lets you drag one or several nodes and saves their positions for Plan and Orbit. |
| How can someone else review my findings? | Select the investigation folders to share or choose **Entire map**. The preview includes discoveries, annotated nodes and scenario evidence. HTML/ZIP, `.ctbackup`, JSON and CSV use that scope. Private annotations are optional. |

For a **500 TRX payment from A to B**, an earlier **300 TRX** from C and **200 TRX** from D could explain how A funded it. Expand C to inspect the payments behind its 300 TRX. A different set of receipts can support another hypothesis. The observed transfers, attributed amounts and gaps are available for comparison. [Reconstruct an amount](docs/investigations.md#reconstruct-an-amount)

## Network coverage

| Network | Available sources and limits |
| --- | --- |
| Bitcoin | Esplora provides confirmed address and script history, UTXO inputs and outputs, and confirmed address balances. |
| Ethereum | Blockscout and JSON-RPC provide indexed activity, native and token balances, indexed NFTs and contract metadata. |
| BNB Smart Chain | Indexed address history and holdings require a compatible NodeReal endpoint. Standard RPC can read BNB and check token contracts already observed for a wallet. |
| Ethereum Classic | Blockscout and JSON-RPC provide indexed history, balances and contract information. |
| TRON | TronGrid and a TRON node provide confirmed activity, account names, contracts and supported TRX, TRC-10 and TRC-20 holdings. The collector checks TRONSCAN public names when a wallet or contract sheet opens. |
| Solana | Finalized RPC transactions and ordinary SPL Token and Token-2022 accounts. Standard RPC discovers open token accounts. Closed accounts can leave gaps in a wallet’s history. |

The collector can verify Wormhole WTT crossings between Ethereum, BNB Smart Chain and Solana, and Circle CCTP V2 crossings between Ethereum and Solana. It checks evidence on both chains. **Sources** shows provider capabilities and **Coverage** records gaps for each investigation point. [Provider configuration](docs/operations.md#blockchain-sources)

## Run from source

Install [Node.js](https://nodejs.org/en/download) **24.14 or newer** with npm. With nvm, run `nvm install` in the repository root to use the version in [`.nvmrc`](.nvmrc) shared by Docker and CI. Then run the following commands.

```sh
npm ci
npm run dev
```

This starts the Vue 3 frontend with Vite, the Fastify API, the collector and the simulation worker. Development uses SQLite in `.data/projects.sqlite` by default. With Vite running, open the address shown in the terminal, usually `http://127.0.0.1:5173/`.

The gen-vue dependency ships in the repository. Run `npm test` to build the app and offline reader and run the test suite. [Browser and PostgreSQL test setup](CONTRIBUTING.md#verify-a-change)

To run the built app outside Docker, run `npm run build` followed by `npm run start:local`. Open `http://127.0.0.1:4173/` after startup. The console, collector and simulation worker share the configured database. The local SQLite library is separate from the Docker library.

Outside Docker, press **Ctrl+C** in the terminal where you ran `npm run dev`, `npm run start:local` or `npm start` with an explicit database to stop all processes started by that launcher.

## Documentation and contributions

| Resource | What you will find |
| --- | --- |
| [Investigation guide](docs/investigations.md) | Map controls, evidence, replay, branch monitoring and funding scenarios. |
| [Operations guide](docs/operations.md) | Provider settings, storage quotas, backups, offline exports and troubleshooting. |
| [Architecture](docs/architecture.md) | Project data model, workers, persistence and source directories. |
| [Contributing](CONTRIBUTING.md) | Development setup, testing and pull requests. |

Use [GitHub Issues](https://github.com/ogen-technologies/gen-cryptotracer/issues) for bugs and feature requests. For sensitive reports and community guidelines, see the project policies. [Security policy](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

GEN CryptoTracer is licensed under the GNU General Public License, version 3 only (`GPL-3.0-only`). Bundled components retain their own licenses. [License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
