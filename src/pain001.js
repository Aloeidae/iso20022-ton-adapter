// Parses decimal strings into integer minor units (cents) without floats.
export function parseDecimalToCents(raw) {
  const clean = String(raw || '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(clean)) {
    throw new Error(`Invalid monetary amount: ${raw}`);
  }
  const [whole, frac = ''] = clean.split('.');
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
}

export function formatCents(cents) {
  const val = BigInt(cents);
  const sign = val < 0n ? '-' : '';
  const abs = val < 0n ? -val : val;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

function decodeXml(str) {
  return str
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'");
}

// Matches optional XML namespace prefixes like <ns0:GrpHdr> or <p:InstdAmt>.
function extractTag(xml, tag) {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${tag}>`);
  const match = xml.match(re);
  return match ? decodeXml(match[1].trim()) : '';
}

function extractAllBlocks(xml, tag) {
  const re = new RegExp(
    `<(?:[A-Za-z0-9_-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${tag}>`,
    'g'
  );
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    out.push(m[1]);
  }
  return out;
}

const TON_ADDR_RE = /\b((?:EQ|UQ|kQ|0Q)[A-Za-z0-9_-]{46})\b/;
const TON_DNS_RE = /\b([a-z0-9-]{4,63}\.ton)\b/i;

function resolveTonDestination(txXml, addressMap = {}) {
  const cdtrAcct = extractTag(txXml, 'CdtrAcct');
  const rawAcct = extractTag(cdtrAcct, 'IBAN') || extractTag(extractTag(cdtrAcct, 'Othr'), 'Id');
  const ustrd = extractTag(extractTag(txXml, 'RmtInf'), 'Ustrd');

  if (rawAcct && addressMap[rawAcct]) {
    return { accountRef: rawAcct, destination: addressMap[rawAcct] };
  }
  if (TON_ADDR_RE.test(rawAcct)) {
    return { accountRef: rawAcct, destination: rawAcct.match(TON_ADDR_RE)[1] };
  }
  if (TON_DNS_RE.test(rawAcct)) {
    return { accountRef: rawAcct, destination: rawAcct.match(TON_DNS_RE)[1].toLowerCase() };
  }
  if (TON_ADDR_RE.test(ustrd)) {
    return { accountRef: rawAcct, destination: ustrd.match(TON_ADDR_RE)[1] };
  }
  if (TON_DNS_RE.test(ustrd)) {
    return { accountRef: rawAcct, destination: ustrd.match(TON_DNS_RE)[1].toLowerCase() };
  }
  return { accountRef: rawAcct, destination: '' };
}

export function parsePain001(xml, options = {}) {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(String(xml || ''))) {
    throw new Error('XML DOCTYPE/ENTITY declarations are rejected for security');
  }
  const addressMap = options.addressMap || {};
  const grpHdr = extractTag(xml, 'GrpHdr');
  if (!grpHdr) {
    throw new Error('Missing ISO 20022 GrpHdr element');
  }

  const msgId = extractTag(grpHdr, 'MsgId');
  const createdAt = extractTag(grpHdr, 'CreDtTm');
  const expectedCount = Number(extractTag(grpHdr, 'NbOfTxs') || 0);
  const ctrlSumRaw = extractTag(grpHdr, 'CtrlSum');
  const expectedCtrlSumCents = ctrlSumRaw ? parseDecimalToCents(ctrlSumRaw) : null;
  const initiatingParty = extractTag(extractTag(grpHdr, 'InitgPty'), 'Nm');

  const pmtInfBlocks = extractAllBlocks(xml, 'PmtInf');
  const payments = [];
  const seenEndToEnd = new Set();

  for (const pmtBlock of pmtInfBlocks) {
    const pmtInfId = extractTag(pmtBlock, 'PmtInfId');
    const pmtExpectedCount = Number(extractTag(pmtBlock, 'NbOfTxs') || 0);
    const pmtCtrlSumRaw = extractTag(pmtBlock, 'CtrlSum');
    const pmtExpectedSum = pmtCtrlSumRaw ? parseDecimalToCents(pmtCtrlSumRaw) : null;
    // pain.001.001.09 wraps ReqdExctnDt in <Dt>; pain.001.001.03 uses direct text.
    const rawExecDate = extractTag(pmtBlock, 'ReqdExctnDt');
    const execDate = extractTag(rawExecDate, 'Dt') || rawExecDate;
    const debtorName = extractTag(extractTag(pmtBlock, 'Dbtr'), 'Nm');
    const txBlocks = extractAllBlocks(pmtBlock, 'CdtTrfTxInf');
    let pmtBlockSum = 0n;

    for (const txXml of txBlocks) {
      const endToEndId = extractTag(extractTag(txXml, 'PmtId'), 'EndToEndId');
      if (endToEndId && endToEndId !== 'NOTPROVIDED') {
        if (seenEndToEnd.has(endToEndId)) {
          throw new Error(`Duplicate EndToEndId detected: ${endToEndId}`);
        }
        seenEndToEnd.add(endToEndId);
      }

      const amtMatch = txXml.match(
        /<(?:[A-Za-z0-9_-]+:)?InstdAmt\s+Ccy="([A-Z]{3})">([^<]+)<\/(?:[A-Za-z0-9_-]+:)?InstdAmt>/
      );
      if (!amtMatch) {
        throw new Error(`Missing InstdAmt for EndToEndId ${endToEndId || '(unknown)'}`);
      }
      const currency = amtMatch[1];
      const amountCents = parseDecimalToCents(amtMatch[2]);
      if (amountCents <= 0n) {
        throw new Error(`Non-positive InstdAmt for EndToEndId ${endToEndId || '(unknown)'}`);
      }

      const creditorName = extractTag(extractTag(txXml, 'Cdtr'), 'Nm');
      const remittance = extractTag(extractTag(txXml, 'RmtInf'), 'Ustrd');
      const { accountRef, destination } = resolveTonDestination(txXml, addressMap);

      pmtBlockSum += amountCents;
      payments.push({
        pmtInfId,
        execDate,
        debtorName,
        endToEndId,
        currency,
        amountCents: Number(amountCents),
        amountFormatted: formatCents(amountCents),
        creditorName,
        accountRef,
        tonDestination: destination,
        remittance,
      });
    }

    if (pmtExpectedCount > 0 && txBlocks.length !== pmtExpectedCount) {
      throw new Error(`PmtInf ${pmtInfId} NbOfTxs mismatch: header=${pmtExpectedCount}, parsed=${txBlocks.length}`);
    }
    if (pmtExpectedSum !== null && pmtBlockSum !== pmtExpectedSum) {
      throw new Error(
        `PmtInf ${pmtInfId} CtrlSum mismatch: header=${formatCents(pmtExpectedSum)}, parsed=${formatCents(pmtBlockSum)}`
      );
    }
  }

  if (expectedCount > 0 && payments.length !== expectedCount) {
    throw new Error(`NbOfTxs mismatch: header=${expectedCount}, parsed=${payments.length}`);
  }

  const actualSumCents = payments.reduce((acc, p) => acc + BigInt(p.amountCents), 0n);
  if (expectedCtrlSumCents !== null && actualSumCents !== expectedCtrlSumCents) {
    throw new Error(
      `CtrlSum mismatch: header=${formatCents(expectedCtrlSumCents)}, parsed=${formatCents(actualSumCents)}`
    );
  }

  return {
    msgId,
    createdAt,
    initiatingParty,
    txCount: payments.length,
    ctrlSumCents: Number(actualSumCents),
    ctrlSumFormatted: formatCents(actualSumCents),
    payments,
  };
}
