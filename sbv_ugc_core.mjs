// Pure ES module core for Amazon SBV & Paid UGC Brief Checker.
// Zero network calls, zero external dependencies, Node & browser compatible.

export const DEFAULT_BANNED_TERMS = [
  '100% guaranteed',
  'guaranteed approval',
  'cure',
  'miracle',
  "amazon's choice",
  'best seller',
  '#1',
  'clinically proven',
  'free gift',
  'before and after',
];

const CODEC_TAGS = ['hvc1', 'hev1', 'dvh1', 'dva1', 'avc1', 'avc3', 'mp4v', 'av01', 'vp09'];
const HEVC_DOLBY_TAGS = new Set(['hvc1', 'hev1', 'dvh1', 'dva1', 'hevc']);

function readAscii(bytes, start, length) {
  let out = '';
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i++) {
    const code = bytes[i];
    out += code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
  }
  return out;
}

function readU32BE(bytes, offset) {
  if (offset + 4 > bytes.length) return 0;
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  ) >>> 0;
}

export function inspectMp4ContainerBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  let isIsoBmff = false;
  let majorBrand = '';
  const compatibleBrands = [];
  const codecSet = new Set();

  if (bytes.length >= 16) {
    const boxSize = readU32BE(bytes, 0);
    const boxType = readAscii(bytes, 4, 4);
    if (boxType === 'ftyp') {
      isIsoBmff = true;
      majorBrand = readAscii(bytes, 8, 4).trim();
      const boxEnd = boxSize === 0 ? bytes.length : Math.min(bytes.length, boxSize);
      for (let off = 16; off + 4 <= boxEnd; off += 4) {
        const brand = readAscii(bytes, off, 4).trim();
        if (brand && !compatibleBrands.includes(brand)) compatibleBrands.push(brand);
      }
    }
  }

  for (let i = 0; i + 4 <= bytes.length; i++) {
    const b0 = bytes[i];
    if (b0 !== 97 && b0 !== 100 && b0 !== 104 && b0 !== 109 && b0 !== 118) continue;
    const tag = readAscii(bytes, i, 4);
    if (CODEC_TAGS.includes(tag)) codecSet.add(tag);
  }

  const codecHints = Array.from(codecSet);
  const hevcOrDolbyRisk =
    HEVC_DOLBY_TAGS.has(majorBrand) ||
    compatibleBrands.some((b) => HEVC_DOLBY_TAGS.has(b)) ||
    codecHints.some((c) => HEVC_DOLBY_TAGS.has(c));

  const warning = hevcOrDolbyRisk
    ? 'Detected HEVC / Dolby Vision (hvc1/hev1/dvh1) container markers. iPhone 10-bit HEVC/Dolby Vision .MOV files may fail to decode or wash out in desktop browsers; transcode to H.264 (avc1) SDR MP4 before uploading.'
    : '';
  return { isIsoBmff, majorBrand, compatibleBrands, codecHints, hevcOrDolbyRisk, warning };
}

export function analyzeFramePixels(rgbaBytes, width, height) {
  const w = Math.max(0, Math.floor(Number(width) || 0));
  const h = Math.max(0, Math.floor(Number(height) || 0));
  if (!rgbaBytes || w === 0 || h === 0 || rgbaBytes.length < w * h * 4) {
    return {
      width: w, height: h, aspectRatio: 0, meanLuminance: 0,
      blackPixelRatio: 0, isBlackFrame: false, hasLetterboxBars: false,
      topBarMean: 0, bottomBarMean: 0, middleMean: 0,
    };
  }
  const totalPixels = w * h;
  let lumSum = 0;
  let blackPixels = 0;
  const rowMeans = new Float64Array(h);
  const rowDarkRatios = new Float64Array(h);

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    let rowDark = 0;
    const rowStart = y * w * 4;
    for (let x = 0; x < w; x++) {
      const idx = rowStart + x * 4;
      const lum = 0.2126 * rgbaBytes[idx] + 0.7152 * rgbaBytes[idx + 1] + 0.0722 * rgbaBytes[idx + 2];
      rowSum += lum;
      lumSum += lum;
      if (lum < 16) {
        blackPixels++;
        rowDark++;
      }
    }
    rowMeans[y] = rowSum / w;
    rowDarkRatios[y] = rowDark / w;
  }

  const barRows = Math.max(1, Math.floor(h * 0.08));
  let topSum = 0; let topDark = 0;
  let botSum = 0; let botDark = 0;
  for (let y = 0; y < barRows; y++) {
    topSum += rowMeans[y]; topDark += rowDarkRatios[y];
    botSum += rowMeans[h - 1 - y]; botDark += rowDarkRatios[h - 1 - y];
  }
  const midStart = Math.floor(h * 0.25);
  const midEnd = Math.max(midStart + 1, Math.ceil(h * 0.75));
  let midSum = 0;
  for (let y = midStart; y < midEnd; y++) midSum += rowMeans[y];

  const topBarMean = topSum / barRows;
  const bottomBarMean = botSum / barRows;
  const middleMean = midSum / (midEnd - midStart);
  const meanLuminance = lumSum / totalPixels;
  const blackPixelRatio = blackPixels / totalPixels;
  const isBlackFrame = blackPixelRatio >= 0.92 || meanLuminance < 12;
  const hasLetterboxBars =
    h >= 12 &&
    topBarMean < 18 && topDark / barRows >= 0.95 &&
    bottomBarMean < 18 && botDark / barRows >= 0.95 &&
    middleMean >= 30;

  return {
    width: w, height: h,
    aspectRatio: Number((w / h).toFixed(4)),
    meanLuminance: Number(meanLuminance.toFixed(2)),
    blackPixelRatio: Number(blackPixelRatio.toFixed(4)),
    isBlackFrame, hasLetterboxBars,
    topBarMean: Number(topBarMean.toFixed(2)),
    bottomBarMean: Number(bottomBarMean.toFixed(2)),
    middleMean: Number(middleMean.toFixed(2)),
  };
}

export function scanBriefBannedTerms(text, customTerms = DEFAULT_BANNED_TERMS) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return [];
  const hits = [];
  for (const term of customTerms) {
    const clean = String(term || '').trim();
    if (clean && lower.includes(clean.toLowerCase())) hits.push(clean);
  }
  return Array.from(new Set(hits));
}

export function auditAmazonSbvSpec({
  width = 0,
  height = 0,
  durationSec = 0,
  fileSizeMb = 0,
  hasAudio = true,
  codecRisk = false,
  firstFrameBlack = false,
  hasLetterboxBars = false,
  bannedTermsFound = [],
} = {}) {
  const ratio = width > 0 && height > 0 ? width / height : 0;
  const is16x9 = ratio > 0 && Math.abs(ratio - 16 / 9) <= 0.03;
  const minResOk = width >= 1280 && height >= 720;
  const recResOk = width >= 1920 && height >= 1080;
  const durOk = durationSec >= 6 && durationSec <= 45;
  const sizeOk = fileSizeMb > 0 && fileSizeMb <= 500;
  const banned = Array.isArray(bannedTermsFound) ? bannedTermsFound.filter(Boolean) : [];

  const checks = [
    {
      id: 'aspect_resolution',
      label: '16:9 Aspect Ratio & Resolution',
      status: is16x9 && minResOk ? 'PASS' : 'FAIL',
      detail: is16x9 && minResOk
        ? `${width}x${height} (${recResOk ? 'Full HD recommended' : 'HD minimum met'})`
        : `${width}x${height} — expected 16:9 and at least 1280x720 (1920x1080 recommended).`,
    },
    {
      id: 'duration',
      label: 'Duration (6–45 seconds)',
      status: durOk ? 'PASS' : 'FAIL',
      detail: `${Number(durationSec || 0).toFixed(1)}s ${durOk ? 'within SBV window' : '— SBV requires 6–45s'}.`,
    },
    {
      id: 'file_size',
      label: 'File Size (<= 500 MB)',
      status: sizeOk ? 'PASS' : 'FAIL',
      detail: `${Number(fileSizeMb || 0).toFixed(2)} MB ${sizeOk ? 'within limit' : '— expected >0 and <=500 MB'}.`,
    },
    {
      id: 'audio',
      label: 'Audio Track Presence',
      status: hasAudio ? 'PASS' : 'WARN',
      detail: hasAudio ? 'Audio stream detected.' : 'No audio detected (muted autoplay allowed, but captions/sound recommended).',
    },
    {
      id: 'codec_risk',
      label: 'Container / Codec Compatibility',
      status: codecRisk ? 'WARN' : 'PASS',
      detail: codecRisk ? 'HEVC/Dolby Vision markers detected; browser decode/color risk. Prefer H.264 (avc1) SDR.' : 'No HEVC/Dolby Vision risk detected.',
    },
    {
      id: 'first_frame',
      label: 'First Frame Visual Check',
      status: firstFrameBlack ? 'WARN' : 'PASS',
      detail: firstFrameBlack ? 'Opening frame looks black/blank; may hurt scroll-stop performance.' : 'Opening frame has visible luminance.',
    },
    {
      id: 'letterbox',
      label: 'Letterbox / Black Bars Check',
      status: hasLetterboxBars ? 'WARN' : 'PASS',
      detail: hasLetterboxBars ? 'Dark horizontal bars detected at top & bottom (avoid pillarboxing/letterboxing).' : 'No heavy letterbox bars detected.',
    },
    {
      id: 'banned_claims',
      label: 'Brief Copy / Claim Terms',
      status: banned.length > 0 ? 'FAIL' : 'PASS',
      detail: banned.length > 0 ? `Flagged terms: ${banned.join(', ')}` : 'No flagged claim phrases found in brief.',
    },
  ];

  const failCount = checks.filter((c) => c.status === 'FAIL').length;
  const warnCount = checks.filter((c) => c.status === 'WARN').length;
  const passedCount = checks.filter((c) => c.status === 'PASS').length;
  const overallStatus = failCount > 0 ? 'FAIL' : warnCount > 0 ? 'WARN' : 'PASS';

  return {
    overallStatus,
    passedCount,
    warnCount,
    failCount,
    checks,
    disclaimer: 'Technical spec & brief pre-check only — does NOT guarantee ad or platform approval.',
  };
}

export function estimateDecision1VideoTokens({
  durationSec = 30,
  fps = 1,
  highDetail = false,
  hasAudio = true,
  questionCount = 20,
} = {}) {
  const dur = Math.max(0, Number(durationSec) || 0);
  const frameRate = Math.max(0, Number(fps) || 0);
  const qCount = Math.max(0, Math.floor(Number(questionCount) || 0));
  const videoTokPerSec = frameRate * (highDetail ? 280 : 70);
  const audioTokPerSec = hasAudio ? 32 : 0;
  const totalTokens = Math.round(dur * (videoTokPerSec + audioTokPerSec) + qCount * 50);
  const exceeds16kGuard = totalTokens > 16000;
  const decision1Usd = Number(((totalTokens / 1e6) * 0.10).toFixed(6));

  // Stage-2 (gemini-3.5-flash-lite) escalation estimate assumes ~60%-85% trigger rate.
  // Baseline escalated clip (~1x video tokens + 400 reasoning/output tokens) at ~$0.25/$0.40 per 1M.
  const stage2PerEscalationUsd = ((totalTokens * 1.0) / 1e6) * 0.10 + (400 / 1e6) * 0.40;
  const stage2TriggerRateLow = 0.60;
  const stage2TriggerRateHigh = 0.85;
  const stage2TriggerRateMid = 0.725;
  const stage2FlashLiteLowUsd = Number((stage2PerEscalationUsd * stage2TriggerRateLow).toFixed(6));
  const stage2FlashLiteHighUsd = Number((stage2PerEscalationUsd * stage2TriggerRateHigh).toFixed(6));
  const estimatedStage2FlashLiteUsd = Number((stage2PerEscalationUsd * stage2TriggerRateMid).toFixed(6));
  const combinedCogsUsd = Number((decision1Usd + estimatedStage2FlashLiteUsd).toFixed(6));

  return {
    totalTokens,
    exceeds16kGuard,
    decision1Usd,
    stage2TriggerRateLow,
    stage2TriggerRateHigh,
    stage2FlashLiteLowUsd,
    stage2FlashLiteHighUsd,
    estimatedStage2FlashLiteUsd,
    combinedCogsUsd,
    combinedCogsLowUsd: Number((decision1Usd + stage2FlashLiteLowUsd).toFixed(6)),
    combinedCogsHighUsd: Number((decision1Usd + stage2FlashLiteHighUsd).toFixed(6)),
    stage2Note: 'Assumes realistic 60%-85% Stage-2 (gemini-3.5-flash-lite) escalation trigger rate.',
  };
}

export function buildDecision1BriefPayload({
  briefText = '',
  rules = [],
  model = 'gemini-decision-1',
} = {}) {
  const cleanRules = Array.isArray(rules)
    ? rules.map((r) => String(r || '').trim()).filter(Boolean)
    : [];
  const defaultRules = cleanRules.length > 0 ? cleanRules : [
    'Does the clip show the product clearly within the first 3 seconds?',
    'Is spoken or overlaid copy free of prohibited absolute claims?',
    'Does the ending include a clear single call-to-action?',
  ];
  return {
    model,
    stage: 'stage1_closed_rubric',
    context: String(briefText || '').trim(),
    questions: defaultRules.map((criterion, idx) => ({
      id: `q${idx + 1}`,
      type: 'boolean_yes_no',
      prompt: `Answer YES or NO only: ${criterion}`,
      criterion,
    })),
    guardrails: {
      maxContextTokens: 16000,
      escalationModel: 'gemini-3.5-flash-lite',
      stage2TriggerExpectation: '60%-85%',
    },
  };
}

function escapeCsvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export function exportUgcAuditCsv(rows = []) {
  const headers = ['File', 'Check', 'Status', 'Detail', 'CodecRisk', 'EstTokens', 'EstCogsUsd'];
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push([
      row.file || '',
      row.check || row.label || '',
      row.status || '',
      row.detail || '',
      row.codecRisk ? 'YES' : 'NO',
      row.estTokens ?? '',
      row.estCogsUsd ?? '',
    ].map(escapeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}
