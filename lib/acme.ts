import fs from 'node:fs/promises';
import path from 'node:path';
import acme from 'acme-client';
import { createTxtRecord, deleteTxtRecord } from './cloudflare.ts';
import { ACME_CHALLENGE_DIR } from './nginx.ts';
import type { CreatedTxtRecord } from './cloudflare.ts';
import type { Logger } from 'bark-logger';
import type { Config } from './config.ts';
import type { ChallengeType } from './sites.ts';

/** A freshly issued certificate, ready to be saved to CERT_DIR */
export interface IssuedCertificate {
  privateKeyPem: string;
  certificateChainPem: string;
}

/** Where the ACME account key is stored (created on first use, reused afterwards) */
function accountKeyPath(config: Config): string {
  return path.join(config.CERT_DIR, 'acme-account.key');
}

/** Load the ACME account key, creating one on first run */
async function loadOrCreateAccountKey(config: Config): Promise<string> {
  const keyPath = accountKeyPath(config);

  try {
    return await fs.readFile(keyPath, 'utf8');
  }
  catch {
    const newKey = await acme.crypto.createPrivateKey();
    await fs.mkdir(config.CERT_DIR, { recursive: true, mode: 0o755 });
    await fs.writeFile(keyPath, newKey, { mode: 0o600 });
    return newKey.toString();
  }
}

/**
 * Request a new certificate for a domain from ZeroSSL.
 *
 * HTTP-01: the ACME server fetches http://<domain>/.well-known/acme-challenge/<token>,
 * which the local nginx serves from ACME_WEBROOT. The caller is responsible for
 * making sure nginx already has a server block for the domain that serves that
 * location (see buildChallengeOnlyConfig / buildSiteConfig in nginx.ts).
 *
 * DNS-01: a _acme-challenge TXT record is created in Cloudflare and removed
 * once verification finishes. Works for wildcard domains and for servers that
 * are not reachable from the internet.
 */
export async function requestCertificate(
  config: Config,
  log: Logger,
  certDomain: string,
  challengeType: ChallengeType,
): Promise<IssuedCertificate> {
  const accountKey = await loadOrCreateAccountKey(config);

  const client = new acme.Client({
    directoryUrl: config.ZEROSSL_ACME_URL,
    accountKey,
    externalAccountBinding: {
      kid: config.ZEROSSL_EAB_KID,
      hmacKey: config.ZEROSSL_EAB_HMAC_KEY,
    },
  });

  const [privateKey, csr] = await acme.crypto.createCsr({
    commonName: certDomain,
    altNames: [certDomain],
  });

  if (challengeType === 'HTTP-01') {
    // Make sure the folder nginx serves challenge files from exists
    await fs.mkdir(ACME_CHALLENGE_DIR, { recursive: true, mode: 0o755 });
  }

  // TXT records created during DNS-01, remembered so they can be deleted again
  const createdDnsRecords = new Map<string, CreatedTxtRecord>();

  const certificateChainPem = await client.auto({
    csr,
    email: config.ACME_EMAIL,
    termsOfServiceAgreed: true,
    challengePriority: [challengeType.toLowerCase()],

    challengeCreateFn: async (authz, challenge, keyAuthorization) => {
      if (challenge.type === 'http-01') {
        const challengeFile = path.join(ACME_CHALLENGE_DIR, challenge.token);
        await fs.writeFile(challengeFile, keyAuthorization, { mode: 0o644 });
        return;
      }

      if (challenge.type === 'dns-01') {
        // For "*.example.com" the authorization is for "example.com",
        // so the record lands at _acme-challenge.example.com either way
        const domain = authz.identifier.value;
        const recordName = `_acme-challenge.${domain}`;
        const record = await createTxtRecord(config, log, domain, recordName, keyAuthorization);
        createdDnsRecords.set(challenge.token, record);
        return;
      }

      log.error(`Unsupported challenge type: ${(challenge as { type: string }).type}`);
      throw new Error(`Unsupported challenge type: ${(challenge as { type: string }).type}`);
    },

    challengeRemoveFn: async (_authz, challenge) => {
      if (challenge.type === 'http-01') {
        const challengeFile = path.join(ACME_CHALLENGE_DIR, challenge.token);
        await fs.rm(challengeFile, { force: true });
        return;
      }

      if (challenge.type === 'dns-01') {
        const record = createdDnsRecords.get(challenge.token);

        if (record !== undefined) {
          await deleteTxtRecord(config, log, record);
        }
      }
    },
  });

  return {
    privateKeyPem: privateKey.toString(),
    certificateChainPem,
  };
}
