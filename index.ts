#!/usr/bin/env node

import fs from 'node:fs/promises';
import { stdout } from 'node:process';
import { spawnSync } from 'node:child_process';
import chalk from 'chalk';
import * as bark from 'bark-logger';
import Glyph from './lib/glyphs.ts';
import InteractiveSession from './lib/interactive.ts';
import { select } from '@inquirer/prompts';
import { loadConfig } from './lib/config.ts';
import { loadSites } from './lib/sites.ts';
import { printSystemStatus, printSiteList } from './lib/status.ts';
import { addSite, removeSite, runRenewalCheck } from './lib/actions.ts';

// Managing /etc/nginx and systemd requires root, so when launched as a
// normal user on the server, re-run ourselves under sudo.
if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() !== 0) {
  const elevated = spawnSync('sudo', [process.execPath, ...process.argv.slice(1)], { stdio: 'inherit' });
  process.exit(elevated.status ?? 1);
}

async function main(): Promise<void> {
  const config = await loadConfig();

  // Create required directories
  await fs.mkdir(config.LOG_DIR, { recursive: true, mode: 0o755 });
  await fs.mkdir(config.CERT_DIR, { recursive: true, mode: 0o755 });

  // Configure logger
  bark.config.threshold = config.LOG_LEVEL;
  bark.config.actions = [bark.printToFile(`${config.LOG_DIR}/{datestamp}.log`)];
  const log = bark.getLogger('main');

  // Load registered sites
  let sites = await loadSites(config, log);

  // Headless mode for cron: `node index.ts renew`
  if (process.argv.includes('renew')) {
    const failures = await runRenewalCheck(config, log, sites);
    process.exit(failures > 0 ? 1 : 0);
  }

  // List current sites
  console.log('');
  console.log(`   ${chalk.bgBlackBright.black('/Proxio/')}`);
  await printSiteList(config, sites);
  console.log('');
  await printSystemStatus();
  console.log('');

  // Interactive menu
  const session = new InteractiveSession();
  stdout.write(chalk.cyan('[A]dd site   [D]elete site   [R]enewal check   [Q]uit'));

  const endSession = () => {
    stdout.clearLine(0);
    stdout.moveCursor(0, -1);
    session.end();
  };

  session.onChar('A', () => {
    endSession();
    addSite(config, log, sites).catch(handleError);
  });
  session.onChar('D', () => {
    endSession();
    removeSite(config, log, sites).catch(handleError);
  });
  session.onChar('R', () => {
    endSession();
    runRenewalCheck(config, log, sites).catch(handleError);
  });
  session.onChar('Q', () => {
    endSession();
    console.log('');
  });

  await session.begin();
}

function handleError(error: Error) {
  if (error.name === 'ExitPromptError') {
    console.log('\nbye!');
    process.exit(0);
  }

  console.error(`\n${Glyph.Fail} ${chalk.bold(error.message)}`);
  process.exit(1);
}

// Main thread
main().catch(handleError);
