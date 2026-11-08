import chalk from 'chalk';
import Glyph from './glyphs.ts';
import { input, select, confirm, Separator } from '@inquirer/prompts';
import { requestCertificate } from './acme.ts';
import { assertCloudflareConfigured } from './cloudflare.ts';
import {
  certificateCovers,
  daysUntilExpiry,
  deleteCertificateFiles,
  formatExpiryDate,
  hostnameMatchesCertName,
  isWildcardDomain,
  readStoredCertificate,
  saveCertificateFiles,
} from './certs.ts';
import {
  applySiteConfig,
  buildChallengeOnlyConfig,
  buildSiteConfig,
  reloadNginx,
  removeSiteConfig,
  siteConfigExists,
} from './nginx.ts';
import { saveSites } from './sites.ts';
import type { Logger } from 'bark-logger';
import type { Config } from './config.ts';
import type { ChallengeType, SiteRecord } from './sites.ts';

// Reasonable hostname check: lowercase labels separated by dots, at least two labels
const HOSTNAME_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/;

const step = (message: string) => console.log(`${chalk.magenta('-')} ${chalk.bold(message)}`);
const stepDone = (message: string) => console.log(`${chalk.green('✓')} ${message}`);
const stepSkip = (message: string) => console.log(`${chalk.gray('-')} ${message}`);

// For testing
const defaultSiteName = undefined;
const defaultCertDomain = undefined;
const defaultTargetHost = undefined;
const defaultTargetPort = undefined;

/* ------------------------------------------------------------------ */
/*  Add site                                                          */
/* ------------------------------------------------------------------ */

export async function addSite(config: Config, log: Logger, sites: SiteRecord[]): Promise<SiteRecord[]> {
  console.log(chalk.bold.yellow(`\n ${Glyph.Arrow} Add site\n`));

  const siteName = (await input({
    message: 'Site name (FQDN):',
    default: defaultSiteName,
    validate: (value) => {
      const name = value.trim().toLowerCase();

      if (!HOSTNAME_PATTERN.test(name)) {
        return 'Enter a fully-qualified domain name, e.g. app.example.com';
      }

      if (sites.some((site) => site.siteName === name)) {
        return `${name} is already registered`;
      }

      return true;
    },
  })).trim().toLowerCase();

  const certDomain = (await input({
    message: 'Domain for the certificate:',
    default: defaultCertDomain ?? siteName,
    validate: (value) => {
      const domain = value.trim().toLowerCase();
      const withoutWildcard = isWildcardDomain(domain) ? domain.slice(2) : domain;

      if (!HOSTNAME_PATTERN.test(withoutWildcard)) {
        return 'Enter a domain name, e.g. app.example.com or *.example.com';
      }

      if (!hostnameMatchesCertName(siteName, domain)) {
        return `A certificate for ${domain} would not cover ${siteName}`;
      }

      return true;
    },
  })).trim().toLowerCase();

  let challengeType: ChallengeType;

  if (isWildcardDomain(certDomain)) {
    // HTTP-01 can only prove ownership of a single exact hostname
    console.log(chalk.gray('  Wildcard certificates can only be verified with DNS-01 (Cloudflare).'));
    challengeType = 'DNS-01';
  }
  else {
    challengeType = await select<ChallengeType>({
      message: 'How should domain ownership be verified?',
      choices: [
        {
          name: 'DNS-01 — a TXT record is created in Cloudflare',
          value: 'DNS-01',
          description: 'Needs CLOUDFLARE_API_TOKEN in env.json; works for servers that are not publicly reachable',
        },
        {
          name: 'HTTP-01 — nginx answers a challenge on port 80',
          value: 'HTTP-01',
          description: 'The domain must resolve to this server and port 80 must be reachable from the internet',
        },
      ],
    });
  }

  const targetHost = (await input({
    message: 'Internal IP (or hostname) to forward to:',
    default: defaultTargetHost ?? '127.0.0.1',
    validate: (value) => {
      if (!/^[a-z0-9._-]+$/i.test(value.trim())) {
        return 'Enter an IPv4 address or hostname, e.g. 192.168.1.50';
      }

      return true;
    },
  })).trim();

  const targetPort = Number(await input({
    message: 'Internal port to forward to:',
    default: defaultTargetPort,
    validate: (value) => {
      const port = Number(value.trim());

      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return 'Enter a port number between 1 and 65535';
      }

      return true;
    },
  }));

  const targetUsesHttps = await select({
    message: 'Does the internal service use https?',
    default: targetPort === 443,
    choices: [
      { name: 'Yes', value: true },
      { name: 'No', value: false },
    ],
  });

  const newSite: SiteRecord = {
    siteName,
    certDomain,
    challengeType,
    targetHost,
    targetPort,
    targetUsesHttps,
    createdAt: new Date().toISOString(),
  };

  console.log('');
  log.info(`Adding new site: ${siteName}`);

  // Step 1: make sure a usable certificate exists (reuse or request a new one)
  await ensureCertificate(config, log, siteName, certDomain, challengeType);

  // Step 2: write the reverse-proxy config and reload nginx
  step('Writing nginx site config...');
  log.debug('[system] Writing nginx site config');

  await applySiteConfig(config, log, siteName, buildSiteConfig(config, newSite));
  stepDone('nginx configured and reloaded');
  log.debug('[system] nginx configured and reloaded');

  // Step 3: remember the site so future runs can validate and renew it
  const updatedSites = [...sites, newSite];
  await saveSites(config, updatedSites);
  stepDone(`Site registered — https://${siteName} now forwards to ${targetHost}:${targetPort}`);
  log.info(`Site registered — https://${siteName} now forwards to ${targetHost}:${targetPort}`);

  return updatedSites;
}

/**
 * Make sure a valid certificate for certDomain exists in CERT_DIR,
 * requesting a new one from ZeroSSL when needed.
 */
async function ensureCertificate(
  config: Config,
  log: Logger,
  siteName: string,
  certDomain: string,
  challengeType: ChallengeType,
): Promise<void> {
  const existing = await readStoredCertificate(config, certDomain);

  if (existing !== null && certificateCovers(existing, siteName) && daysUntilExpiry(existing) >= 0) {
    log.debug(`[${certDomain}] Found existing certificate`);
    stepSkip(`Found existing certificate for ${certDomain} — expires ${formatExpiryDate(existing)}`);
    return;
  }

  if (challengeType === 'DNS-01') {
    // Fail early with a clear message instead of midway through the ACME order
    assertCloudflareConfigured(config);
  }
  else {
    if (isWildcardDomain(certDomain)) {
      throw new Error(
        `Wildcard certificates like ${certDomain} cannot be verified with HTTP-01 — use DNS-01 instead.`
      );
    }

    // Make sure nginx can answer the HTTP-01 challenge for this domain.
    // If the site has no config yet, install a temporary http-only one.
    if (!(await siteConfigExists(config, certDomain))) {
      log.debug(`[${certDomain}] Preparing nginx to answer the ACME challenge...`);
      step('Preparing nginx to answer the ACME challenge...');
      await applySiteConfig(config, log, certDomain, buildChallengeOnlyConfig(certDomain));
    }
  }

  log.debug(`[${certDomain}] Requesting certificate from ZeroSSL via ${challengeType}`);
  step(`Requesting certificate for ${certDomain} from ZeroSSL via ${challengeType} (this can take a minute)...`);
  const issued = await requestCertificate(config, log, certDomain, challengeType);
  await saveCertificateFiles(config, certDomain, issued.privateKeyPem, issued.certificateChainPem);

  const info = await readStoredCertificate(config, certDomain);
  log.debug(`[${certDomain}] Certificate issued — expires ${info ? formatExpiryDate(info) : 'unknown'}`);
  stepDone(`Certificate issued — expires ${info ? formatExpiryDate(info) : 'unknown'}`);
}

/* ------------------------------------------------------------------ */
/*  Remove site                                                       */
/* ------------------------------------------------------------------ */

export async function removeSite(config: Config, log: Logger, sites: SiteRecord[]): Promise<SiteRecord[]> {
  if (sites.length === 0) {
    console.log(chalk.gray('\nThere are no sites to remove.'));
    return sites;
  }

  console.log(chalk.bold.yellow(`\n ${Glyph.Arrow} Remove site\n`));

  const siteName = await select<string | null>({
    message: 'Which site should be removed?',
    choices: [
      ...sites.map((site) => ({
        name: `${site.siteName} → ${site.targetHost}:${site.targetPort}`,
        value: site.siteName as string | null,
      })),
      new Separator(),
      { name: 'Cancel', value: null },
    ],
  });

  if (siteName === null) {
    return sites;
  }

  const site = sites.find((entry) => entry.siteName === siteName)!;

  const confirmed = await confirm({
    message: `Remove ${site.siteName}? (its certificate will be kept if still valid)`,
    default: false,
  });

  if (!confirmed) {
    return sites;
  }

  console.log('');
  log.info(`Removing site: ${site.siteName}`);

  // Remove the nginx config and reload
  if (await removeSiteConfig(config, site.siteName)) {
    stepDone('Removed nginx site config');
    log.debug(`[${site.siteName}] Site removed from nginx config`);

    try {
      await reloadNginx(log);
      stepDone('nginx reloaded');
    }
    catch (error) {
      console.log(chalk.yellow(`! Could not reload nginx: ${(error as Error).message}`));
    }
  }
  else {
    stepSkip('No nginx config found for this site');
    log.debug(`[${site.siteName}] No nginx config found for this site`);
  }

  // Forget the site
  const updatedSites = sites.filter((entry) => entry.siteName !== site.siteName);
  await saveSites(config, updatedSites);
  stepDone('Removed from the sites registry');
  log.debug(`[${site.siteName}] Site removed from sites registry`);

  // Clean up the certificate, but only when it is expired AND no other site uses it
  const stillInUse = updatedSites.some((entry) => entry.certDomain === site.certDomain);

  if (stillInUse) {
    stepSkip(`Keeping certificate for ${site.certDomain} (still in use)`);
    log.debug(`[${site.siteName}] Keeping certificate for ${site.certDomain} (still in use)`);
    log.info(`Site removed: ${site.siteName}`);
    return updatedSites;
  }

  const certificate = await readStoredCertificate(config, site.certDomain);

  if (certificate === null) {
    log.info(`Site removed: ${site.siteName}`);
    return updatedSites;
  }

  if (daysUntilExpiry(certificate) < 0) {
    await deleteCertificateFiles(config, site.certDomain);
    stepDone(`Deleted expired certificate for ${site.certDomain}`);
    log.warn(`Deleted expired certificate for ${site.certDomain}`);
  }
  else {
    stepSkip(`Keeping certificate for ${site.certDomain} (valid until ${formatExpiryDate(certificate)})`);
    log.warn(`Keeping certificate for ${site.certDomain} (valid until ${formatExpiryDate(certificate)})`);
  }

  log.info(`Site removed: ${site.siteName}`);

  return updatedSites;
}

/* ------------------------------------------------------------------ */
/*  Renewal check                                                     */
/* ------------------------------------------------------------------ */

/**
 * Check every registered site's certificate and renew the ones that are
 * missing, expired, or within RENEW_BEFORE_DAYS of expiring.
 * Returns the number of certificates that could not be brought up to date.
 */
export async function runRenewalCheck(config: Config, log: Logger, sites: SiteRecord[]): Promise<number> {
  console.log(chalk.bold.yellow(`\n ${Glyph.Arrow} Renewal check:`));
  log.debug('Starting renewal check');

  if (sites.length === 0) {
    console.log(chalk.gray('  (no sites registered yet)'));
    return 0;
  }

  // Several sites can share one certificate (e.g. a wildcard), so group by cert domain
  const sitesByCertDomain = new Map<string, SiteRecord[]>();

  for (const site of sites) {
    const group = sitesByCertDomain.get(site.certDomain) ?? [];
    group.push(site);
    sitesByCertDomain.set(site.certDomain, group);
  }

  let failureCount = 0;

  for (const [certDomain, sitesUsingCert] of sitesByCertDomain) {
    const certificate = await readStoredCertificate(config, certDomain);
    const days = certificate === null ? null : daysUntilExpiry(certificate);

    // Healthy and not due yet — nothing to do
    if (certificate !== null && days !== null && days > config.RENEW_BEFORE_DAYS) {
      log.info(`[${certDomain}] Renewal check: OK - Expires in ${days} days`);
      console.log(` ${chalk.green(Glyph.Bullet)} ${certDomain} — ok, expires ${formatExpiryDate(certificate)} (${days} days)`);
      continue;
    }

    const reason = certificate === null ? 'No certificate found'
      : days !== null && days < 0 ? `Expired ${formatExpiryDate(certificate)}`
      : `Expires in ${days} days`;

    // A wildcard cert can only be verified with DNS-01; otherwise every site in
    // the group is the same single hostname, so the first record's choice applies
    const challengeType: ChallengeType = isWildcardDomain(certDomain)
      ? 'DNS-01'
      : sitesUsingCert[0].challengeType;

    log.info(`[${certDomain}] Renewal check: ${reason}, renewing via ${challengeType}...`);
    console.log(` ${chalk.yellow(Glyph.Bullet)} ${certDomain} — ${reason}, renewing via ${challengeType}...`);

    try {
      if (challengeType === 'DNS-01') {
        assertCloudflareConfigured(config);
      }
      else if (!(await siteConfigExists(config, certDomain))) {
        // Make sure nginx can answer the HTTP-01 challenge for this domain
        await applySiteConfig(config, log, certDomain, buildChallengeOnlyConfig(certDomain));
      }

      const issued = await requestCertificate(config, log, certDomain, challengeType);
      await saveCertificateFiles(config, certDomain, issued.privateKeyPem, issued.certificateChainPem);

      // Rewrite the config for every site using this certificate and reload
      // nginx so it picks up the new files (this also repairs missing configs)
      for (const site of sitesUsingCert) {
        await applySiteConfig(config, log, site.siteName, buildSiteConfig(config, site));
      }

      const renewed = await readStoredCertificate(config, certDomain);
      log.info(`[${certDomain}] Renewal complete - Now expires ${renewed ? formatExpiryDate(renewed) : 'unknown'}`);
      console.log(` ${chalk.green(Glyph.Bullet)} ${certDomain} — renewed, now expires ${renewed ? formatExpiryDate(renewed) : 'unknown'}`);
    }
    catch (error) {
      log.error(`[${certDomain}] Renewal failed: ${(error as Error).message}`);
      console.log(` ${chalk.red(Glyph.Bullet)} ${certDomain} — renewal failed: ${(error as Error).message}`);
      failureCount += 1;
    }
  }

  log.debug(`Renewal check complete (${failureCount})`);
  return failureCount;
}
