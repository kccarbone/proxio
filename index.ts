#!/usr/bin/env node

import fs from 'node:fs/promises';
import { stdout } from 'node:process';
import { spawnSync } from 'node:child_process';
import chalk from 'chalk';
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

//console.log(chalk.black(`\n${chalk.bgBlue('/')}${chalk.bgMagenta('/')}${chalk.bgRed('/')}${chalk.bgWhite(' Proxio ')}${chalk.bgRed('/')}${chalk.bgMagenta('/')}${chalk.bgBlue('/')}\n`));

async function main(): Promise<void> {
  const config = await loadConfig();
  let sites = await loadSites(config);

  // Make sure the certificate folder exists before anything tries to use it
  await fs.mkdir(config.CERT_DIR, { recursive: true, mode: 0o755 });

  // Headless mode for cron: `node index.ts renew`
  if (process.argv.includes('renew')) {
    const failures = await runRenewalCheck(config, sites);
    process.exit(failures > 0 ? 1 : 0);
  }

  // List current sites
  console.log('');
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
    addSite(config, sites).catch(handleError);
  });
  session.onChar('D', () => {
    endSession();
    removeSite(config, sites).catch(handleError);
  });
  session.onChar('R', () => {
    endSession();
    runRenewalCheck(config, sites).catch(handleError);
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




async function OLDmain(): Promise<void> {
  const config = await loadConfig();
  let sites = await loadSites(config);

  // Make sure the certificate folder exists before anything tries to use it
  await fs.mkdir(config.CERT_DIR, { recursive: true, mode: 0o755 });

  // Headless mode for cron: `node index.ts renew`
  if (process.argv.includes('renew')) {
    const failures = await runRenewalCheck(config, sites);
    process.exit(failures > 0 ? 1 : 0);
  }

  // Interactive menu loop
  while (true) {
    console.log('');
    await printSiteList(config, sites);
    console.log('');
    await printSystemStatus();
    console.log('');


    const action = await select({
      message: 'What do you want to do?',
      choices: [
        { name: 'Add site', value: 'add' },
        { name: 'Remove site', value: 'remove' },
        { name: 'Run renewal check', value: 'renew' },
        { name: 'Quit', value: 'quit' },
      ],
    });

    if (action === 'quit') {
      break;
    }

    try {
      if (action === 'add') {
        sites = await addSite(config, sites);
      }
      else if (action === 'remove') {
        sites = await removeSite(config, sites);
      }
      else if (action === 'renew') {
        await runRenewalCheck(config, sites);
      }
    }
    catch (error) {
      // Ctrl+C inside a prompt should quit, any other error returns to the menu
      if (error instanceof Error && error.name === 'ExitPromptError') {
        throw error;
      }

      console.log(`\n${Glyph.Fail} ${chalk.bold((error as Error).message)}`);
    }
  }

  console.log('bye!');
}