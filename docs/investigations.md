# Investigation guide

[Project overview and quick start](../README.md) · [Guide en français](guide.fr.md)

The atlas follows public on-chain activity from one or more primary nodes in a project. Points share wallets, transfers and receipts. Each primary node has its own scope and collection state. Investigation folders own annotations and scenarios. Choose **English** or **Français** in the header or offline reader.

The header opens the project, investigation folders, primary nodes and exploration controls. **Tools** contains the data sources, project storage and collection settings. Search and **Export** are also available on compact screens.

## Try the map first

Use the [setup guide](../README.md#quick-start) to start the local console. Choose **Explore the demo** on the home screen or in **Open a project**. Select the central dot and open **Inspector → Assets** to find the synthetic balance of 0.25 ETH. A link on the map opens the evidence for the two connected points. Close the demo tab when you are ready to create your own project.

For a separate HTML copy, see [how to build the offline demo](../README.md#try-the-demo). Live collection sends public identifiers to the configured providers. Never enter private keys or recovery phrases.

## Set up a trace

Choose **Create a project** on the home screen or **+** beside **Project**, enter a name and confirm. Choose **Add a primary node**. For a first lookup, select **Use the Bitcoin example** to prefill a transaction and choose manual mode with a depth of one. You can also paste your own public address, supported public key or transaction ID. An EVM address can match several networks, and a public key can correspond to several Bitcoin formats. Select the intended network and format. The collector records a reference block for each chain as it encounters it.

Use **Collection settings** to choose incoming activity, outgoing activity or both. You can limit depth, node count, relationship count or duration, set a time window, stop at particular addresses, or filter by relationship and asset. Depth zero keeps only the starting point. Depth one explores its immediate neighborhood. A small first case is easier to review.

## Choose how a case grows

Open **Primary nodes** and use the pencil beside a point to rename it, including while collection is running. To rename the project, open the project library.

**Automatic** follows discovered branches using the case’s existing networks, filters and limits. It prioritizes the largest individual transfer observed for a neighbor within each asset. Assets take turns, and the oldest eligible work gets a regular turn.

**Manual** starts with a depth of one. Choose **Add only** to keep an isolated root, or set a different initial depth before launch. Open a node’s inspector, enter an **Expansion depth**, and choose **Extend from this node**. Depth one reads that node and records its immediate neighbors. Choose another node or grant a greater depth to continue. The case’s maximum depth and stop addresses still apply.

Use the pause or play button beside **Exploration** in the header to pause or resume collection. Select the **Exploration** text to open **Overview** for the collection state, the next provider retry, storage usage and case limits. To change one point’s mode, open its collection details in **Primary nodes** and select **Automatic** or **Manual** in **Overview**. You can navigate or control other points while the server saves your choice. **Mode saved** confirms the change. Manual branch selections and their depths survive mode changes. A paused point stays paused until you choose **Resume**.

In **Branches**, add a public address or transaction with **Add only** or **Add and explore**. It becomes another starting point in the selected collection and shares its settings. To keep a separate scope and annotations, add an primary node in **Primary nodes**. Open **Manage branch** to extend a manual branch or prioritize an automatic one. **Locate** opens its inspector on the map. **Back to exploration** restores the panel. On narrow screens, **Back to the map** closes the full-screen panel.

Use **Documented path** to compare two starting points. An open search updates as the collector discovers connections. Each step opens the recorded event. Separate points stay visible when the case has no evidence connecting them. A path can include transaction participation, calls or approvals. For the ordering of funds, open the receipts and the chronology.

Increasing the expansion depth of a transaction includes the accounts in its recorded receipt, even when another branch discovered those accounts first.

![Manual exploration with three starting points and a documented path from an address to a transaction](images/exploration-controls.png)

### Check a branch again

Select an address on its active investigation layer. Under **Investigation actions → Refresh this branch**, choose **Check for new activity**. The collector verifies the last covered block for each index, checks a short overlapping interval for late entries and retries known gaps. **Include known neighbors** extends the check to direct neighbors. For a selected transaction, **Recheck receipt** verifies its receipt and can include its known participants. The point’s depth, date and storage limits apply.

Use **Re-read full history** when a provider backfills activity older than the overlap or when you want to check every accessible historical page again. **Last covered block by index** advances after the index and its queued receipts have been checked. The first collection establishes the baseline. A network reorganization rebuilds evidence. Bookmarks and monitoring stay with the layer and appear under **Exploration → Branches** as **Awaiting rediscovery** until their addresses return.

**Periodic monitoring** is off by default. Choose 15 minutes, 1 hour, 6 hours or 24 hours, then select **Save monitoring**. Open **Exploration → Branches → Monitored branches** to find a schedule or turn it off. The collector must be running. A paused or limited point and an active replay suspend scheduled checks. Repeated requests for a branch already being refreshed are combined.

## Primary nodes and investigation folders

Creating a project opens its map immediately. Choose **Add a primary node** to start a collection, or **Set as primary node** in a wallet or transaction record. Use **Primary nodes** to target one or more collectors, pause them or resume them. Removing primary status stops that collector and retains its discoveries and folder references.

Open **Investigation folders** to name a folder, choose the annotation destination, show or hide its annotations and attach primary nodes. Several folders can reference the same node. Removing a reference affects that folder alone. Deleting a folder removes its notes, bookmarks, tags and scenarios. Its public evidence, including receipts collected during a scenario, remains on the map.

Each transfer is counted once. The shared map, wallet records, flows, timeline and saved Plan and Orbit positions remain available with no primary nodes or folders. Use **Project storage** for an explicit branch purge. The preview identifies the affected branch before confirmation. Retained scenarios keep the exact version they cited.

## Arrange the project map

Choose **Arrange** below the map. Click a node, Shift-click to add or remove nodes, or drag a rectangle. On touchscreens enable **Click to add or remove nodes**. You can also add a visible node by name or address. In **Select connected nodes**, choose incoming or outgoing relationships and a range of levels. Level 1 means direct neighbours. Set whether to include the starting nodes and endpoints. The preview gives the size of the resulting selection. Expand folded groups to select individual members.

Drag the selection or use the arrow keys, alignment and distribution controls. **Undo move** and **Redo move** apply to the current projection. **Automatic placement** releases the selected nodes. **Recalculate Plan layout** rebuilds the automatic columns while retaining manually positioned nodes. Connected primary nodes share a discovery tree. Disconnected components have separate space. Plan and Orbit keep separate positions. The project saves them for other sessions and includes the selected points’ positions in JSON, backups and offline readers.

## Read the map

| Action | Result |
| --- | --- |
| Switch between **Orbit** and **Plan** | Inspect the same evidence in 3D or 2D. In Plan, **By relationship** places incoming and outgoing branches on opposite sides of the root. **Chronological** aligns nodes by first observed activity in active UTC periods, from left to right. Hover for an exact time. Nodes without dated evidence appear under **Undated**. Each layout remembers its camera. |
| Select a circle, diamond or square | Open an address, contract or transaction. Triangles represent scripts. Hexagons group nodes. |
| Select a link | Inspect the two endpoints, events in each direction and underlying receipts. A dotted link records participation. |
| Open **Navigator** or expand a group | Browse grouped nodes by network, type and depth. Use **Expand all** to load a large case in stages. **Pause expansion** keeps the last completed stage until you choose **Resume expansion**. If a read fails, choose **Retry**. A single step back restores the original level of detail. |
| Search the case with `/` | Locate an address, name or tag. **Show all matching nodes** opens the node table. To find a transaction, choose **Search the journal** or press Ctrl + Enter (⌘ + Enter on Mac). |
| Open **Map filters** | Isolate the discovery tree, direct links or a relationship type. Display filters do not change the evidence already collected. |
| Open **Edge types** beside **Edges** below the map | Choose **Relationships** for discovery paths, group attachments and participant roles, **Transactions and calls** for recorded activity including transfers, approvals and bridges, or **Both** (default). A transfer that also establishes a discovery path appears once in the combined view. The main button hides and restores your selection. Your choices are saved per case and apply in both projections and during replay. **Nodes** and **Labels** have independent controls. |

Choose **Map density** in the same menu.

- **Auto** clusters nearby nodes on screen and reduces overlapping arrowheads. Zoom in to reveal individual nodes and their edges. Select a ring or **Browse visual groups** to search its members, inspect one or **Fit results**. Zoom out or use **Overview** to regroup them. Replay, arrangement and endpoint selection show individual nodes.
- **Essential** keeps the connections needed to follow paths, bridges and major transfers for each asset.
- **Full** draws every node and edge in the current selection. Expand any hexagons in **Navigator** to load their members.

On dense maps in **Auto**, zooming, panning and rotating prioritize edges near your focus, the selected path, bridges and major transfers. Other strokes return automatically when you stop, based on the current zoom and filters. Counts and evidence remain available. This applies to Orbit and both Plan layouts.

In **Auto**, small groups appear in blue. The largest groups have a bright center and a turquoise glow. The scale compares all groups on the filtered map at the current zoom level, including those off screen. It stays fixed as you pan and also applies to count badges. Hover over a ring to see the exact node count and highlight its edges and immediate neighbors. The count updates as you zoom, even if the pointer stays still. To keep the numbers visible, turn on **# Counts** next to **Labels** in the bottom toolbar. On small screens look for the **#** icon. The map remembers this setting independently of labels and applies it to **Orbit** and both **Plan** layouts.

Edges of the same kind and direction between the same markers can share a stroke. In **Flows**, they must also fall in the same spectrum band. Each pair keeps its own amounts. To inspect evidence, zoom in until both nodes appear and select their individual edge.

To hide a node and its incoming and outgoing links, open its record and click the **eye** next to the star. Its neighbors stay visible. Click the eye again to show it.

**Navigator → Hidden** shows the number of hidden nodes in the project. The **Hidden** shortcut next to **Filters** and **View hidden nodes** in a node's profile open the same panel. Select an address to inspect it or **Show again** to put it back on the map.

Search by name, address or transaction, or choose a layer. In a short panel, open the filters with the magnifying glass. **Show matching nodes** restores the results. **Show all again** restores every hidden node in the project, even during a search. Other map filters stay in place.

When several primary nodes have discovered the same address, the primary node selected in the record determines where the hidden node appears in the list. The browser remembers this setting per project across all three views. In the offline reader it lasts for the current session. Collection, journal entries, evidence and exports stay unchanged.

The node total includes the members of visual groups. The separate hexagon count shows how many groups still need expansion. When two edge counts appear, the first counts retained edges and the second counts available edges. The total includes edges that share a stroke and edges within groups. Hover over the total to see how many strokes represent them at the current zoom level. Changing density leaves the journal, receipts, totals and exports intact.

On small screens, **Flows** can collapse to its heading. Open it to continue editing, then collapse it to return to the previous panel. On very short screens, scroll inside **Flows** to reach replay. Press **Escape** to close the active filter and return focus to its button. **View details** reveals the map summary and time key when space is limited.

In dense Orbit maps, neighboring branches spread as their descendants arrive. Select a node on the map or through search and choose **Explore branch**. Its direct descendants occupy the center. Outside counterparties connected by the current link filters remain individually selectable around the perimeter. Select a node for its profile or an edge for the underlying evidence. When glyphs overlap, choose a node by name or address.

Each branch initially shows up to 80 direct descendants. Use **+** for the next batch or **Show all** for the rest. Open a descendant to go deeper. **Back**, **Escape**, and the breadcrumb restore earlier camera positions. **Overview** fits the whole map. **Arrange** edits the case’s global positions.

Both projections give public names priority. In **Plan**, the overview reserves labels for named nodes, starting points and the current selection. Zoom in to reveal shortened addresses. When names cluster together, their labels move into the available space and a short line identifies the node.

In **Chronological**, read quiet periods from top to bottom. Busy periods occupy several columns. Within each subdivision, horizontal position follows the time and rows bring discovery branches together. Simultaneous observations share a tick, even when they occupy several columns. The **Undated** section groups nodes without a timestamp.

Orbit and both Plan layouts support continuous zoom out with the wheel, pinch, keyboard or **Zoom out** button. In **By relationship**, the overview spreads the columns of a dense graph across the width available between open panels.

Open **Plan spacing** beside the zoom controls. Adjust **Width** and **Height** independently from 100% to 10,000% using the sliders or by entering a percentage. The map expands around the center of the view. The case remembers both values for its relationship and chronological layouts. **Overview** fits the expanded map. **Reset** returns both axes to 100%.

Scroll or pinch to zoom. In Orbit, drag to rotate and Shift-drag to pan. Focus the map and use the arrow keys to browse, Enter to inspect, plus and minus to zoom, and Home to fit the view. A lime pulse marks a node being explored. A star marks a case bookmark. Panel handles can be resized with the mouse or arrow keys.

In the node inspector header, click the star to add or remove a bookmark. Open the arrow beside it to choose one of 16 colors for a new or existing bookmark. The map and Navigator use the same color. A collapsed group’s ring shows the colors of the bookmarks inside it. In automatic mode, the branch icon just before the star gives remaining work on that branch priority. Click it again to return that work to normal queue order.

## Inspect an address or contract

Select **Tag this node** in the inspector to give a wallet, contract or transaction a private title. Choose a color preset, set the text and background individually, or reuse a tag from another node in the active layer. The preview shows the colors before you save. Click the saved tag to edit or remove it.

Plan and Orbit give tagged nodes the same label priority as public names. A tag sits beside any public name. Search for its title in the map search or node table, including when its node belongs to a collapsed group. Each layer can give the same node its own tag. The map shows one tag and a **+** count when other layers have also classified the node. The inspector lists them with their layers.

![Summary of the example wallet showing its dated holdings above transfers observed in the case](images/node-inspector.png)

**Summary** shows the address, its public names and their sources. Documented labels appear as soon as the address is discovered. Opening the inspector also looks up names with the configured provider. Search the case by a recorded name or alias to locate the address again. A label applies to one address on one network. Its source date can differ from the date of the transaction under investigation.

| Network | What can appear as a name |
| --- | --- |
| TRON | Opening a wallet or contract sheet checks the [TRONSCAN public tag](https://docs.tronscan.org/en/api/account/account-tag) separately from the account’s declared name and contract or token names. The map and search reuse the observation. Issuer-documented contracts keep their canonical label. **Refresh** checks again. An outage preserves a dated observation. |
| Ethereum and Ethereum Classic | Public Blockscout tags, a domain reported by that network’s index, and contract or token names. [Blockscout address schema](https://github.com/blockscout/blockscout-api-v2-swagger/blob/main/swagger.yaml) |
| BNB Smart Chain | A primary .bnb domain when both directions resolve to the wallet at the same block, or the selected contract’s name. [SPACE ID resolver](https://github.com/Space-ID/sidjs) |
| Solana | The wallet’s primary SNS domain when its registry or tokenized ownership is confirmed at a finalized slot. Programs and token mints can also have their own names. [SNS primary domains](https://github.com/SolanaNameService/sns-sdk/tree/main/js-kit) |
| Bitcoin | Documented address labels. Esplora supplies address activity and balances. [Esplora address fields](https://github.com/Blockstream/esplora/blob/master/API.md#addresses) |

Historical disclosures such as **Binance (2022)** identify the address listed on the publication date. Contract details may also include the token standard, creator, proxy implementation, verification status and published interface. [Binance disclosure](https://www.binance.com/en/blog/community/2895840147147652626) · [Address directory in this repository](../packages/core/labels.ts)

**Summary** previews up to three holdings from the last saved inventory. **View all** opens the searchable list of coins, tokens and NFTs. **Fetch holdings** requests the first reading and **Refresh** requests another. Each reading shows its UTC date and source coverage. An unavailable source leaves the balance unknown. **Transfers observed in this case** totals the archived movements for each asset over the case period.

Use **Previous profile** to return from a proof to the same selection, filters, page and reading position. Private note drafts follow the address while the case is open. **More actions** includes the profile export and branch removal. On a phone, select **Expand record** to read the full sheet and **Collapse record** to see more of the map.

On a scenario map, inspecting an address lists each of its steps in that hypothesis. Compare **Observed** with **Attributed**, then open the evidence saved with that version. Returning restores the passage list.

**Activity** lists case events involving the node. **Neighbors**, or **Participants** on a transaction, lists related nodes. Open an event to inspect the block, transaction position, source and recorded data. **Private note** saves your annotation with the case. In manual mode, **Extend from this node** lets you choose how many levels to read. In automatic mode, **Prioritize this branch** moves its available work forward in the queue.

## Compare transfers and follow the evidence

Select an edge or use **Compare** to choose two endpoints. The pair summary separates A → B and B → A. Amounts are grouped by asset and NFT identifier. A receipt can document the gross debit, net credit and fee. Unknown token decimals are shown as base units. An approval gives spending permission and appears as activity. Transfer totals include measured transfers.

The comparison tracks the applied map filters. Use **Map filters** to change the event type on the map or open flow settings. Swap the endpoints to reverse the reading direction. Select an amount, direction or event type in **Balance** to open the corresponding **Activity**. Select a bar in the UTC histogram or search by transaction identifier to narrow the evidence list. These choices only affect the list.

**Shared** finds counterparties that interacted with both endpoints, even if they never interacted directly. A possible intermediary X received a transfer and subsequently sent the same asset on the same network. Matching uses the actual address of X, including inside folded groups. For each direction, the panel shows the two receipts separated by the shortest positive interval. Two ordered transfers do not establish the path of funds or common ownership. Open either receipt or compare A with X and X with B to inspect all activity on each side. Use the previous record button to return.

**Export** saves the applied criteria, coverage, revision, summary and every direct evidence record for the pair as JSON, including available Bitcoin details. It covers every page regardless of the current list search. Export the comparisons with X separately for the intermediary’s evidence.

**Flows** colors edges by distinct transactions or by amount for one selected asset. The scale is logarithmic within the current view. Blue indicates a low measured value, green the middle and red a high value. A documented zero belongs to the scale. An unknown or incomplete total uses a dotted gray line. Hover over the link to read a known lower bound. The journal retains the individual events behind grouped edges.

Choose **Assets in scope** first. Select one or more assets by network, contract and token ID. **All assets** includes events without an attributed asset. Transactions, pair evidence, the spectrum, time histogram and replay share the selection. A transaction with two selected assets counts once for its pair. The cumulative amount uses a single asset from the selection. **Edge metric** and **Spectrum** control the colors. Under **Filter the map**, **Amount** and **Period** further restrict the evidence. The panel header shows the number of active filters even when collapsed.

In **Amount**, choose **Transfers** or **Wallets**. Transfers compare individual movements. Wallets can combine a balance limit and a period volume limit, each with its own asset. One address must meet both enabled limits. **Min / max** accepts either or both inclusive bounds. With **Exact amount**, enter the value once. Select **Apply filter** to update the map, or **Cancel** to discard the edit. The **Total amount** color measure follows the transfer asset by default. Choose a different asset for an explicit comparison, then use **Follow filter** to restore automatic selection.

| Measure | What qualifies |
| --- | --- |
| Transfer amount | Each individual transfer is tested before links are grouped. A pair of transfers for 400 and 600 does not match an exact search for 1,000. |
| Recorded wallet balance | The latest recorded liquid holding for that asset. A recorded zero can match. Fetch holdings from the address record to supply a missing reading. |
| Observed wallet volume | Credited inflows plus gross outflows in the selected period, counting a self-transfer once. An incomplete amount excludes the wallet from this comparison. |

A blue outline identifies matching wallets. Direct counterparties are included by default. Clear **Include direct counterparties** to restrict movements to transfers between two matching wallets. Enable **Show wallets without matching activity** to include isolated matches. The filter carries through to the link’s evidence and chronological replay. Within the displayed edge types, **Show fewer edges** preserves connections, bridges, the selected node’s incident links and links carrying the five largest documented positive transfers for each asset in scope. Folded groups can represent several transfers. Open a link to read its individual proofs.

Open **Spectrum** and move either handle with the pointer or arrow keys. Both limits are inclusive. Matching links keep their color. Other links and their participants stay on the map in subdued gray and can still be inspected. The readout gives the matching count and measured values. The ≈ symbol marks an abbreviated value. Hover over the bound to read its exact value. Replay follows the matching links within the chosen period. **Show full spectrum** restores the original colors. Use **Lock scale** to compare periods with identical color thresholds. Values beyond its ends use the end colors and are flagged in the spectrum. Switching the measure or asset releases the lock and restores the full range.

Open **Period** to see recorded activity. When wallet volume is active, the histogram shows the history of the wallets that qualify in the selected window. Drag either handle or enter the two UTC timestamps. For longer histories, the 24-hour, 7-day and 30-day shortcuts end at the latest movement in the filtered evidence. Both endpoints are included. Link colors, amounts and the pair inspector use movements within that interval. Only participants in matching movements appear on the map. Use the clear button on **Period** to restore the full history, or **Clear both filters** to remove the amount and period together.

**Replay this view** plays the matching movements in chronological order. With **Total amount** selected, playback follows transfers of the chosen asset, including its token ID for an NFT. A wallet appears at its first visible activity. A verified account creation has its own label. **Proportional** timing preserves elapsed-time ratios. **Compact** timing shortens idle intervals and shows their duration. Pause to step through individual movements and open their evidence.

To start at a particular transaction, open its evidence or transaction node and choose **Replay from this transaction**, or use the play button on its journal row. In **Flows**, set **Start** to **Selected transaction** to use the current selection. A specific evidence record starts at that movement, even within a transaction with several events. A transaction node starts at its first visible movement. A bridge receipt also offers **Replay from bridge arrival**. Playback continues through later movements in the filtered view. **Return to start** pauses on the chosen movement.

Starting a replay pauses active collection for that case before the first movement. You can pause the player or examine a receipt while the map stays fixed. Collection resumes automatically when the last replay of the case finishes or closes, even if several tabs are open. A case that was already paused or waiting keeps its state. Exit replay to return to the live map.

If the browser quits unexpectedly, the console releases the pause about three minutes after it last heard from the player.

Arrowheads show the direction of recorded activity. A link with two opposing arrows carries activity in both directions. Click an empty part of the map to clear the selection and close its inspector. Dragging the map keeps the selection.

Use **Follow chronology** from a receipt to examine compatible earlier or later events. A Bitcoin spend references a particular `txid/vout`. With several inputs and outputs, a receipt alone may leave individual funding assignments ambiguous. Verified bridge links carry the source and destination transactions.

## Reconstruct an amount

Open **Scenarios** or start from an eligible transfer. **Follow an outgoing transfer** explores how its proceeds could split or move on. **Trace the origin of a payment** follows earlier credits that could have funded it. On Bitcoin, choose a specific output. The calculation takes its own evidence snapshot while case collection continues. From **Start from a known transaction**, paste the hash or signature, confirm the network, read the receipt and pick a movement. **Amount to trace** defaults to its net credit. Enter a smaller positive amount to investigate part of the transfer.

If the case contains only part of the transaction, the lookup checks the configured provider for its other movements. An **Incomplete receipt** notice identifies results limited to the evidence available.

For a payment of **500 TRX from A to B**, choose **Find what funded A** on the receipt. Origin tracing is the default in Scenarios. **By address and amount** lets you select sent or received transfers at any case address. Choose the asset and enter the amount. Exact net credits appear first, followed by transfers large enough to cover that amount. Select a reference transfer before starting the calculation.

Under **Direct funding**, 300 TRX from C plus 200 from D form one hypothesis. A separate payment of 500 from E forms another. Open a hypothesis to see its direct credits, then select **Expand one level** to inspect the receipts behind each contributor. If X and Y funded C with 180 and 120 TRX, their receipts explain C’s 300 TRX. The principal remains 500 TRX. **View variants** shows alternative explanations using the same direct credits. Selecting a revisited address on the map gives access to each movement there.

- **Whole credits** assigns each upstream credit in full. **Partial attribution** shows explanations using a fraction of a credit, such as 500 TRX from a payment of 800 TRX. An amount match is a hypothesis about fungible funds. The receipt documents the transfer and its amount.
- **Possible sources** and **Possible amounts by destination** show bounds across complete reconstructions. The minimum for one address and the maximum for another can come from different scenarios.
- **Complete this branch and recalculate** requests evidence for a particular gap. The original calculation remains available alongside the enriched version.

**Balance and branches** ranks hypotheses by how much principal they explain. Pin one as A and open another in the same reading to compare account balances, shared movements and the first differing receipt. Select a minimum or maximum under **Destinations** or **Possible sources** to open a hypothesis that achieves it. The evidence timeline opens receipts from the same version. JSON and CSV keep the observed and attributed amounts, fees and evidence identifiers.

Targeted research prioritizes gaps with supporting transfers and reserves turns for older branches. Calculations use local evidence by default. To authorize targeted research, select **Allow additional evidence collection** before launch and choose the number of hops, new receipts and seconds. The suggested allowance is four hops, 200 receipts and five minutes. A case can have up to two concurrent targeted receipt reads. Pause research independently of case collection, resume from its cursor, or grant another allowance after exhaustion. Earlier versions remain accessible from the history.

### Follow an asset conversion

The exchange must establish both transfer legs. On Ethereum, BNB Smart Chain and TRON the collector checks the emitting pool against the deployed V2 factory. On Solana it matches the Raydium CPMM instruction to its direct token transfers, mint and vault accounts. Native wrappers require a matched deposit or withdrawal. A missing leg, ambiguous order or documented custodial boundary appears in the evidence. [Uniswap V2 deployments](https://developers.uniswap.org/docs/protocols/v2/deployments) · [PancakeSwap V2 factory](https://developer.pancake.xyz/contracts/v2/addresses) · [SunSwap V2 factory](https://docs.sun.io/protocols/sunswap-v2/reference/contract/) · [Raydium CPMM instructions](https://github.com/raydium-io/raydium-docs-v1/blob/main/products/cpmm/instructions.mdx)

If 100 USDC is exchanged for 2 SOL, tracing all 100 USDC can account for the full documented net output. Tracing only 20 USDC leaves a possible share from 0 to 2 SOL. **Explore the upper bound** opens that conditional branch in SOL. Each asset has its own ledger. A documented one-to-one wrap preserves the selected fraction.

In **Scenarios**, choose **Find leads** to examine a page of local evidence for splits, consolidations, verified bridges or connections between starting points. Each lead lists its witnesses. **Examine the next nodes** continues the search. Select a lead, review the transfer and amount, then choose **Start reconstruction** to save a calculation. Older automatic calculations remain in the history. You can explicitly resume one that was paused during upgrade.

## Interpret collection status

**Exploration complete** means all reachable work finished within the case’s scope, sources and reference blocks. **Limit reached** records a configured stopping condition. **Partial coverage** records unavailable history, receipts or proofs. Open **Exploration → Coverage** to review the historical scope and reference blocks, locate an affected branch or recover a missing receipt. **Overview** gives the next provider retry time.

**Pause** preserves cursors. **Resume** continues a paused primary node. Use **Edit case limits** to change its budgets or stop addresses. To change direction, dates, assets or relationship types, choose **Create a point with a different scope** in **Coverage**. The new point belongs to the same project.

An empty completed point can be rechecked at its original reference block. To look for later transactions, select its starting address and choose **Investigation actions → Refresh this branch → Check for new activity**. The selected branch advances to a newer confirmed block within the point’s date range. You can include its known neighbors in the same check. [Backups, sharing and troubleshooting](operations.md)
