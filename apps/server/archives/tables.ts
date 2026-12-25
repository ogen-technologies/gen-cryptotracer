export type Table = {
  name: string;
  columns: string[];
  keys: string[];
  owner: 'run' | 'id' | 'version' | 'sim';
};
const table = (name: string, cols: string, keys: string, owner: Table['owner'] = 'run'): Table => ({
  name,
  columns: cols.split(' '),
  keys: keys.split(' '),
  owner,
});
// Explicit columns isolate one case and keep database-generated columns, credentials and leases out of transfers.
export const tables = [
  table(
    'runs',
    'id name root settings status created revision anchors anchor_at example reason used_ms active_since node_count event_count graph_revision structure_revision dispatch_turn priority_turn',
    'id',
    'id',
  ),
  table('superseded_proofs', 'run kind entity hash data', 'kind entity hash'),
  table('branch_actions', 'run id kind selection created', 'id'),
  table('branch_nodes', 'run node batch', 'node'),
  table('branch_saved', 'run batch kind rowkey payload', 'batch kind rowkey'),
  table('sim_lookup_receipts', 'run chain tx data anchor', 'chain tx'),
  table('nodes', 'run id chain value type label depth parent via map_order', 'id'),
  table('profile_snapshots', 'run node part observed data', 'node part'),
  table('profile_assets', 'run node id priority lookup data', 'node id'),
  table('exploration_seeds', 'run node vertex active', 'node'),
  table('exploration_requests', 'run node depth', 'node'),
  table('exploration_frontier', 'run node remaining', 'node'),
  table('branch_updates', 'run node requested started minutes neighbors due mode', 'node'),
  table('branch_coverage', 'run node stream scope head staged repair dirty', 'node stream'),
  table('branch_pending_choices', 'run node chain value type color minutes neighbors', 'node'),
  table('exploration_ranks', 'run node asset amount', 'node asset'),
  table('exploration_assets', 'run asset turn', 'asset'),
  table('exploration_checks', 'run node asset stamp proof turn', 'node asset'),
  table('exploration_signatures', 'run node asset direction fingerprint', 'node asset direction'),
  table('exploration_watch', 'run node origin asset', 'node origin asset'),
  table('events', 'run id a b kind asset amount ts height tx position payload', 'id'),
  table('receipts', 'run chain tx data', 'chain tx'),
  table('notes', 'run node body', 'node'),
  table('highlights', 'run node color', 'node'),
  table('node_tags', 'run node title foreground background lookup', 'node'),
  table(
    'jobs',
    'run id node task cursor initial depth state turn token wake attempt reason priority_root',
    'id',
  ),
  table('gaps', 'run job node reason', 'job reason'),
  table('pending_gap_checks', 'run job reason', 'job reason'),
  table('sim_versions', 'id run revision coverage frozen', 'id'),
  table('sim_events', 'version id payload', 'version id', 'version'),
  table('sim_receipts', 'version chain tx data', 'version chain tx', 'version'),
  table('sim_gaps', 'version node reason', 'version node reason', 'version'),
  table(
    'simulations',
    'id version identity seed title target prefix created status turn explored found issues error settings',
    'version id',
    'version',
  ),
  table('sim_investigations', 'run id receipts elapsed paused reason turn grants', 'id'),
  table('sim_tracks', 'run investigation branch latest level', 'investigation branch'),
  table(
    'sim_leads',
    'run investigation branch event sim result amount explained unresolved level created state',
    'investigation branch event',
  ),
  table('sim_work', 'id sim payload token wake', 'sim id', 'sim'),
  table('sim_results', 'sim id reading complete payload', 'sim id', 'sim'),
  table(
    'sim_examples',
    'sim reading family result complete hops split_count max_depth summary explained origin_key deep_amount',
    'sim reading family',
    'sim',
  ),
  table(
    'sim_ranges',
    'sim reading node payload minimum maximum seen min_result max_result',
    'sim reading node',
    'sim',
  ),
  table(
    'sim_enrichments',
    'sim event version derived chain node state cursor updated wake token attempt scanned added message',
    'sim event',
    'sim',
  ),
];
