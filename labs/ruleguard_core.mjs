/**
 * PolyYield RuleGuard Core — Pure ES module (Node & Browser, zero dependencies).
 * Informational analytics only — NOT financial or betting advice.
 */

const DAY_COUNT_YEAR = 365;

function toFinite(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function roundTo(value, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function calculateLpNetYield({
  grossRewardUsd = 0,
  poolShare = 0,
  capitalUsd = 0,
  daysActive = 0,
  estimatedImpermanentLossUsd = 0,
  gasAndFeesUsd = 0,
} = {}) {
  const reward = Math.max(0, toFinite(grossRewardUsd));
  const share = Math.max(0, Math.min(1, toFinite(poolShare)));
  const capital = Math.max(0, toFinite(capitalUsd));
  const days = Math.max(0, toFinite(daysActive));
  const ilUsd = Math.max(0, toFinite(estimatedImpermanentLossUsd));
  const gasUsd = Math.max(0, toFinite(gasAndFeesUsd));

  const grossYieldUsd = reward * share;
  const totalCostUsd = ilUsd + gasUsd;
  const netYieldUsd = grossYieldUsd - totalCostUsd;

  const grossAprPct =
    capital > 0 && days > 0 ? (grossYieldUsd / capital) * (DAY_COUNT_YEAR / days) * 100 : 0;
  const netAprPct =
    capital > 0 && days > 0 ? (netYieldUsd / capital) * (DAY_COUNT_YEAR / days) * 100 : 0;

  const dailyGross = days > 0 ? grossYieldUsd / days : 0;
  let breakevenDays = null;
  if (totalCostUsd === 0 && dailyGross >= 0) {
    breakevenDays = 0;
  } else if (dailyGross > 0) {
    breakevenDays = roundTo(totalCostUsd / dailyGross, 2);
  }

  const lossRatio = grossYieldUsd > 0 ? totalCostUsd / grossYieldUsd : totalCostUsd > 0 ? Infinity : 0;
  let riskBand = 'low';
  if (netYieldUsd < 0) {
    riskBand = 'negative';
  } else if (lossRatio >= 0.6 || (breakevenDays !== null && breakevenDays > 30)) {
    riskBand = 'elevated';
  } else if (lossRatio >= 0.25 || (breakevenDays !== null && breakevenDays > 10)) {
    riskBand = 'moderate';
  }

  return {
    grossYieldUsd: roundTo(grossYieldUsd, 4),
    netYieldUsd: roundTo(netYieldUsd, 4),
    grossAprPct: roundTo(grossAprPct, 2),
    netAprPct: roundTo(netAprPct, 2),
    breakevenDays,
    riskBand,
  };
}

const HAZARD_RULES = [
  {
    id: 'sole_discretion',
    severity: 'high',
    message: 'Unbounded sole-discretion resolution phrase detected.',
    test: (text) => /\bsole\s+discretion\b|\bat\s+our\s+discretion\b|\badministrator\s+discretion\b/i.test(text),
  },
  {
    id: 'subjective_consensus',
    severity: 'high',
    message: 'Subjective consensus or social-media resolution wording detected.',
    test: (text) => /\bconsensus\b|\bsocial\s+media\b|\bpublic\s+sentiment\b|\bcrowd\s+judgment\b/i.test(text),
  },
  {
    id: 'retroactive_change',
    severity: 'high',
    message: 'Retroactive rule modification or post-launch amendment clause detected.',
    test: (text) => /\bretroactiv(e|ely)\b|\bmay\s+amend\b|\bmodify\s+after\b|\bchange\s+after\b/i.test(text),
  },
  {
    id: 'cancel_or_void_clause',
    severity: 'medium',
    message: 'Cancellation or voiding language found; confirm objective trigger.',
    test: (text) => /\bcancel(l?ed|lation)?\b|\bvoid(ed|s)?\b|\brefund\s+at\b/i.test(text),
  },
  {
    id: 'missing_utc_timezone',
    severity: 'medium',
    message: 'No explicit UTC/GMT/+00:00 timezone marker found in resolution rules.',
    test: (text) => !(/\bUTC\b|\bGMT\b|\+00:00|\d{2}:\d{2}Z\b/i.test(text)),
  },
  {
    id: 'missing_source_url',
    severity: 'medium',
    message: 'No canonical http(s) settlement source URL found.',
    test: (text) => !(/https?:\/\/[^\s]+/i.test(text)),
  },
  {
    id: 'rounding_mismatch',
    severity: 'medium',
    message: 'Rounding mismatch or unspecified rounding rule on numeric settlement.',
    test: (text) => {
      const hasConflict = /\bround\s+up\b/i.test(text) && /\bround\s+down\b/i.test(text);
      const hasMismatch = /\brounding\s+mismatch\b|\bround\s+as\s+deemed\b/i.test(text);
      const mentionsNumeric = /\b(price|decimal|index|threshold|percentage|ratio)\b/i.test(text);
      const hasExplicitRule = /\bround(s|ed|ing)?\s+(half\s+up|half\s+even|to\s+\d+\s+decimal)/i.test(text);
      return hasConflict || hasMismatch || (mentionsNumeric && !hasExplicitRule);
    },
  },
  {
    id: 'multi_source_conflict',
    severity: 'medium',
    message: 'Multiple sources referenced without explicit primary/precedence tie-break.',
    test: (text) => {
      const mentionsMultiple = /\bmultiple\s+sources\b|\bbackup\s+(source|feed)\b|\bor\s+any\s+other\s+source\b/i.test(text);
      const hasPrecedence = /\bprecedence\b|\btie-?break\b|\bfallback\s+order\b/i.test(text);
      return mentionsMultiple && !hasPrecedence;
    },
  },
];

export async function computeSha256Hex(text) {
  const input = String(text ?? '');
  const encoder = new TextEncoder();
  const bytes = encoder.encode(input);
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(bytes).digest('hex');
}

function normalizeText(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').trim();
}

function buildLineDiffSummary(previousText, currentText) {
  const prevLines = previousText ? previousText.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const currLines = currentText ? currentText.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const prevCounts = new Map();
  for (const line of prevLines) prevCounts.set(line, (prevCounts.get(line) || 0) + 1);
  const currCounts = new Map();
  for (const line of currLines) currCounts.set(line, (currCounts.get(line) || 0) + 1);

  const addedLines = [];
  for (const [line, count] of currCounts.entries()) {
    const diff = count - (prevCounts.get(line) || 0);
    for (let i = 0; i < diff; i += 1) addedLines.push(line);
  }
  const removedLines = [];
  for (const [line, count] of prevCounts.entries()) {
    const diff = count - (currCounts.get(line) || 0);
    for (let i = 0; i < diff; i += 1) removedLines.push(line);
  }

  return {
    addedLines,
    removedLines,
    addedCount: addedLines.length,
    removedCount: removedLines.length,
  };
}

export async function auditMarketResolutionRules(currentText, previousText = '') {
  const normCurr = normalizeText(currentText);
  const normPrev = normalizeText(previousText);
  const hasPrevious = normPrev.length > 0;

  const hazards = [];
  if (normCurr.length > 0) {
    for (const rule of HAZARD_RULES) {
      if (rule.test(normCurr)) {
        hazards.push({ id: rule.id, severity: rule.severity, message: rule.message });
      }
    }
  }

  const currentHash = await computeSha256Hex(normCurr);
  const previousHash = hasPrevious ? await computeSha256Hex(normPrev) : null;
  const changed = hasPrevious ? previousHash !== currentHash : false;
  const lineDiffSummary = buildLineDiffSummary(hasPrevious ? normPrev : '', normCurr);

  const hasHigh = hazards.some((h) => h.severity === 'high');
  const severity = hasHigh ? 'high' : hazards.length > 0 ? 'medium' : 'clear';

  return {
    hazards,
    hazardCount: hazards.length,
    severity,
    previousHash,
    currentHash,
    changed,
    lineDiffSummary,
  };
}
