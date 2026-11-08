import type { Logger } from 'bark-logger';
import type { Config } from './config.ts';

/**
 * Minimal Cloudflare DNS client used for DNS-01 ACME challenges.
 * Only needs two operations: create a TXT record and delete it again.
 * Uses Node's built-in fetch, so no extra dependencies are required.
 */

const API_BASE = 'https://api.cloudflare.com/client/v4';

/** Handle to a TXT record we created, so it can be deleted afterwards */
export interface CreatedTxtRecord {
  zoneId: string;
  recordId: string;
}

/** Throw a clear error when DNS-01 is requested but no Cloudflare token is configured */
export function assertCloudflareConfigured(config: Config): void {
  if (config.CLOUDFLARE_API_TOKEN === '') {
    throw new Error(
      'DNS-01 verification needs a Cloudflare API token. '
      + 'Set "CLOUDFLARE_API_TOKEN" in env.json to a token with DNS edit access to the zone.'
    );
  }
}

/**
 * Candidate zone names for a domain, most specific first.
 * "app.internal.example.com" → ["app.internal.example.com", "internal.example.com", "example.com"]
 */
export function zoneCandidates(domain: string): string[] {
  const labels = domain.split('.');
  const candidates: string[] = [];

  for (let start = 0; start <= labels.length - 2; start++) {
    candidates.push(labels.slice(start).join('.'));
  }

  return candidates;
}

/** Find the Cloudflare zone that a domain belongs to */
export async function findZoneId(config: Config, log: Logger, domain: string): Promise<string> {
  for (const candidate of zoneCandidates(domain)) {
    const zones = await apiRequest(config, log, 'GET', `/zones?name=${candidate}&status=active`);

    if (Array.isArray(zones) && zones.length > 0) {
      return zones[0].id;
    }
  }

  log.error(`No Cloudflare zone found for ${domain} — check that the API token has access to this zone.`);
  throw new Error(`No Cloudflare zone found for ${domain} — check that the API token has access to this zone.`);
}

/** Create a TXT record (used for the _acme-challenge record during DNS-01 verification) */
export async function createTxtRecord(
  config: Config,
  log: Logger,
  domain: string,
  recordName: string,
  content: string,
): Promise<CreatedTxtRecord> {
  const zoneId = await findZoneId(config, log, domain);

  const record = await apiRequest(config, log, 'POST', `/zones/${zoneId}/dns_records`, {
    type: 'TXT',
    name: recordName,
    content,
    ttl: 120,
    comment: 'ACME DNS-01 challenge (created by proxio)',
  });

  return { zoneId, recordId: record.id };
}

/** Delete a TXT record that was created for a DNS-01 challenge */
export async function deleteTxtRecord(config: Config, log: Logger, record: CreatedTxtRecord): Promise<void> {
  await apiRequest(config, log, 'DELETE', `/zones/${record.zoneId}/dns_records/${record.recordId}`);
}

/** Call the Cloudflare API and unwrap its standard response envelope */
async function apiRequest(config: Config, log: Logger, method: string, path: string, body?: object) {
  assertCloudflareConfigured(config);

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      'Authorization': `Bearer ${config.CLOUDFLARE_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const payload = await response.json().catch(() => null) as {
    success?: boolean;
    result?: unknown;
    errors?: { message: string }[];
  } | null;

  if (!response.ok || payload?.success !== true) {
    const details = payload?.errors?.map((error) => error.message).join('; ')
      || `HTTP ${response.status}`;
    log.error(`Cloudflare API error (${method} ${path}): ${details}`);
    throw new Error(`Cloudflare API error (${method} ${path}): ${details}`);
  }

  return payload.result as any;
}
