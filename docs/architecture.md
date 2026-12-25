# Architecture

[Install the application](../README.md#quick-start) · [Run from source](../README.md#run-from-source) · [Operations](operations.md) · [Guide en français](guide.fr.md)

The Vue atlas opens one project at a time through the local Fastify API. The map, journal and flows read the project's public evidence. The selected investigation folder receives private annotations and scenarios. Its visibility controls which annotations the map displays. The collector and simulation worker run as separate processes and write to the same database, so collection can continue after the browser closes.

```mermaid
flowchart LR
    Browser["Vue atlas"] --> API["Fastify API"]
    API --> DB[("SQLite or PostgreSQL")]
    DB <--> Collector["Collection worker"]
    Collector --> Sources["Configured blockchain providers"]
    DB <--> Simulation["Simulation worker and threads"]
    DB --> Snapshot["Selected folders or the entire project map"]
    Snapshot --> Reader["Offline Vue and SQLite WASM reader"]
```

| Directory | Responsibility |
| --- | --- |
| `packages/core/` | Network-qualified identifiers, asset amounts, event types, paths, account profiles and protocol labels. |
| `apps/server/adapters/` | Network-specific pagination, receipt decoding, account inspection, bridge verification and HTTP rate limiting. |
| `apps/server/` | Fastify routes, SQL storage, job leases, scheduling, graph reads, flows and chronology. |
| `apps/server/projects.ts` | Project map queries, primary-node membership and folder management. |
| `apps/server/simulation/` | Versioned evidence, funding and allocation scenarios, targeted collection and resumable jobs. |
| `apps/server/archives/` | Consistent SQLite snapshots, HTML and ZIP packaging, checksums and backup restoration. |
| `apps/web/src/` | Vue activities, case workspace, inspection panels, localizations and the WebGL/Canvas map. |
| `apps/web/src/portable/` | Offline transport and a worker that reads the case database with SQLite WebAssembly. |
| `apps/server/web-assets.ts` | Serves the application and demo with separate content security policies. |
| `scripts/` | Builds the synthetic offline demo and packages the committed distribution. |
| `tests/` | Replayed receipts, database and scheduler tests, browser journeys and benchmarks. |
| `vendor/gen-vue/` | Framework package and license used by clean installs and Docker builds. |

## First use and offline distribution

The atlas activity resolves the saved project, opens its workspace or presents `AtlasWelcome`. The library and home screen use the same read-only health endpoint for the database label. `PointForm` validates identifiers in the browser. The Bitcoin preset changes the draft and requires a network selection before the API receives a creation request.

The source ZIP includes the setup guide and build scripts. Running `npm run build:reader` after `npm ci` produces `dist/web/portable.html` and `dist/web/demo.html`. The portable build embeds the Vue reader, workers, fonts and SQLite WebAssembly. `scripts/build-demo.ts` opens an in-memory database with explicit arguments, seeds only the synthetic example and calls the same archive preparation code as the API. The build never needs an investigator database. The live console uses same-origin scripts and API calls. The demo reads its embedded snapshot with network connections disabled.

The Docker console health check waits for a successful PostgreSQL query before startup completes. The database, console, collection worker and optional simulation worker share the existing project volumes across updates. See the [release checklist](releasing.md) for the ZIP and review process.

## Project map and collection ownership

The Vue project session merges HTTP and stream updates by revision. Each workspace owns its map and export selections. The runtime keeps unsaved notes by project, folder and node across workspace switches. The implementation report includes the browser workflows, accessibility checks and performance measurements. [Interface architecture review in French](plan-architecture-interface.fr.md)

Creating a project also creates its indexed atlas partition. The API reads this partition for map, inspector, flow and chronology queries. Project entities have a unique network-qualified identity. Each event and receipt has one current record in the atlas. Content-addressed documents retain provider evidence. Collection paths and event and receipt discovery records identify the primary nodes that observed a fact, including retired sources.

Each primary node owns its queue, scope and block anchors. Removing primary status revokes its leases. Folder-to-node references survive retirement. Folders own annotations and immutable scenario captures. A folder deletion drains private rows in batches. The atlas topology revision, project layout revision and folder revisions let the browser refresh only the affected data.

Mode and collection status are independent. The mode command accepts an optional `expectedMode` and returns the current point after commit. Repeating the requested mode succeeds. A stale conflicting choice returns HTTP 409. PostgreSQL lock waits are limited to 1.5 seconds and a busy point returns HTTP 503 with `Retry-After`. The console reconciles an uncertain response through the point stream or a bounded read. It never automatically repeats a write.

Manual exploration uses the saved frontier, active reads, explicit retries and technical tasks. Switching mode leaves dormant queue records in place. The scheduler, counts and diagnostics derive eligibility from the same scope. Backups materialize visible job states for earlier readers. Update the collector and console together when upgrading.

The collector selects candidate IDs in a read snapshot and rechecks them inside a short reservation transaction for each point. Only history and transaction jobs enter the per-asset ranking. Inspect `Server-Timing` on mode responses for lock and total times in milliseconds. Subscribers to the Node.js diagnostics channel `cryptotracer.collector.dispatch` receive `durationMs`, `reservationMs` and the task count for each dispatch. Run `npm run bench:dispatch` to measure synthetic queues. Set `TEST_PG_BIN` for temporary PostgreSQL and `TRACER_EXPLAIN=1` to include query plans.

Collectors and enrichment jobs verify the project's evidence epoch inside the publication transaction. A chain reorganization advances that epoch and removes invalid events from the current map. Scenario reads use the owning folder's frozen version, so the original event and receipt can still be inspected online and in an exported investigation.

Exports select folders, their referenced discoveries, annotated subjects and frozen scenario dependencies in one read snapshot. Version 3 represents empty projects and retired sources. Importing an earlier backup creates a shared map, a primary node and a folder for each original collection.

## From an identifier to a receipt

1. The input resolver offers the networks and formats compatible with a public identifier. Creating a primary node records its project, root, scope and collection limits.
2. The worker claims a job with a lease, pages the relevant index and fetches candidate receipts. Each chain gets its own reference block. In PostgreSQL, workers can claim independent jobs using `SKIP LOCKED`.
3. Adapters decode evidence into transfers, calls, approvals, bridge crossings and account operations. Asset quantities stay as integer strings. The store commits new nodes, events and the branch cursor together.
4. The atlas queries the saved graph and receives progress through server-sent events. A separate account-reading job can refresh identity or holdings when the corresponding panel opens. Each reading keeps its own observation time.
5. Simulations operate on a fixed evidence version. An enrichment can collect additional evidence and start another calculation while preserving an earlier result.

## Reconstructing an amount

A research request identifies a network, an exact transfer or Bitcoin output, a direction and a principal in integer asset units. A worker captures the relevant movements and receipts in a consistent database snapshot. The case collector can continue to add evidence while the solver uses that version. Each published minimum and maximum links back to a hypothesis that reaches the bound.

Unresolved branches enter a persistent queue. Its scheduler shares the case budget across branches and limits concurrent reads against the same provider. A changed receipt, transfer, reference block or coverage gap creates a new calculation. An unchanged collection records its outcome against the existing calculation. Documented conversions keep both receipt movements and start a linked calculation in the other asset. [Investigation workflow](investigations.md#follow-an-asset-conversion)

## Reading and distributing large cases

Pair summaries are indexed by endpoints, event type and asset. The map can group nodes and aggregate edges while the journal retains the individual events. Desktop and mobile clients share the same case queries. The map uses a layout worker and can fall back to Canvas 2D.

The archive writer takes a consistent database snapshot. The standalone reader runs case queries locally, including from a sliced SQLite file in a large ZIP export. The HTML sets a content security policy that disables network connections. [Archive formats and restoration](operations.md#choose-an-export)

## Live map and exploration

The collector commits evidence and maintains separate structure and monetary revisions. Each visible workspace coalesces updates into one map request at a time. With flows enabled, the response includes topology when the structural revision changes. Amount updates retain the existing layout, selection and camera. SQLite map reads and JSON encoding run in a separate read-only worker. PostgreSQL uses repeatable-read snapshots.

Large expansions use a sequence of requests. The client stages each level of detail until its response arrives and waits for the layout worker before requesting the next batch. Confirmed batches share one history entry. After a scope change fails, new collector revisions leave the current drawing in place until the user retries or changes the scope.

The browser layout worker publishes geometry, link priorities, flow styles and spatial indexes for both projections together. The last completed frame stays on screen while the worker computes the next one. If several revisions arrive, it keeps the newest pending revision. The renderer projects candidate bounds conservatively, then tests Bézier routes against the viewport, including crossing links and self-loops. Canvas picking and WebGL use the same visible geometry. The overview keeps a representative sample of the complete scene.

Auto density builds a separate screen representation from the filtered graph. It retains real edge endpoints and directions, protects the selected path, and reuses group membership while panning. A spatial index handles pointer queries against the same features drawn by WebGL and Canvas. The worker geometry, playback indices, receipts and exported records stay independent of the screen representation. The map uses saved positions when fitting the view. Floating panels reserve space for labels, tooltips and explicit focus operations.

After `npm run build`, run `TRACER_SCENE_NODES=8049 node --env-file=tests/storage.env --test tests/map-throughput.test.ts` with Playwright Chromium installed to reproduce the live-map benchmark. Each projection receives eight amount updates. The test reports flow reads, layout rebuilds, visible geometry and frame timing. It also checks that the current flows remain visible through two overlapping discoveries.

Exploration grants, parked jobs, independent starting points and asset rotations are persisted with each case. On busy accounts the simulation worker samples recent movements and the largest recorded debits and net credits per asset. It checks their ordering and freezes a bounded local evidence set before queuing the forward or backward solver.
