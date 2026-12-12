import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import { generateCamt053 } from '../src/camt053.js';
import { parsePain001 } from '../src/pain001.js';
import { buildTonPayoutBatches, formatNanoton, formatPayoutCsv } from '../src/ton-batch.js';
import { fetchTonTransactions } from '../src/ton-fetch.js';

const SAMPLE_XML = readFileSync(
  resolve(import.meta.dirname, '../sample-data/pain001-sample.xml'),
  'utf8'
);

test('parses pain.001 XML and validates control totals', () => {
  const doc = parsePain001(SAMPLE_XML);
  assert.equal(doc.msgId, 'MSG-20261210-001');
  assert.equal(doc.txCount, 2);
  assert.equal(doc.ctrlSumCents, 37550);
  assert.equal(doc.payments[0].tonDestination, 'EQD__________________________________________0vo');
  assert.equal(doc.payments[1].tonDestination, 'studiok.ton');
});

test('parses namespaced pain.001.001.09 XML with nested ReqdExctnDt/Dt', () => {
  const xml09 = `<?xml version="1.0" encoding="UTF-8"?>
<ns0:Document xmlns:ns0="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <ns0:CstmrCdtTrfInitn>
    <ns0:GrpHdr>
      <ns0:MsgId>MSG-09-001</ns0:MsgId>
      <ns0:CreDtTm>2026-12-10T10:00:00Z</ns0:CreDtTm>
      <ns0:NbOfTxs>1</ns0:NbOfTxs>
      <ns0:CtrlSum>100.00</ns0:CtrlSum>
      <ns0:InitgPty><ns0:Nm>Euro Corp</ns0:Nm></ns0:InitgPty>
    </ns0:GrpHdr>
    <ns0:PmtInf>
      <ns0:PmtInfId>PMT-09</ns0:PmtInfId>
      <ns0:ReqdExctnDt><ns0:Dt>2026-12-11</ns0:Dt></ns0:ReqdExctnDt>
      <ns0:Dbtr><ns0:Nm>Euro Corp</ns0:Nm></ns0:Dbtr>
      <ns0:CdtTrfTxInf>
        <ns0:PmtId><ns0:EndToEndId>SEPA-9001</ns0:EndToEndId></ns0:PmtId>
        <ns0:Amt><ns0:InstdAmt Ccy="EUR">100.00</ns0:InstdAmt></ns0:Amt>
        <ns0:Cdtr><ns0:Nm>Berlin Vendor</ns0:Nm></ns0:Cdtr>
        <ns0:CdtrAcct><ns0:Id><ns0:IBAN>DE89370400440532013000</ns0:IBAN></ns0:Id></ns0:CdtrAcct>
        <ns0:RmtInf><ns0:Ustrd>TON:berlin-vendor.ton</ns0:Ustrd></ns0:RmtInf>
      </ns0:CdtTrfTxInf>
    </ns0:PmtInf>
  </ns0:CstmrCdtTrfInitn>
</ns0:Document>`;

  const doc = parsePain001(xml09);
  assert.equal(doc.msgId, 'MSG-09-001');
  assert.equal(doc.payments[0].execDate, '2026-12-11');
  assert.equal(doc.payments[0].currency, 'EUR');
  assert.equal(doc.payments[0].tonDestination, 'berlin-vendor.ton');
});

test('rejects pain.001 XML with mismatched CtrlSum or duplicate EndToEndId', () => {
  const tamperedSum = SAMPLE_XML.replace('<CtrlSum>375.50</CtrlSum>', '<CtrlSum>999.99</CtrlSum>');
  assert.throws(() => parsePain001(tamperedSum), /CtrlSum mismatch/);

  const dupId = SAMPLE_XML.replace('<EndToEndId>INV-1002</EndToEndId>', '<EndToEndId>INV-1001</EndToEndId>');
  assert.throws(() => parsePain001(dupId), /Duplicate EndToEndId/);
});

test('applies per-currency exchange rates and enforces strictCurrency', () => {
  const doc = parsePain001(SAMPLE_XML);
  const manifest = buildTonPayoutBatches(doc, {
    rates: { USD: 250 },
    strictCurrency: true,
  });

  assert.equal(manifest.batches[0].transfers[0].amountGram, '100.000000000');
  assert.equal(manifest.batches[0].transfers[1].amountGram, '50.200000000');

  assert.throws(
    () => buildTonPayoutBatches(doc, { rates: { EUR: 460 }, strictCurrency: true }),
    /No GRAM exchange rate configured/
  );
  assert.equal(formatNanoton('9007199254740993123456789'), '9007199254740993.123456789');
});

test('aggregates multiple invoices to the same TON destination when requested', () => {
  const sameDestXml = SAMPLE_XML.replace(
    'studiok.ton',
    'EQD__________________________________________0vo'
  );
  const doc = parsePain001(sameDestXml);
  const manifest = buildTonPayoutBatches(doc, {
    gramRateCents: 500,
    aggregateByDestination: true,
  });

  assert.equal(manifest.batches[0].transferCount, 1);
  assert.equal(manifest.batches[0].transfers[0].amountGram, '75.100000000');
  assert.equal(manifest.batches[0].transfers[0].endToEndId, 'INV-1001,INV-1002');
});

test('round-trips pain-to-ton manifest directly into camt.053 XML with TxsSummry', () => {
  const doc = parsePain001(SAMPLE_XML);
  const manifest = buildTonPayoutBatches(doc, { gramRateCents: 500 });
  const xml = generateCamt053(manifest, {
    stmtId: 'STMT-001',
    accountId: 'TON-TREASURY-001',
    openingBalance: '1000.00',
    currency: 'USD',
  });

  assert.match(xml, /camt\.053\.001\.02/);
  assert.match(xml, /<Amt Ccy="USD">1000\.00<\/Amt>/);
  assert.match(xml, /<Amt Ccy="USD">624\.50<\/Amt>/);
  assert.match(xml, /<TtlDbtNtries><NbOfNtries>2<\/NbOfNtries><Sum>375\.50<\/Sum><\/TtlDbtNtries>/);
  assert.match(xml, /<EndToEndId>INV-1001<\/EndToEndId>/);
});

test('rejects XML DOCTYPE/ENTITY declarations and mismatched PmtInf totals', () => {
  const xxe = `<!DOCTYPE foo [<!ENTITY xxe "bad">]>${SAMPLE_XML}`;
  assert.throws(() => parsePain001(xxe), /DOCTYPE\/ENTITY/);

  const badPmtSum = SAMPLE_XML.replace(
    '<PmtInfId>PMT-001</PmtInfId>',
    '<PmtInfId>PMT-001</PmtInfId><NbOfTxs>2</NbOfTxs><CtrlSum>1.00</CtrlSum>'
  );
  assert.throws(() => parsePain001(badPmtSum), /PmtInf PMT-001 CtrlSum mismatch/);
});

test('formats payout manifest to CSV and fetches TON Center history for camt.053', async () => {
  const doc = parsePain001(SAMPLE_XML);
  const manifest = buildTonPayoutBatches(doc, { gramRateCents: 500 });
  const csv = formatPayoutCsv(manifest);
  assert.match(csv, /BATCHED,MSG-20261210-001-B1,INV-1001/);
  assert.match(csv, /studiok\.ton/);

  const mockApi = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        result: [
          {
            utime: 1796890000,
            transaction_id: { hash: 'txhash_live_001' },
            in_msg: { value: '10000000000', destination: 'EQ_TREASURY', message: 'INCOMING-1' },
            out_msgs: [{ value: '2000000000', destination: 'EQ_VENDOR', message: 'ISO20022:INV-9' }],
          },
        ],
      })
    );
  });
  await new Promise((r) => mockApi.listen(0, '127.0.0.1', r));
  const apiBase = `http://127.0.0.1:${mockApi.address().port}`;

  try {
    const txs = await fetchTonTransactions('EQ_TREASURY', { apiBase, gramRateCents: 500 });
    assert.equal(txs.length, 2);
    assert.equal(txs[0].direction, 'CRDT');
    assert.equal(txs[0].fiatAmount, '50.00');
    assert.equal(txs[1].direction, 'DBIT');
    assert.equal(txs[1].fiatAmount, '10.00');

    const camt = generateCamt053(txs, { openingBalance: '100.00' });
    assert.match(camt, /<Amt Ccy="USD">140\.00<\/Amt>/);
  } finally {
    await new Promise((r) => mockApi.close(r));
  }
});
