import fs from 'node:fs/promises';
import path from 'node:path';
import { Levels } from 'bark-logger';

/** Shape of the env.json file that lives in the project root (copy env.example.json to get started). */
export interface Config {
  /** Log level for this instance of the app */
  LOG_LEVEL: number;
  /** Directory in which log files will be written */
  LOG_DIR: string;
  /** JSON file where proxio keeps its list of registered sites */
  PROXY_SITES_FILE: string;
  /** Directory that nginx loads site configs from */
  NGINX_SITES_DIR: string;
  /** Directory where proxio stores certificates and private keys */
  CERT_DIR: string;
  /** Renew a certificate once it has fewer than this many days left */
  RENEW_BEFORE_DAYS: number;
  /** Email address to attach to the ACME account */
  ACME_EMAIL: string;
  /** ACME directory URL for ZeroSSL */
  ZEROSSL_ACME_URL: string;
  /** "EAB KID" from the ZeroSSL dashboard (Developer section) */
  ZEROSSL_EAB_KID: string;
  /** "EAB HMAC Key" from the ZeroSSL dashboard (Developer section) */
  ZEROSSL_EAB_HMAC_KEY: string;
  /**
   * Cloudflare API token with DNS edit access to your zones.
   * Optional — only needed for sites that use DNS-01 verification.
   */
  CLOUDFLARE_API_TOKEN: string;
}

const projectRoot = path.resolve(import.meta.dirname, '..');

/** Full path to the environment file this app reads its settings from */
export const envFilePath = path.join(projectRoot, 'env.json');

/** Read env.json from the project root and make sure every setting is present and sane */
export async function loadConfig(): Promise<Config> {
  let rawText: string;

  try {
    rawText = await fs.readFile(envFilePath, 'utf8');
  }
  catch {
    throw new Error(
      `Missing environment file: ${envFilePath}\n`
      + 'Copy env.example.json to env.json and fill in your ZeroSSL account details.'
    );
  }

  let parsed: Record<string, unknown>;

  try {
    parsed = JSON.parse(rawText);
  }
  catch {
    throw new Error(`Environment file is not valid JSON: ${envFilePath}`);
  }

  return {
    LOG_LEVEL: requireLevel(parsed, 'LOG_LEVEL'),
    LOG_DIR: requireString(parsed, 'LOG_DIR'),
    PROXY_SITES_FILE: requireString(parsed, 'PROXY_SITES_FILE'),
    NGINX_SITES_DIR: requireString(parsed, 'NGINX_SITES_DIR'),
    CERT_DIR: requireString(parsed, 'CERT_DIR'),
    RENEW_BEFORE_DAYS: requirePositiveNumber(parsed, 'RENEW_BEFORE_DAYS'),
    ACME_EMAIL: requireString(parsed, 'ACME_EMAIL'),
    ZEROSSL_ACME_URL: requireString(parsed, 'ZEROSSL_ACME_URL'),
    ZEROSSL_EAB_KID: requireString(parsed, 'ZEROSSL_EAB_KID'),
    ZEROSSL_EAB_HMAC_KEY: requireString(parsed, 'ZEROSSL_EAB_HMAC_KEY'),
    CLOUDFLARE_API_TOKEN: optionalString(parsed, 'CLOUDFLARE_API_TOKEN'),
  };
}

/** Pull a required, non-empty string setting out of the parsed env file */
function requireString(parsed: Record<string, unknown>, key: string): string {
  const value = parsed[key];

  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Environment file is missing a value for "${key}" (${envFilePath})`);
  }

  return value.trim();
}

/** Pull an optional string setting out of the parsed env file (empty string when absent) */
function optionalString(parsed: Record<string, unknown>, key: string): string {
  const value = parsed[key];

  if (value === undefined || value === null) {
    return '';
  }

  if (typeof value !== 'string') {
    throw new Error(`Environment file has a non-string value for "${key}" (${envFilePath})`);
  }

  return value.trim();
}

/** Pull a required positive number setting out of the parsed env file */
function requirePositiveNumber(parsed: Record<string, unknown>, key: string): number {
  const value = parsed[key];

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Environment file needs a positive number for "${key}" (${envFilePath})`);
  }

  return value;
}

/** Pull a required log level (number) out of the parsed env file */
function requireLevel(parsed: Record<string, unknown>, key: string): number {
  const value = requireString(parsed, key);

  if (!Object.hasOwn(Levels, value)) {
    throw new Error(`Invalid log level: "${value}"`);
  }

  const level = Levels[value as keyof typeof Levels];
  if (typeof level !== 'number') {
    throw new Error(`Invalid log level: "${value}"`);
  }

  return level;
}