## Proxio

A simple CLI for managing reverse-proxy sites on a local debian server — it writes
nginx configs, gets free SSL certificates from ZeroSSL, and keeps them renewed.

### Requirements

- Debian (or similar) with `nginx` installed and running
- Node.js 22.18 or newer (the app runs its TypeScript directly, no build step)
- A user with sudo privileges (proxio re-runs itself under `sudo` automatically)
- A free [ZeroSSL](https://zerossl.com) account — grab the **EAB KID** and **EAB HMAC Key**
  from the Developer section of the dashboard

### Setup

```bash
git clone https://github.com/kccarbone/proxio.git && cd proxio && ./install.sh
```

The installer sets up nginx and node if they're missing, installs the project's
dependencies, walks through creating `env.json`, and adds a `proxio` alias to
your `~/.bash_profile`. It's safe to re-run at any time.

Prefer to do it by hand? Run `npm install`, copy `env.example.json` to
`env.json`, and fill in the values:

| Setting | Description |
| --- | --- |
| `LOG_LEVEL` | Log level for this instance of the app |
| `LOG_DIR` | Directory in which log files will be written |
| `PROXY_SITES_FILE` | Where proxio keeps its registry of sites |
| `NGINX_SITES_DIR` | Directory nginx loads site configs from |
| `CERT_DIR` | Where certificates and keys are stored |
| `ACME_EMAIL` | Email address to attach to the ACME account |
| `RENEW_BEFORE_DAYS` | Renew certificates with fewer than this many days left |
| `ZEROSSL_ACME_URL` | ZeroSSL's ACME directory URL (leave the default) |
| `ZEROSSL_EAB_KID` | EAB KID from the ZeroSSL dashboard |
| `ZEROSSL_EAB_HMAC_KEY` | EAB HMAC Key from the ZeroSSL dashboard |
| `CLOUDFLARE_API_TOKEN` | *Optional* — Cloudflare API token with DNS edit access, only needed for sites that use DNS-01 verification |

### Usage

```bash
npm start
```

This shows the status of every registered site (green = valid certificate and
nginx config in place) and a menu for adding sites, removing sites, and running
a renewal check.

When adding a site you'll be asked for:

- **Site name** — the public FQDN (its DNS must already point at this server)
- **Certificate domain** — usually the same as the site name. It can also be a
  wildcard like `*.example.com` to share one certificate across several sites.
- **Verification method** — how ownership of the domain is proven:
  - `HTTP-01` — the local nginx answers a challenge request on port 80. The
    domain must resolve to this server and port 80 must be reachable from the
    internet.
  - `DNS-01` — proxio creates a temporary `_acme-challenge` TXT record through
    the Cloudflare API (requires `CLOUDFLARE_API_TOKEN`). Use this for wildcard
    certificates or servers that aren't reachable from the internet. Wildcard
    domains always use DNS-01 — HTTP-01 can't verify them.
- **Internal IP / port** — where traffic should be forwarded, plus whether the
  internal service speaks https itself

### Automatic renewals

Each site renews using the same verification method it was registered with.
The installer offers to schedule this for you — a crontab entry that runs the
renewal check every night at midnight. To check manually instead (exits
non-zero if anything failed):

```bash
npm run renew
```

To renew automatically, add a cron entry like this (adjust paths to taste):

```
0 3 * * * /usr/bin/node /opt/proxio/index.ts renew >> /var/log/proxio-renew.log 2>&1
```

### Where things live

- `env.json` — settings (copy of `env.example.json`)
- `PROXY_SITES_FILE` — JSON registry of every site proxio manages
- `CERT_DIR/<domain>/fullchain.pem` + `privkey.pem` — certificates
  (`*.example.com` is stored as `_wildcard.example.com`)
- `CERT_DIR/acme-account.key` — ACME account key, created on first use
- `NGINX_SITES_DIR/<site>.conf` — one generated nginx config per site
- `/var/www/proxio-acme` — webroot nginx serves ACME challenge files from
