import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { generateCamt053 } from './camt053.js';
import { parsePain001 } from './pain001.js';
import { buildTonPayoutBatches, formatPayoutCsv } from './ton-batch.js';
import { fetchTonTransactions } from './ton-fetch.js';

function getArg(args, flag, fallback = null) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

function usage() {
  console.log(`Usage:
  node src/cli.js validate <pain001.xml>
  node src/cli.js pain-to-ton <pain001.xml> [--out <batch.json>] [--csv <reconcile.csv>] [--rate-cents <500>] [--rates <rates.json>] [--map <addresses.json>] [--aggregate]
  node src/cli.js ton-to-camt <ton-txs-or-manifest.json> [--out <camt053.xml>] [--account <id>] [--opening <0.00>] [--currency <USD>]
  node src/cli.js fetch-camt <ton-address> [--out <camt053.xml>] [--limit <20>] [--rate-cents <500>] [--opening <0.00>] [--currency <USD>]`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);

  if (cmd === 'validate') {
    const input = args[0];
    if (!input) {
      usage();
      process.exit(1);
    }
    const painDoc = parsePain001(readFileSync(input, 'utf8'));
    console.log(
      JSON.stringify(
        {
          valid: true,
          msgId: painDoc.msgId,
          txCount: painDoc.txCount,
          ctrlSum: painDoc.ctrlSumFormatted,
        },
        null,
        2
      )
    );
  } else if (cmd === 'pain-to-ton') {
    const input = args[0];
    if (!input) {
      usage();
      process.exit(1);
    }
    const outPath = getArg(args, '--out');
    const csvPath = getArg(args, '--csv');
    const rateCents = Number(getArg(args, '--rate-cents', '500'));
    const ratesPath = getArg(args, '--rates');
    const mapPath = getArg(args, '--map');
    const aggregateByDestination = args.includes('--aggregate');
    const addressMap = mapPath ? JSON.parse(readFileSync(mapPath, 'utf8')) : {};
    const rates = ratesPath ? JSON.parse(readFileSync(ratesPath, 'utf8')) : undefined;

    const painDoc = parsePain001(readFileSync(input, 'utf8'), { addressMap });
    const manifest = buildTonPayoutBatches(painDoc, {
      gramRateCents: rateCents,
      rates,
      strictCurrency: Boolean(rates),
      aggregateByDestination,
    });
    const json = JSON.stringify(manifest, null, 2);

    if (csvPath) {
      writeFileSync(csvPath, formatPayoutCsv(manifest), 'utf8');
      console.log(`Wrote payout CSV to ${csvPath}`);
    }
    if (outPath) {
      writeFileSync(outPath, json, 'utf8');
      console.log(`Wrote ${manifest.batchCount} TON batch(es) to ${outPath}`);
    } else if (!csvPath) {
      console.log(json);
    }
  } else if (cmd === 'ton-to-camt') {
    const input = args[0];
    if (!input) {
      usage();
      process.exit(1);
    }
    const outPath = getArg(args, '--out');
    const accountId = getArg(args, '--account', 'TON-TREASURY-001');
    const openingBalance = getArg(args, '--opening', '1000.00');
    const currency = getArg(args, '--currency', 'USD');

    const parsed = JSON.parse(readFileSync(input, 'utf8'));
    const xml = generateCamt053(parsed, { accountId, openingBalance, currency });

    if (outPath) {
      writeFileSync(outPath, xml, 'utf8');
      console.log(`Wrote camt.053 statement to ${outPath}`);
    } else {
      console.log(xml);
    }
  } else if (cmd === 'fetch-camt') {
    const address = args[0];
    if (!address) {
      usage();
      process.exit(1);
    }
    const outPath = getArg(args, '--out');
    const limit = Number(getArg(args, '--limit', '20'));
    const rateCents = Number(getArg(args, '--rate-cents', '500'));
    const openingBalance = getArg(args, '--opening', '0.00');
    const currency = getArg(args, '--currency', 'USD');

    const txs = await fetchTonTransactions(address, { limit, gramRateCents: rateCents, currency });
    const xml = generateCamt053(txs, { accountId: address, openingBalance, currency });

    if (outPath) {
      writeFileSync(outPath, xml, 'utf8');
      console.log(`Wrote camt.053 statement (${txs.length} entries) to ${outPath}`);
    } else {
      console.log(xml);
    }
  } else {
    usage();
    process.exit(1);
  }
}
