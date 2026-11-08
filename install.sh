#!/usr/bin/env bash
#
# Proxio installer.
#

set -euo pipefail

opGood='\033[0;32m\u2714\033[0m'
opFail='\033[0;31m\u2717\033[0m'
opAct='\033[0;33m\u27a4\033[0m'

# The directory this script lives in — everything is installed relative to it
INSTALL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Minimum node version required by package.json "engines"
REQUIRED_NODE_VERSION='22.18.0'

printf '\033[44;97m[ Proxio Setup ]\033[0m\n'

heading() {
  printf '\n\033[0;36m%s\033[0m\n' "$1"
}

ask() {
  local message="$1"
  local default="$2"
  local answer=''

  if [ -n "$default" ]; then
    read -r -p "  ${message} [${default}]: " answer || true
  else
    read -r -p "  ${message} (optional): " answer || true
  fi

  printf '%s' "${answer:-$default}"
}

## Detect platform (Debian-style Linux or macOS)
heading 'Checking system'

case "$(uname -s)" in
  Linux)
    if ! command -v apt-get > /dev/null 2>&1; then
      printf "$opFail This installer only supports apt-based Linux (Debian/Ubuntu).\n" >&2
      exit 1
    fi
    PLATFORM='debian'
    DEFAULT_LOG_DIR='/var/log/local/proxio'
    DEFAULT_SITES_FILE='/usr/local/proxio/sites.json'
    DEFAULT_NGINX_DIR='/etc/nginx/sites-enabled'
    DEFAULT_CERT_DIR='/etc/nginx/certs'
    ;;
  Darwin)
    if ! command -v brew > /dev/null 2>&1; then
      printf "$opFail Homebrew is required on macOS — install it from https://brew.sh first.\n" >&2
      exit 1
    fi
    PLATFORM='mac'
    DEFAULT_LOG_DIR="$HOME/.proxio/logs"
    DEFAULT_SITES_FILE="$HOME/.proxio/sites.json"
    DEFAULT_NGINX_DIR="$(brew --prefix)/etc/nginx/servers"
    DEFAULT_CERT_DIR="$(brew --prefix)/etc/nginx/certs"
    ;;
  *)
    printf "$opFail Unsupported platform: $(uname -s)\n" >&2
    exit 1
    ;;
esac
echo "Installing on $PLATFORM"

## 1. Nginx
heading 'Checking nginx'
if command -v nginx > /dev/null 2>&1; then
  echo "Already installed ($(nginx -v 2>&1))"
else
  if [ "$PLATFORM" = 'debian' ]; then
    sudo apt-get update
    sudo apt-get install -y nginx
  else
    brew install nginx
  fi
  echo "Installed ($(nginx -v 2>&1))"
fi

## 2. Node
heading 'Checking node'
node_is_new_enough() {
  command -v node > /dev/null 2>&1 || return 1
  node -e "
    const [major, minor, patch] = process.versions.node.split('.').map(Number);
    const [reqMajor, reqMinor, reqPatch] = '${REQUIRED_NODE_VERSION}'.split('.').map(Number);
    const current = major * 1e6 + minor * 1e3 + patch;
    const required = reqMajor * 1e6 + reqMinor * 1e3 + reqPatch;
    process.exit(current >= required ? 0 : 1);
  "
}

if node_is_new_enough; then
  echo "Already installed ($(node --version))"
else
  if [ "$PLATFORM" = 'debian' ]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt-get install -y nodejs
  else
    brew install node
  fi
  echo "Installed ($(node --version))"
fi

## 3. Project dependencies
heading 'Installing dependencies'
cd "$INSTALL_DIR"
npm install

## 4. Environment file
printf "\n$opAct \033[0;33mConfigure env.json\033[0m\n"
CREATE_ENV='yes'

if [ -f "$INSTALL_DIR/env.json" ]; then
  read -r -p '  env.json already exists — reconfigure it? [y/N]: ' RECONFIGURE || true

  case "$RECONFIGURE" in
    y|Y|yes|YES) CREATE_ENV='yes' ;;
    *) CREATE_ENV='no'; echo '  Keeping the existing env.json' ;;
  esac
fi

if [ "$CREATE_ENV" = 'yes' ]; then
  echo '  Press enter to accept a default or leave a value empty.'
  echo ''

  ACME_EMAIL="$(ask 'Email address for the ACME account' '')"
  ZEROSSL_EAB_KID="$(ask 'ZeroSSL EAB KID' '')"
  ZEROSSL_EAB_HMAC_KEY="$(ask 'ZeroSSL EAB HMAC key' '')"
  CLOUDFLARE_API_TOKEN="$(ask 'Cloudflare API token (for DNS-01)' '')"
  LOG_DIR="$(ask 'Sites registry file' "$DEFAULT_LOG_DIR")"
  PROXY_SITES_FILE="$(ask 'Sites registry file' "$DEFAULT_SITES_FILE")"
  NGINX_SITES_DIR="$(ask 'Nginx sites directory' "$DEFAULT_NGINX_DIR")"
  CERT_DIR="$(ask 'Certificate directory' "$DEFAULT_CERT_DIR")"
  RENEW_BEFORE_DAYS="$(ask 'Renew certificates this many days before expiry' '30')"
  ZEROSSL_ACME_URL="$(ask 'ZeroSSL ACME directory URL' 'https://acme.zerossl.com/v2/DV90')"

  # Write the file with node so every value is properly JSON-escaped
  LOG_LEVEL="INFO" \
  LOG_DIR="$LOG_DIR" \
  PROXIO_SITES_FILE="$PROXY_SITES_FILE" \
  PROXIO_NGINX_DIR="$NGINX_SITES_DIR" \
  PROXIO_CERT_DIR="$CERT_DIR" \
  PROXIO_RENEW_DAYS="$RENEW_BEFORE_DAYS" \
  PROXIO_ACME_EMAIL="$ACME_EMAIL" \
  PROXIO_ACME_URL="$ZEROSSL_ACME_URL" \
  PROXIO_EAB_KID="$ZEROSSL_EAB_KID" \
  PROXIO_EAB_HMAC="$ZEROSSL_EAB_HMAC_KEY" \
  PROXIO_CF_TOKEN="$CLOUDFLARE_API_TOKEN" \
  node -e '
    const fs = require("node:fs");

    const settings = {
      LOG_LEVEL: process.env.LOG_LEVEL || "",
      LOG_DIR: process.env.LOG_DIR || "",
      PROXY_SITES_FILE: process.env.PROXIO_SITES_FILE || "",
      NGINX_SITES_DIR: process.env.PROXIO_NGINX_DIR || "",
      CERT_DIR: process.env.PROXIO_CERT_DIR || "",
      ACME_EMAIL: process.env.PROXIO_ACME_EMAIL || "",
      RENEW_BEFORE_DAYS: Number(process.env.PROXIO_RENEW_DAYS) || 30,
      ZEROSSL_ACME_URL: process.env.PROXIO_ACME_URL || "",
      ZEROSSL_EAB_KID: process.env.PROXIO_EAB_KID || "",
      ZEROSSL_EAB_HMAC_KEY: process.env.PROXIO_EAB_HMAC || "",
      CLOUDFLARE_API_TOKEN: process.env.PROXIO_CF_TOKEN || "",
    };

    fs.writeFileSync("env.json", JSON.stringify(settings, null, 2) + "\n");
  '

  echo ''
  echo "  Wrote $INSTALL_DIR/env.json"
fi

## 5. Nightly renewals
printf "\n$opAct \033[0;33mAutomatic renewal\033[0m\n"
read -r -p '  Install cron job check renewals every night at midnight? [Y/n]: ' ENABLE_CRON || true

case "$ENABLE_CRON" in
  n|N|no|NO)
    echo '  Skipping — you can run a renewal check manually from the proxio menu'
    ;;
  *)
    # Cron runs with a minimal PATH, so use absolute paths throughout.
    # The marker comment makes the entry easy to find and replace on re-runs.
    NODE_BIN="$(command -v node)"
    CRON_MARKER='# proxio nightly renewal'
    CRON_JOB="0 0 * * * \"$NODE_BIN\" \"$INSTALL_DIR/index.ts\" renew >> \"$INSTALL_DIR/renew.log\" 2>&1 $CRON_MARKER"

    # On Debian, renewals must run as root (they write to /etc/nginx and reload
    # the service), and cron can't answer a sudo password prompt — so the job
    # goes in root's crontab. On macOS the user's own crontab is fine.
    if [ "$PLATFORM" = 'debian' ]; then
      CRONTAB='sudo crontab'
    else
      CRONTAB='crontab'
    fi

    # Existing entries minus any previous proxio job, plus the new one
    EXISTING_JOBS="$($CRONTAB -l 2> /dev/null | grep -vF "$CRON_MARKER" || true)"

    {
      if [ -n "$EXISTING_JOBS" ]; then
        printf '%s\n' "$EXISTING_JOBS"
      fi
      printf '%s\n' "$CRON_JOB"
    } | $CRONTAB -

    echo "  Scheduled (output is logged to $INSTALL_DIR/renew.log)"
    ;;
esac

## 6. Shell alias
heading 'Installing alias'
BASH_PROFILE="$HOME/.bash_profile"
ALIAS_LINE="alias proxio='node \"$INSTALL_DIR/index.ts\"'"

touch "$BASH_PROFILE"

# Replace any previous proxio alias so re-running the installer stays clean
if grep -q '^alias proxio=' "$BASH_PROFILE"; then
  grep -v '^alias proxio=' "$BASH_PROFILE" > "$BASH_PROFILE.proxio-tmp"
  mv "$BASH_PROFILE.proxio-tmp" "$BASH_PROFILE"
fi

printf '%s\n' "$ALIAS_LINE" >> "$BASH_PROFILE"
echo "Added to $BASH_PROFILE"

# Done!
printf "\n$opGood Done! Restart your shell (or run: source ~/.bash_profile), then run: \033[0;35mproxio\033[0m\n"
