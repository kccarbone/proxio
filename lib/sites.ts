import fs from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from 'bark-logger';
import type { Config } from './config.ts';

/**
 * How ownership of a domain is proven to the ACME server.
 * HTTP-01: nginx answers a challenge request on port 80 (domain must resolve to this server)
 * DNS-01:  a TXT record is created in Cloudflare (works for wildcards and non-public servers)
 */
export type ChallengeType = 'HTTP-01' | 'DNS-01';

/** One registered site, as stored in PROXY_SITES_FILE */
export interface SiteRecord {
  /** Public hostname (FQDN) that nginx answers for, e.g. "app.example.com" */
  siteName: string;
  /** Domain on the certificate — usually the same as siteName, or a wildcard like "*.example.com" */
  certDomain: string;
  /** How certificate issuance/renewal proves ownership of certDomain */
  challengeType: ChallengeType;
  /** Internal IP or hostname that traffic is forwarded to */
  targetHost: string;
  /** Internal port that traffic is forwarded to */
  targetPort: number;
  /** Whether the internal service expects https (proxio will skip certificate verification for it) */
  targetUsesHttps: boolean;
  /** When this site was registered (ISO timestamp) */
  createdAt: string;
}

/** Read the list of registered sites, creating an empty file on first run */
export async function loadSites(config: Config, log: Logger): Promise<SiteRecord[]> {
  let rawText: string;

  try {
    rawText = await fs.readFile(config.PROXY_SITES_FILE, 'utf8');
  }
  catch {
    // First run — create the file (and its folder) with an empty list
    await fs.mkdir(path.dirname(config.PROXY_SITES_FILE), { recursive: true });
    await saveSites(config, []);
    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(rawText);
  }
  catch {
    log.error(`Sites file is not valid JSON: ${config.PROXY_SITES_FILE}`);
    throw new Error(`Sites file is not valid JSON: ${config.PROXY_SITES_FILE}`);
  }

  if (!Array.isArray(parsed)) {
    log.error(`Sites file should contain a JSON array: ${config.PROXY_SITES_FILE}`);
    throw new Error(`Sites file should contain a JSON array: ${config.PROXY_SITES_FILE}`);
  }

  for (const entry of parsed) {
    if (typeof entry?.siteName !== 'string' || typeof entry?.certDomain !== 'string') {
      log.error(`Sites file has a malformed entry: ${config.PROXY_SITES_FILE}`);
      throw new Error(`Sites file has a malformed entry: ${config.PROXY_SITES_FILE}`);
    }

    // Entries written before DNS-01 support have no challenge type — they used HTTP-01
    if (entry.challengeType === undefined) {
      entry.challengeType = 'HTTP-01';
    }

    if (entry.challengeType !== 'HTTP-01' && entry.challengeType !== 'DNS-01') {
      log.error(`Sites file entry for "${entry.siteName}" has an unknown challengeType "${entry.challengeType}" — expected "HTTP-01" or "DNS-01" (${config.PROXY_SITES_FILE})`);
      throw new Error(`Sites file entry for "${entry.siteName}" has an unknown challengeType "${entry.challengeType}" — expected "HTTP-01" or "DNS-01" (${config.PROXY_SITES_FILE})`);
    }
  }

  return parsed as SiteRecord[];
}

/** Write the full list of registered sites back to disk */
export async function saveSites(config: Config, sites: SiteRecord[]): Promise<void> {
  const json = JSON.stringify(sites, null, 2);
  await fs.writeFile(config.PROXY_SITES_FILE, `${json}\n`, 'utf8');
}
