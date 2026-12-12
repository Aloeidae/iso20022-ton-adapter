# iso20022-ton-adapter

[![CI](https://github.com/Aloeidae/iso20022-ton-adapter/actions/workflows/ci.yml/badge.svg)](https://github.com/Aloeidae/iso20022-ton-adapter/actions/workflows/ci.yml)

Convert ISO 20022 `pain.001` XML payout files into TON Highload Wallet v3 payout batches (Gram / `nanoton`) and export settled TON transfers back to `camt.053` XML bank statements.

[Use Cases](#use-cases) | [Quick Start](#quick-start) | [CLI Reference](#cli-reference) | [Repo Map](#repo-map)

## Use Cases

- **Pay vendors on TON from existing ERP software:** Export a standard `pain.001` XML file from SAP, NetSuite, or a European SEPA tool and turn it into a batched TON Highload Wallet payout manifest (up to 254 transfers per transaction).
- **Import TON payouts into accounting software:** Convert settled Gram (`GRAM`) transactions back into ISO 20022 `camt.053` XML statements with opening/closing balances and on-chain tx hashes as bank references.
- **Exact decimal accounting:** Uses `BigInt` minor units and `nanoton` (`1 GRAM = 1,000,000,000 nanoton`) with zero floating-point rounding drift and strict `NbOfTxs` / `CtrlSum` verification.

## Quick Start

Requires Node.js 20+ (zero external npm dependencies):

```bash
npm test
node src/cli.js pain-to-ton sample-data/pain001-sample.xml --rate-cents 500
```

## CLI Reference

| Command | Arguments / Flags | Description |
| --- | --- | --- |
| `validate` | `<pain001.xml>` | Validate XML safety (no `DOCTYPE`/`ENTITY`), `NbOfTxs`, `CtrlSum`, and duplicate `EndToEndId`s |
| `pain-to-ton` | `<pain001.xml> [--out <batch.json>] [--csv <reconcile.csv>] [--rate-cents <500>] [--rates <rates.json>] [--map <addresses.json>] [--aggregate]` | Parse `pain.001.001.03` / `.09` XML and emit TON Highload Wallet batches + optional CSV |
| `ton-to-camt` | `<ton-txs-or-manifest.json> [--out <camt053.xml>] [--account <id>] [--opening <0.00>] [--currency <USD>]` | Export either a flat tx array or a `pain-to-ton` manifest as ISO 20022 `camt.053.001.02` XML with `<TxsSummry>` |
| `fetch-camt` | `<ton-address> [--out <camt053.xml>] [--limit <20>] [--rate-cents <500>] [--opening <0.00>] [--currency <USD>]` | Fetch wallet history from TON Center and export directly to `camt.053.001.02` XML |

## Repo Map

```text
iso20022-ton-adapter/
├── src/
│   ├── camt053.js               # ISO 20022 camt.053 XML statement generator
│   ├── cli.js                   # pain-to-ton and ton-to-camt CLI
│   ├── pain001.js               # ISO 20022 pain.001 XML parser + control total checks
│   ├── ton-batch.js             # TON Highload Wallet v3 Gram/nanoton batcher + CSV
│   └── ton-fetch.js             # TON Center transaction fetcher for camt.053 export
├── sample-data/
│   └── pain001-sample.xml       # Sample 2-payment pain.001 XML file
├── test/
│   └── adapter.test.js          # Parser, batcher, and camt.053 tests
├── .github/workflows/ci.yml
└── LICENSE
```
