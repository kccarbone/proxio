import chalk from 'chalk';
import Glyph from './glyphs.ts';
import {
  certificateCovers,
  daysUntilExpiry,
  formatExpiryDate,
  readStoredCertificate,
} from './certs.ts';
import { isNginxRunning, siteConfigExists } from './nginx.ts';
import type { Config } from './config.ts';
import type { SiteRecord } from './sites.ts';

/** Health summary for one registered site */
export interface SiteStatus {
  /** ok = green, renewDue = yellow, problem = red */
  level: 'ok' | 'renewDue' | 'problem';
  /** Short status text: "ok", "renewal due", or a list of problems */
  summary: string;
  /** Certificate expiry, e.g. "2026-11-13 (89 days)", or "—" when there is no certificate */
  expires: string;
}

/** Work out whether a site is fully healthy (valid cert + nginx config in place) */
export async function getSiteStatus(config: Config, site: SiteRecord): Promise<SiteStatus> {
  const problems: string[] = [];

  if (!(await siteConfigExists(config, site.siteName))) {
    problems.push('nginx config missing');
  }

  const certificate = await readStoredCertificate(config, site.certDomain);
  let expires = '—';
  let days: number | null = null;

  if (certificate === null) {
    problems.push('certificate missing');
  }
  else {
    days = daysUntilExpiry(certificate);
    expires = `${formatExpiryDate(certificate)} (${days < 0 ? 'expired' : `${days} days`})`;

    if (!certificateCovers(certificate, site.siteName)) {
      problems.push(`certificate does not cover ${site.siteName}`);
    }
    else if (days < 0) {
      problems.push('certificate expired');
    }
  }

  if (problems.length > 0) {
    return { level: 'problem', summary: problems.join(', '), expires };
  }

  if (days !== null && days <= config.RENEW_BEFORE_DAYS) {
    return { level: 'renewDue', summary: 'renewal due', expires };
  }

  return { level: 'ok', summary: 'ok', expires };
}

/** Print some relevant system info */
export async function printSystemStatus() {
  const nginxRunning = await isNginxRunning();

  if (nginxRunning) {
    console.log(` ${chalk.green(Glyph.Bullet)} nginx is running`);
  }
  else {
    console.log(` ${chalk.red(Glyph.Bullet)} nginx is NOT running — start it with: systemctl start nginx`);
    console.log(chalk.gray('   (certificate requests and config reloads will fail until it is)'));
  }
}

/** Print the registered sites as an aligned table with a colored health indicator per row */
export async function printSiteList(config: Config, sites: SiteRecord[]): Promise<void> {
  if (sites.length === 0) {
    console.log(chalk.gray('  (no sites registered yet)'));
    return;
  }

  // Gather every row's plain-text cells first so column widths can be measured.
  // Colors are applied at print time — ANSI codes would throw off the padding.
  const rows: { level: SiteStatus['level']; cells: string[] }[] = [];

  for (const site of sites) {
    const status = await getSiteStatus(config, site);
    const targetScheme = site.targetUsesHttps ? 'https' : 'http';
    const target = `${targetScheme}://${site.targetHost}:${site.targetPort}`;
    const certLabel = site.challengeType === 'DNS-01' ? `${site.certDomain} (DNS)` : site.certDomain;

    rows.push({
      level: status.level,
      cells: [site.siteName, target, certLabel, status.expires, status.summary],
    });
  }

  const headers = ['SITE', 'TARGET', 'CERTIFICATE', 'EXPIRES', 'STATUS'];

  const widths = headers.map((header, column) => {
    const cellWidths = rows.map((row) => row.cells[column].length);
    return Math.max(header.length, ...cellWidths);
  });

  // Header row ("   " lines up with bullet icon on the data rows)
  const headerLine = headers.map((header, column) => (
    chalk.bgWhite.black(header.padEnd(widths[column] + 1))
  )).join(' ');
  console.log(`   ${headerLine}`);

  for (const row of rows) {
    const indicator =
      row.level === 'ok' ? chalk.green(Glyph.Bullet)
      : row.level === 'renewDue' ? chalk.yellow(Glyph.Bullet)
      : chalk.red(Glyph.Bullet);

    // Pad every column except the last, so lines don't carry trailing spaces
    const padded = row.cells.map((cell, column) => (
      column === row.cells.length - 1 ? cell : cell.padEnd(widths[column])
    ));

    const summaryColor =
      row.level === 'ok' ? chalk.green
      : row.level === 'renewDue' ? chalk.yellow
      : chalk.red;

    const line = [
      chalk.bold(padded[0]),        // site name
      padded[1],                    // target
      chalk.gray(padded[2]),        // certificate
      chalk.gray(padded[3]),        // expires
      summaryColor(padded[4]),      // status
    ].join('  ');

    console.log(` ${indicator} ${line}`);
  }
}
