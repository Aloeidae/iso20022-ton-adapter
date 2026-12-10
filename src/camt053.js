import { formatCents, parseDecimalToCents } from './pain001.js';

function escapeXml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

// Accepts either a flat tx array or a pain-to-ton manifest object.
export function normalizeStatementInput(input) {
  if (Array.isArray(input)) return input;
  if (input && Array.isArray(input.batches)) {
    const flat = [];
    for (const batch of input.batches) {
      for (const t of batch.transfers || []) {
        flat.push({
          endToEndId: t.endToEndId,
          fiatCurrency: t.fiatCurrency,
          fiatAmount: t.fiatAmount,
          amountGram: t.amountGram,
          destination: t.destination,
          tonTxHash: t.tonTxHash || batch.payloadHash,
          direction: 'DBIT',
        });
      }
    }
    return flat;
  }
  throw new Error('Expected an array of TON transactions or a pain-to-ton batch manifest');
}

// Generates an ISO 20022 camt.053.001.02 statement from settled TON transactions.
export function generateCamt053(rawInput, options = {}) {
  const transactions = normalizeStatementInput(rawInput);
  const stmtId = options.stmtId || `TON-STMT-${Date.now()}`;
  const createdAt = options.createdAt || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const accountId = options.accountId || 'TON-TREASURY-001';
  const currency = options.currency || 'USD';
  const openingCents = parseDecimalToCents(options.openingBalance || '0.00');
  const bookingDate = createdAt.slice(0, 10);

  let runningCents = openingCents;
  let creditCount = 0;
  let debitCount = 0;
  let creditSum = 0n;
  let debitSum = 0n;
  const entryBlocks = [];

  for (const tx of transactions) {
    const cents = parseDecimalToCents(tx.fiatAmount || '0.00');
    const indicator = tx.direction === 'CRDT' ? 'CRDT' : 'DBIT';
    if (indicator === 'CRDT') {
      runningCents += cents;
      creditCount += 1;
      creditSum += cents;
    } else {
      runningCents -= cents;
      debitCount += 1;
      debitSum += cents;
    }

    entryBlocks.push(`      <Ntry>
        <Amt Ccy="${escapeXml(tx.fiatCurrency || currency)}">${formatCents(cents)}</Amt>
        <CdtDbtInd>${indicator}</CdtDbtInd>
        <Sts>BOOK</Sts>
        <BookgDt><Dt>${escapeXml(tx.bookingDate || bookingDate)}</Dt></BookgDt>
        <ValDt><Dt>${escapeXml(tx.bookingDate || bookingDate)}</Dt></ValDt>
        <AcctSvcrRef>${escapeXml(tx.tonTxHash || '')}</AcctSvcrRef>
        <NtryDtls>
          <TxDtls>
            <Refs>
              <EndToEndId>${escapeXml(tx.endToEndId || 'NOTPROVIDED')}</EndToEndId>
              <TxId>${escapeXml(tx.tonTxHash || '')}</TxId>
            </Refs>
            <RmtInf>
              <Ustrd>${escapeXml(`TON ${tx.amountGram || '0'} GRAM -> ${tx.destination || ''}`)}</Ustrd>
            </RmtInf>
          </TxDtls>
        </NtryDtls>
      </Ntry>`);
  }

  const openInd = openingCents >= 0n ? 'CRDT' : 'DBIT';
  const closeInd = runningCents >= 0n ? 'CRDT' : 'DBIT';
  const absOpen = openingCents < 0n ? -openingCents : openingCents;
  const absClose = runningCents < 0n ? -runningCents : runningCents;

  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
  <BkToCstmrStmt>
    <GrpHdr>
      <MsgId>${escapeXml(stmtId)}</MsgId>
      <CreDtTm>${escapeXml(createdAt)}</CreDtTm>
    </GrpHdr>
    <Stmt>
      <Id>${escapeXml(stmtId)}</Id>
      <CreDtTm>${escapeXml(createdAt)}</CreDtTm>
      <Acct>
        <Id>
          <Othr>
            <Id>${escapeXml(accountId)}</Id>
          </Othr>
        </Id>
        <Ccy>${escapeXml(currency)}</Ccy>
      </Acct>
      <Bal>
        <Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="${escapeXml(currency)}">${formatCents(absOpen)}</Amt>
        <CdtDbtInd>${openInd}</CdtDbtInd>
        <Dt><Dt>${escapeXml(bookingDate)}</Dt></Dt>
      </Bal>
      <Bal>
        <Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="${escapeXml(currency)}">${formatCents(absClose)}</Amt>
        <CdtDbtInd>${closeInd}</CdtDbtInd>
        <Dt><Dt>${escapeXml(bookingDate)}</Dt></Dt>
      </Bal>
      <TxsSummry>
        <TtlNtries><NbOfNtries>${transactions.length}</NbOfNtries></TtlNtries>
        <TtlCdtNtries><NbOfNtries>${creditCount}</NbOfNtries><Sum>${formatCents(creditSum)}</Sum></TtlCdtNtries>
        <TtlDbtNtries><NbOfNtries>${debitCount}</NbOfNtries><Sum>${formatCents(debitSum)}</Sum></TtlDbtNtries>
      </TxsSummry>
${entryBlocks.join('\n')}
    </Stmt>
  </BkToCstmrStmt>
</Document>
`;
}
