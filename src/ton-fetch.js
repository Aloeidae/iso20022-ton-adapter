import { formatCents } from './pain001.js';
import { formatNanoton } from './ton-batch.js';

// Fetches wallet transactions from TON Center and normalizes them for camt.053 export.
export async function fetchTonTransactions(address, options = {}) {
  const apiBase = (
    options.apiBase ||
    process.env.TON_API_BASE ||
    'https://testnet.toncenter.com/api/v2'
  ).replace(/\/$/, '');
  const limit = Number(options.limit ?? 20);
  const rateCents = BigInt(options.gramRateCents ?? 500);
  const currency = options.currency || 'USD';
  const apiKey = options.apiKey || process.env.TON_API_KEY;

  const url = `${apiBase}/getTransactions?address=${encodeURIComponent(address)}&limit=${limit}`;
  const headers = {};
  if (apiKey) headers['X-API-Key'] = apiKey;

  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`TON Center HTTP ${res.status}`);
  }
  const body = await res.json();
  if (!body.ok || !Array.isArray(body.result)) {
    throw new Error(`Unexpected TON Center response: ${body.error || 'missing result array'}`);
  }

  const out = [];
  for (const tx of body.result) {
    const hash = tx.transaction_id?.hash || '';
    const bookingDate = tx.utime
      ? new Date(Number(tx.utime) * 1000).toISOString().slice(0, 10)
      : undefined;

    if (tx.in_msg && BigInt(tx.in_msg.value || '0') > 0n) {
      const nano = BigInt(tx.in_msg.value);
      const cents = (nano * rateCents) / 1000000000n;
      out.push({
        endToEndId: (tx.in_msg.message || hash.slice(0, 16) || 'NOTPROVIDED').trim(),
        fiatCurrency: currency,
        fiatAmount: formatCents(cents),
        amountGram: formatNanoton(nano),
        destination: tx.in_msg.destination || address,
        tonTxHash: hash,
        direction: 'CRDT',
        bookingDate,
      });
    }

    for (const msg of tx.out_msgs || []) {
      const nano = BigInt(msg.value || '0');
      if (nano <= 0n) continue;
      const cents = (nano * rateCents) / 1000000000n;
      out.push({
        endToEndId: (msg.message || hash.slice(0, 16) || 'NOTPROVIDED').trim(),
        fiatCurrency: currency,
        fiatAmount: formatCents(cents),
        amountGram: formatNanoton(nano),
        destination: msg.destination || '',
        tonTxHash: hash,
        direction: 'DBIT',
        bookingDate,
      });
    }
  }

  return out;
}
