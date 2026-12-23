// Pure ES module core for EU E-Invoice Batch Reconciler (XRechnung / Factur-X CII & UBL / Peppol).
// Zero DOMParser dependency, zero network calls — works identically in Node and browsers.

export const FREE_PREVIEW_LIMIT = 5;

export function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripXmlNoise(xmlString) {
  return String(xmlString || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '');
}

function extractFirstBlock(xml, localName) {
  const re = new RegExp(`<(?:[\\w.-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${localName}>`, 'i');
  const m = re.exec(xml);
  return m ? m[1] : '';
}

function extractAllBlocks(xml, localName) {
  const re = new RegExp(`<(?:[\\w.-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${localName}>`, 'gi');
  const blocks = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    blocks.push(m[1]);
  }
  return blocks;
}

function extractFirstTagText(xml, localName) {
  if (!xml) return '';
  const re = new RegExp(`<(?:[\\w.-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${localName}>`, 'i');
  const m = re.exec(xml);
  if (!m) return '';
  return decodeXmlEntities(m[1]).replace(/\s+/g, ' ').trim();
}

function extractFirstAttr(xml, localName, attrName) {
  if (!xml) return '';
  const re = new RegExp(`<(?:[\\w.-]+:)?${localName}\\b[^>]*\\b${attrName}\\s*=\\s*["']([^"']+)["']`, 'i');
  const m = re.exec(xml);
  return m ? decodeXmlEntities(m[1]).trim() : '';
}

function parseAmount(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().replace(/\s+/g, '');
  if (!s) return null;
  const num = Number(s);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : null;
}

function formatCiiDate(raw) {
  const clean = String(raw || '').trim();
  if (/^\d{8}$/.test(clean)) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return clean;
}

export function fnv1aHex(str) {
  let hash = 0x811c9dc5;
  const input = String(str || '');
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function detectInvoiceFormat(xmlString) {
  const xml = stripXmlNoise(xmlString);
  if (/CrossIndustryInvoice|urn:un:unece:uncefact:data:standard:CrossIndustryInvoice/i.test(xml)) {
    return 'CII';
  }
  if (
    /urn:oasis:names:specification:ubl:schema:xsd:(?:Invoice|CreditNote)-2/i.test(xml) ||
    (/<(?:[\w.-]+:)?(?:Invoice|CreditNote)\b/i.test(xml) && /<(?:cbc|cac):/i.test(xml))
  ) {
    return 'UBL';
  }
  return 'UNKNOWN';
}

function parseCii(xml) {
  const exch = extractFirstBlock(xml, 'ExchangedDocument');
  const trade = extractFirstBlock(xml, 'SupplyChainTradeTransaction');
  const agree = extractFirstBlock(trade, 'ApplicableHeaderTradeAgreement');
  const settle = extractFirstBlock(trade, 'ApplicableHeaderTradeSettlement');
  const seller = extractFirstBlock(agree, 'SellerTradeParty');
  const buyer = extractFirstBlock(agree, 'BuyerTradeParty');
  const sum = extractFirstBlock(settle, 'SpecifiedTradeSettlementHeaderMonetarySummation');

  const issueBlock = extractFirstBlock(exch, 'IssueDateTime');
  const payTerms = extractFirstBlock(settle, 'SpecifiedTradePaymentTerms');
  const dueBlock = extractFirstBlock(payTerms, 'DueDateDateTime');

  const sellerTaxReg = extractFirstBlock(seller, 'SpecifiedTaxRegistration');
  const buyerTaxReg = extractFirstBlock(buyer, 'SpecifiedTaxRegistration');

  const taxBlocks = extractAllBlocks(settle, 'ApplicableTradeTax');
  const taxSubtotals = taxBlocks.map((tb) => ({
    rate: parseAmount(extractFirstTagText(tb, 'RateApplicablePercent')),
    taxableAmount: parseAmount(extractFirstTagText(tb, 'BasisAmount')),
    taxAmount: parseAmount(extractFirstTagText(tb, 'CalculatedAmount')),
  }));

  return {
    invoiceNumber: extractFirstTagText(exch, 'ID'),
    issueDate: formatCiiDate(extractFirstTagText(issueBlock, 'DateTimeString')),
    dueDate: formatCiiDate(extractFirstTagText(dueBlock, 'DateTimeString')),
    currency: extractFirstTagText(settle, 'InvoiceCurrencyCode') || extractFirstAttr(sum, 'TaxTotalAmount', 'currencyID'),
    sellerName: extractFirstTagText(seller, 'Name'),
    sellerVatId: extractFirstTagText(sellerTaxReg, 'ID'),
    buyerName: extractFirstTagText(buyer, 'Name'),
    buyerVatId: extractFirstTagText(buyerTaxReg, 'ID'),
    lineCount: extractAllBlocks(trade, 'IncludedSupplyChainTradeLineItem').length,
    lineExtensionTotal: parseAmount(extractFirstTagText(sum, 'LineTotalAmount')),
    netTotal: parseAmount(extractFirstTagText(sum, 'TaxBasisTotalAmount')),
    taxTotal: parseAmount(extractFirstTagText(sum, 'TaxTotalAmount')),
    grossTotal: parseAmount(extractFirstTagText(sum, 'GrandTotalAmount')),
    taxSubtotals,
  };
}

function parseUbl(xml) {
  const withoutLines = xml.replace(/<(?:[\w.-]+:)?(?:InvoiceLine|CreditNoteLine)(?:\s[^>]*)?>[\s\S]*?<\/(?:[\w.-]+:)?(?:InvoiceLine|CreditNoteLine)>/gi, '');
  const sellerParty = extractFirstBlock(extractFirstBlock(withoutLines, 'AccountingSupplierParty'), 'Party');
  const buyerParty = extractFirstBlock(extractFirstBlock(withoutLines, 'AccountingCustomerParty'), 'Party');
  const sellerLegal = extractFirstBlock(sellerParty, 'PartyLegalEntity');
  const buyerLegal = extractFirstBlock(buyerParty, 'PartyLegalEntity');
  const sellerTax = extractFirstBlock(sellerParty, 'PartyTaxScheme');
  const buyerTax = extractFirstBlock(buyerParty, 'PartyTaxScheme');
  const taxTotalBlock = extractFirstBlock(withoutLines, 'TaxTotal');
  const monetary = extractFirstBlock(withoutLines, 'LegalMonetaryTotal');

  const subBlocks = extractAllBlocks(taxTotalBlock, 'TaxSubtotal');
  const taxSubtotals = subBlocks.map((sb) => ({
    rate: parseAmount(extractFirstTagText(extractFirstBlock(sb, 'TaxCategory'), 'Percent')),
    taxableAmount: parseAmount(extractFirstTagText(sb, 'TaxableAmount')),
    taxAmount: parseAmount(extractFirstTagText(sb, 'TaxAmount')),
  }));

  return {
    invoiceNumber: extractFirstTagText(withoutLines, 'ID'),
    issueDate: extractFirstTagText(withoutLines, 'IssueDate'),
    dueDate: extractFirstTagText(withoutLines, 'DueDate'),
    currency: extractFirstTagText(withoutLines, 'DocumentCurrencyCode') || extractFirstAttr(monetary, 'PayableAmount', 'currencyID'),
    sellerName: extractFirstTagText(sellerLegal, 'RegistrationName') || extractFirstTagText(extractFirstBlock(sellerParty, 'PartyName'), 'Name'),
    sellerVatId: extractFirstTagText(sellerTax, 'CompanyID'),
    buyerName: extractFirstTagText(buyerLegal, 'RegistrationName') || extractFirstTagText(extractFirstBlock(buyerParty, 'PartyName'), 'Name'),
    buyerVatId: extractFirstTagText(buyerTax, 'CompanyID'),
    lineCount: extractAllBlocks(xml, 'InvoiceLine').length + extractAllBlocks(xml, 'CreditNoteLine').length,
    lineExtensionTotal: parseAmount(extractFirstTagText(monetary, 'LineExtensionAmount')),
    netTotal: parseAmount(extractFirstTagText(monetary, 'TaxExclusiveAmount')),
    taxTotal: parseAmount(extractFirstTagText(taxTotalBlock, 'TaxAmount')),
    grossTotal: parseAmount(extractFirstTagText(monetary, 'TaxInclusiveAmount')) ?? parseAmount(extractFirstTagText(monetary, 'PayableAmount')),
    taxSubtotals,
  };
}

export function parseEuInvoiceXml(xmlString, fileName = '') {
  const raw = String(xmlString || '');
  const xml = stripXmlNoise(raw);
  const format = detectInvoiceFormat(xml);
  const originalHash = fnv1aHex(raw);
  const warnings = [];

  if (format === 'UNKNOWN') {
    return {
      fileName: fileName || 'unknown.xml',
      originalHash,
      format,
      invoiceNumber: '', issueDate: '', dueDate: '', currency: '',
      sellerName: '', sellerVatId: '', buyerName: '', buyerVatId: '',
      lineCount: 0, lineExtensionTotal: null, netTotal: null,
      taxTotal: null, grossTotal: null, taxSubtotals: [],
      mathDiff: null, en16931Valid: false,
      warnings: ['Unrecognized XML format (expected CII XRechnung/Factur-X or UBL 2.1/Peppol).'],
    };
  }

  const parsed = format === 'CII' ? parseCii(xml) : parseUbl(xml);
  let mathDiff = null;
  let en16931Valid = false;

  if (parsed.netTotal !== null && parsed.taxTotal !== null && parsed.grossTotal !== null) {
    mathDiff = Number(((parsed.netTotal + parsed.taxTotal) - parsed.grossTotal).toFixed(2));
    en16931Valid = Math.abs(mathDiff) <= 0.02;
    if (!en16931Valid) {
      warnings.push(`EN 16931 math mismatch: net (${parsed.netTotal}) + tax (${parsed.taxTotal}) != gross (${parsed.grossTotal}), diff ${mathDiff}.`);
    }
  } else {
    warnings.push('Missing one or more required totals (net/tax/gross) for EN 16931 math check.');
  }

  if (!parsed.invoiceNumber) warnings.push('Missing invoice number.');
  if (!parsed.issueDate) warnings.push('Missing issue date.');

  return {
    fileName: fileName || `${parsed.invoiceNumber || 'invoice'}.xml`,
    originalHash,
    format,
    ...parsed,
    mathDiff,
    en16931Valid,
    warnings,
  };
}

function sanitizeSegment(value, fallback = 'unknown') {
  const cleaned = String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || fallback;
}

export function buildGobdRenameManifest(parsedInvoices = []) {
  const used = new Set();
  return parsedInvoices.map((inv, idx) => {
    const datePart = /^\d{4}-\d{2}-\d{2}$/.test(inv.issueDate || '') ? inv.issueDate : '0000-00-00';
    const sellerPart = sanitizeSegment(inv.sellerName, 'seller');
    const numPart = sanitizeSegment(inv.invoiceNumber, `inv-${idx + 1}`);
    const base = `${datePart}_${sellerPart}_${numPart}`;
    let archiveFileName = `${base}.xml`;
    let n = 2;
    while (used.has(archiveFileName.toLowerCase())) {
      archiveFileName = `${base}_${n}.xml`;
      n++;
    }
    used.add(archiveFileName.toLowerCase());
    return {
      originalFileName: inv.fileName || `invoice-${idx + 1}.xml`,
      originalHash: inv.originalHash || '',
      archiveFileName,
      format: inv.format || 'UNKNOWN',
      invoiceDate: inv.issueDate || '',
      invoiceNumber: inv.invoiceNumber || '',
      sellerName: inv.sellerName || '',
      immutableOriginalKept: true,
      note: 'Original XML preserved untouched for GoBD/EU archiving compliance.',
    };
  });
}

function sanitizeFormula(value) {
  const str = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
}

function escapeCsvCell(value) {
  const safe = sanitizeFormula(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function exportReconciliationCsv(parsedInvoices = []) {
  const headers = [
    'OriginalFile', 'ArchiveName', 'Format', 'InvoiceNumber', 'IssueDate', 'DueDate',
    'Currency', 'SellerName', 'SellerVatId', 'BuyerName', 'BuyerVatId',
    'Lines', 'NetTotal', 'TaxTotal', 'GrossTotal', 'MathDiff', 'EN16931Valid', 'Warnings', 'OriginalHash',
  ];
  const manifest = buildGobdRenameManifest(parsedInvoices);
  const rows = [headers.map(escapeCsvCell).join(',')];
  parsedInvoices.forEach((inv, idx) => {
    const m = manifest[idx];
    rows.push([
      inv.fileName, m.archiveFileName, inv.format, inv.invoiceNumber, inv.issueDate, inv.dueDate,
      inv.currency, inv.sellerName, inv.sellerVatId, inv.buyerName, inv.buyerVatId,
      inv.lineCount ?? '', inv.netTotal ?? '', inv.taxTotal ?? '', inv.grossTotal ?? '',
      inv.mathDiff ?? '', inv.en16931Valid ? 'PASS' : 'FAIL',
      (inv.warnings || []).join(' | '), inv.originalHash || '',
    ].map(escapeCsvCell).join(','));
  });
  return `\uFEFF${rows.join('\r\n')}`;
}

function ssCell(val, type = 'String') {
  if (type === 'Number' && typeof val === 'number' && Number.isFinite(val)) {
    return `<Cell><Data ss:Type="Number">${val}</Data></Cell>`;
  }
  return `<Cell><Data ss:Type="String">${escapeXml(sanitizeFormula(val))}</Data></Cell>`;
}

export function exportReconciliationXls(parsedInvoices = []) {
  const manifest = buildGobdRenameManifest(parsedInvoices);
  const recHeaders = [
    'OriginalFile', 'ArchiveName', 'Format', 'InvoiceNumber', 'IssueDate', 'DueDate',
    'Currency', 'SellerName', 'SellerVatId', 'NetTotal', 'TaxTotal', 'GrossTotal',
    'MathDiff', 'EN16931Valid', 'Warnings',
  ];
  const recRows = [
    `<Row>${recHeaders.map((h) => ssCell(h)).join('')}</Row>`,
    ...parsedInvoices.map((inv, idx) => `<Row>${[
      ssCell(inv.fileName), ssCell(manifest[idx].archiveFileName), ssCell(inv.format),
      ssCell(inv.invoiceNumber), ssCell(inv.issueDate), ssCell(inv.dueDate),
      ssCell(inv.currency), ssCell(inv.sellerName), ssCell(inv.sellerVatId),
      ssCell(inv.netTotal, inv.netTotal === null ? 'String' : 'Number'),
      ssCell(inv.taxTotal, inv.taxTotal === null ? 'String' : 'Number'),
      ssCell(inv.grossTotal, inv.grossTotal === null ? 'String' : 'Number'),
      ssCell(inv.mathDiff, inv.mathDiff === null ? 'String' : 'Number'),
      ssCell(inv.en16931Valid ? 'PASS' : 'FAIL'),
      ssCell((inv.warnings || []).join(' | ')),
    ].join('')}</Row>`),
  ];
  const manHeaders = ['OriginalFile', 'OriginalHash', 'ArchiveName', 'Format', 'InvoiceDate', 'InvoiceNumber', 'ImmutableOriginalKept', 'Note'];
  const manRows = [
    `<Row>${manHeaders.map((h) => ssCell(h)).join('')}</Row>`,
    ...manifest.map((m) => `<Row>${[
      ssCell(m.originalFileName), ssCell(m.originalHash), ssCell(m.archiveFileName),
      ssCell(m.format), ssCell(m.invoiceDate), ssCell(m.invoiceNumber),
      ssCell(m.immutableOriginalKept ? 'YES' : 'NO'), ssCell(m.note),
    ].join('')}</Row>`),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\n<Worksheet ss:Name="Reconciliation"><Table>${recRows.join('')}</Table></Worksheet>\n<Worksheet ss:Name="GoBD Rename Manifest"><Table>${manRows.join('')}</Table></Worksheet>\n</Workbook>`;
}
