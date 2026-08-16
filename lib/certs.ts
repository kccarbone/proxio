import fs from 'node:fs/promises';
import path from 'node:path';
import acme from 'acme-client';
import type { CertificateInfo } from 'acme-client';
import type { Config } from './config.ts';

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/** True when the domain is a wildcard, e.g. "*.example.com" */
export function isWildcardDomain(domain: string): boolean {
  return domain.startsWith('*.');
}

/**
 * Folder name used to store a certificate on disk.
 * "*" is not filesystem-friendly, so "*.example.com" becomes "_wildcard.example.com".
 */
export function certFolderName(certDomain: string): string {
  if (isWildcardDomain(certDomain)) {
    return `_wildcard.${certDomain.slice(2)}`;
  }

  return certDomain;
}

/** Where the certificate files for a domain live inside CERT_DIR */
export function getCertPaths(config: Config, certDomain: string) {
  const folder = path.join(config.CERT_DIR, certFolderName(certDomain));

  return {
    folder,
    certificateFile: path.join(folder, 'fullchain.pem'),
    privateKeyFile: path.join(folder, 'privkey.pem'),
  };
}

/**
 * Read and parse the stored certificate for a domain.
 * Returns null when there is no certificate (or the file is unreadable/corrupt).
 */
export async function readStoredCertificate(config: Config, certDomain: string): Promise<CertificateInfo | null> {
  const paths = getCertPaths(config, certDomain);

  try {
    const certificatePem = await fs.readFile(paths.certificateFile, 'utf8');
    return acme.crypto.readCertificateInfo(certificatePem);
  }
  catch {
    return null;
  }
}

/** Save a freshly issued certificate + private key, replacing any previous files */
export async function saveCertificateFiles(
  config: Config,
  certDomain: string,
  privateKeyPem: string,
  certificateChainPem: string,
): Promise<void> {
  const paths = getCertPaths(config, certDomain);

  await fs.mkdir(paths.folder, { recursive: true, mode: 0o755 });
  await fs.writeFile(paths.privateKeyFile, privateKeyPem, { mode: 0o600 });
  await fs.writeFile(paths.certificateFile, certificateChainPem, { mode: 0o644 });
}

/** Delete the stored certificate files for a domain */
export async function deleteCertificateFiles(config: Config, certDomain: string): Promise<void> {
  const paths = getCertPaths(config, certDomain);
  await fs.rm(paths.folder, { recursive: true, force: true });
}

/**
 * True when a hostname is covered by a certificate name.
 * A wildcard like "*.example.com" covers "app.example.com",
 * but not "example.com" and not "a.b.example.com" (single label only).
 */
export function hostnameMatchesCertName(hostname: string, certName: string): boolean {
  if (certName === hostname) {
    return true;
  }

  if (isWildcardDomain(certName)) {
    const baseDomain = certName.slice(2);
    const suffix = `.${baseDomain}`;

    if (!hostname.endsWith(suffix)) {
      return false;
    }

    const firstLabel = hostname.slice(0, hostname.length - suffix.length);
    return firstLabel.length > 0 && !firstLabel.includes('.');
  }

  return false;
}

/** True when the certificate covers the given hostname (common name or any alt name) */
export function certificateCovers(info: CertificateInfo, hostname: string): boolean {
  const names = [info.domains.commonName, ...info.domains.altNames];
  return names.some((name) => hostnameMatchesCertName(hostname, name));
}

/** Whole days until the certificate expires (negative when already expired) */
export function daysUntilExpiry(info: CertificateInfo): number {
  const remaining = info.notAfter.getTime() - Date.now();
  return Math.floor(remaining / MILLISECONDS_PER_DAY);
}

/** Expiry date formatted for display, e.g. "2026-11-13" */
export function formatExpiryDate(info: CertificateInfo): string {
  return info.notAfter.toISOString().slice(0, 10);
}
