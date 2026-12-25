import { tronAddress } from '../../../packages/core/input.ts';
import { tronscanTag } from '../../../packages/core/account-profile.ts';
import { PendingReads } from '../reads.ts';
import { clean } from './account-reading.ts';
import { boundedURL, request, SourceError, type Data } from './base.ts';

export const tronscanOrigin = 'https://' + tronscanTag.source;

// https://docs.tronscan.org/en/api/account/account-tag
// Type 1 covers wallets and contracts. A successful response may omit
// publicTag, but a provider error or a truncated record must not erase a name.
export function publicTag(data: Data, address: string) {
  const invalid = () => new SourceError('Réponse de noms TRONSCAN illisible.');
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      data.error || data.Error || data.success === false || data.code != null) throw invalid();
  if (data.address != null) {
    let returned: string;
    try { returned = tronAddress(data.address); } catch { throw invalid(); }
    if (returned !== address) throw new SourceError('Adresse TRONSCAN incohérente.');
  }
  if (data.publicTag != null && typeof data.publicTag !== 'string') throw invalid();
  const value = clean(data.publicTag);
  if (value) return value;
  if (data.publicTag?.trim() || !['blueTag', 'greyTag', 'redTag'].every(k => typeof data[k] === 'string'))
    throw invalid();
  // Project membership, category and risk are not public names.
  return undefined;
}

export function tronscanNames(apiKey = process.env.TRONSCAN_API_KEY?.trim()) {
  const pending = new PendingReads();
  return (value: string) => {
    const address = tronAddress(value);
    return pending.get(address, async () => {
      const url = boundedURL(tronscanOrigin, 'api/account/tag', { address, type: 1 });
      try {
        const data = await request(url, {
          headers: apiKey ? { 'TRON-PRO-API-KEY': apiKey } : {},
          signal: AbortSignal.timeout(8000),
        });
        return publicTag(data, address);
      } catch (e) {
        if (e instanceof SourceError && (e.status === 401 || e.status === 403) && !e.retry)
          throw new SourceError('Accès TRONSCAN refusé. Vérifiez la clé TRONSCAN_API_KEY du collecteur.', 60000);
        if (e instanceof Error && e.name === 'TimeoutError')
          throw new SourceError('Délai de réponse de TRONSCAN dépassé.', 30000);
        throw e;
      }
    });
  };
}
