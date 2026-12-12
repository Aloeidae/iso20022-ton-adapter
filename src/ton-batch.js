import { createHash } from 'node:crypto';

const HIGHLOAD_MAX_MESSAGES = 254;

export function formatNanoton(nanoton) {
  const val = BigInt(nanoton);
  const sign = val < 0n ? '-' : '';
  const abs = val < 0n ? -val : val;
  const whole = abs / 1000000000n;
  const frac = (abs % 1000000000n).toString().padStart(9, '0');
  return `${sign}${whole}.${frac}`;
}

// 1 GRAM = 1,000,000,000 nanoton.
export function centsToNanoton(amountCents, gramRateCents = 500n) {
  const rate = BigInt(gramRateCents);
  if (rate <= 0n) throw new Error('gramRateCents must be positive');
  return (BigInt(amountCents) * 1000000000n) / rate;
}

function resolveRateCents(currency, options) {
  if (options.rates && options.rates[currency] !== undefined) {
    return BigInt(options.rates[currency]);
  }
  if (options.strictCurrency && options.rates) {
    throw new Error(`No GRAM exchange rate configured for currency: ${currency}`);
  }
  return BigInt(options.gramRateCents ?? 500);
}

export function buildTonPayoutBatches(painDoc, options = {}) {
  const skipped = [];
  const valid = [];

  for (const p of painDoc.payments) {
    if (!p.tonDestination) {
      skipped.push({ endToEndId: p.endToEndId, reason: 'missing TON destination' });
      continue;
    }
    const rateCents = resolveRateCents(p.currency, options);
    const nanoton = centsToNanoton(p.amountCents, rateCents);
    valid.push({
      endToEndId: p.endToEndId,
      destination: p.tonDestination,
      creditorName: p.creditorName,
      fiatCurrency: p.currency,
      fiatAmount: p.amountFormatted,
      rateCentsPerGram: Number(rateCents),
      amountNanoton: nanoton.toString(),
      amountGram: formatNanoton(nanoton),
      comment: `ISO20022:${p.endToEndId}`,
    });
  }

  let transfers = valid;
  if (options.aggregateByDestination) {
    const grouped = new Map();
    for (const t of valid) {
      const prev = grouped.get(t.destination);
      if (!prev) {
        grouped.set(t.destination, {
          ...t,
          endToEndIds: [t.endToEndId],
        });
      } else {
        const sumNano = BigInt(prev.amountNanoton) + BigInt(t.amountNanoton);
        prev.amountNanoton = sumNano.toString();
        prev.amountGram = formatNanoton(sumNano);
        prev.endToEndIds.push(t.endToEndId);
        prev.endToEndId = prev.endToEndIds.join(',');
        prev.comment = `ISO20022:${prev.endToEndIds.join(',')}`.slice(0, 120);
      }
    }
    transfers = Array.from(grouped.values());
  }

  const batches = [];
  for (let i = 0; i < transfers.length; i += HIGHLOAD_MAX_MESSAGES) {
    const slice = transfers.slice(i, i + HIGHLOAD_MAX_MESSAGES);
    const totalNanoton = slice.reduce((acc, t) => acc + BigInt(t.amountNanoton), 0n);
    const batchId = `${painDoc.msgId}-B${Math.floor(i / HIGHLOAD_MAX_MESSAGES) + 1}`;
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ batchId, transfers: slice }))
      .digest('hex');

    batches.push({
      batchId,
      walletType: 'highload-v3',
      network: options.network || 'testnet',
      asset: 'GRAM',
      transferCount: slice.length,
      totalNanoton: totalNanoton.toString(),
      totalGram: formatNanoton(totalNanoton),
      payloadHash,
      transfers: slice,
    });
  }

  return {
    msgId: painDoc.msgId,
    batchCount: batches.length,
    skippedCount: skipped.length,
    skipped,
    batches,
  };
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function formatPayoutCsv(manifest) {
  const rows = [
    ['status', 'batch_id', 'end_to_end_id', 'creditor', 'destination', 'currency', 'fiat_amount', 'amount_gram', 'note'],
  ];
  for (const batch of manifest.batches) {
    for (const t of batch.transfers) {
      rows.push([
        'BATCHED',
        batch.batchId,
        t.endToEndId,
        t.creditorName,
        t.destination,
        t.fiatCurrency,
        t.fiatAmount,
        t.amountGram,
        t.comment,
      ]);
    }
  }
  for (const s of manifest.skipped) {
    rows.push(['SKIPPED', '', s.endToEndId, '', '', '', '', '0.000000000', s.reason]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}
