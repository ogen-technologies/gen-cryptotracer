import { suggestions } from './suggestions.ts';
import { lookupTransaction } from './lookup.ts';
import { researchProgress, controlResearch } from './research.ts';
import { sharedStreams } from '../streams.ts';
import { scenarioRecord, scenarioCsv } from './report.ts';
import type { FastifyInstance } from 'fastify';
import type { Reading } from '../../../packages/core/simulation.ts';
import type { Chain } from '../../../packages/core/model.ts';
import type { Store } from '../db.ts';
import { seedChoices, type SeedQuery } from './seeds.ts';
import { getRun } from '../store.ts';
import {
  archived,
  controlSimulation,
  fail,
  listSimulations,
  simulation,
  start,
  type Start,
} from './repository.ts';
import { caseScenario, listEnrichments, readSimulationPage, rangeWitness } from './reads.ts';
import { controlEnrichment, requestEnrichment } from './enrichment-store.ts';

type Params = { id: string; sim: string; result: string; action: string; format: string };
type Route = {
  Params: Params;
  Querystring: SeedQuery & {
    reading?: Reading;
    direction?: string;
    offset?: string;
    rangeOffset?: string;
    fragmented?: string;
    view?: string;
    family?: string;
    event?: string;
    node?: string;
    bound?: string;
    before?: string;
    cursor?: string;
  };
};
function offset(v?: string) {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n) || n < 0) throw fail(400, 'Pagination invalide.');
  return n;
}
export function simulationRoutes(api: FastifyInstance, db: Store, base: string) {
  const path = base + '/simulations',
    one = path + '/:sim';
  api.addHook('preHandler', async (req) => {
    if (req.method === 'POST' && req.routeOptions.url?.startsWith(path)) {
      const { id } = req.params as Params;
      if ((await db.rows('SELECT 1 FROM runs WHERE id=$1 AND example=1', [id])).length)
        throw fail(409, 'Ce dossier de démonstration est figé.');
    }
  });
  api.get<Route>(path + '/suggestions', (req) =>
    suggestions(db, req.params.id, offset(req.query.cursor)),
  );
  api.get<Route>(path + '/seeds', async (req) => {
    const run = await getRun(db, req.params.id, false);
    if (!run) throw fail(404, 'Dossier introuvable.');
    return seedChoices(db, run, req.query);
  });
  api.post<Route & { Body: { chain: Chain; tx: string } }>(path + '/lookup', (req) =>
    lookupTransaction(db, req.params.id, req.body?.chain, req.body?.tx),
  );
  api.post<Route>(one + '/research/:action', (req) =>
    controlResearch(db, req.params.id, req.params.sim, req.params.action),
  );
  api.get<Route>(one + '/witness', (req) =>
    db.snapshot((q) =>
      rangeWitness(
        q,
        req.params.id,
        req.params.sim,
        req.query.reading === 'partial' ? 'partial' : 'whole',
        req.query.node ?? '',
        req.query.bound ?? '',
      ),
    ),
  );
  api.get<Route>(path, (req) => listSimulations(db, req.params.id));
  api.post<Route & { Body: Start }>(path, async (req, reply) =>
    reply.code(202).send(await start(db, req.params.id, req.body)),
  );
  api.get<Route>(one, (req) =>
    db.snapshot((q) =>
      readSimulationPage(
        q,
        req.params.id,
        req.params.sim,
        req.query.reading === 'partial' ? 'partial' : 'whole',
        offset(req.query.offset),
        offset(req.query.rangeOffset),
        req.query.fragmented === '1',
        req.query.view,
        req.query.family,
      ),
    ),
  );
  api.post<Route>(one + '/actions/:action', (req) =>
    controlSimulation(db, req.params.id, req.params.sim, req.params.action),
  );
  api.get<Route>(one + '/enrichments', (req) => listEnrichments(db, req.params.id, req.params.sim));
  api.post<Route & { Body: { event: string } }>(one + '/enrichments/actions/:action', (req) =>
    controlEnrichment(db, req.params.id, req.params.sim, req.body?.event, req.params.action),
  );
  api.post<Route & { Body: { event: string } }>(
    one + '/results/:result/enrich',
    async (req, reply) =>
      reply
        .code(202)
        .send(
          await requestEnrichment(
            db,
            req.params.id,
            req.params.sim,
            req.params.result,
            req.body?.event,
          ),
        ),
  );
  api.get<Route>(one + '/results/:result', (req) =>
    caseScenario(db, req.params.id, req.params.sim, req.params.result),
  );
  api.get<Route>(one + '/proof', async (req) =>
    archived(
      db,
      (await simulation(db, req.params.id, req.params.sim)).version,
      req.query.event ?? '',
    ),
  );
  const updates = sharedStreams(api, 600);
  api.get<Route>(one + '/stream', (req, reply) =>
    updates(req.params.id + '/' + req.params.sim, reply, async () => {
      const s = await simulation(db, req.params.id, req.params.sim);
      const progress = await researchProgress(db, req.params.id, s);
      const tickets =
        s.research || s.direction === 'backward'
          ? await listEnrichments(db, req.params.id, s.id)
          : [];
      return {
        key: JSON.stringify([s.status, s.explored, s.found, s.error, progress, tickets]),
        data: { status: s.status, explored: s.explored, found: s.found },
      };
    }),
  );
  api.get<Route>(one + '/results/:result/export/:format', async (req, reply) => {
    const { id, sim, result, format } = req.params;
    if (!['csv', 'json'].includes(format)) throw fail(400, 'Format inconnu.');
    const record = await scenarioRecord(db, id, sim, result);
    reply.header(
      'content-disposition',
      'attachment; filename="scenario-' + result + '.' + format + '"',
    );
    if (format === 'json') return record;
    return reply.type('text/csv; charset=utf-8').send(scenarioCsv(record));
  });
}
