/**
 * Industrial GEO Tools Core — Pure ES module (Node & Browser, zero dependencies).
 * Estimation only — consult a licensed customs broker or welding engineer.
 */

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function roundTo(value, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * IIW Carbon Equivalent (CEV_IIW):
 * C + Mn/6 + (Cr + Mo + V)/5 + (Ni + Cu)/15
 */
export function calcCevIiw(chem = {}) {
  const C = num(chem.C);
  const Mn = num(chem.Mn);
  const Cr = num(chem.Cr);
  const Mo = num(chem.Mo);
  const V = num(chem.V);
  const Ni = num(chem.Ni);
  const Cu = num(chem.Cu);
  return roundTo(C + Mn / 6 + (Cr + Mo + V) / 5 + (Ni + Cu) / 15, 4);
}

/**
 * Ito-Bessyo Weld Cracking Parameter (Pcm):
 * C + Si/30 + (Mn + Cu + Cr)/20 + Ni/60 + Mo/15 + V/10 + 5*B
 */
export function calcPcm(chem = {}) {
  const C = num(chem.C);
  const Si = num(chem.Si);
  const Mn = num(chem.Mn);
  const Cu = num(chem.Cu);
  const Cr = num(chem.Cr);
  const Ni = num(chem.Ni);
  const Mo = num(chem.Mo);
  const V = num(chem.V);
  const B = num(chem.B);
  return roundTo(C + Si / 30 + (Mn + Cu + Cr) / 20 + Ni / 60 + Mo / 15 + V / 10 + 5 * B, 4);
}

/**
 * Pitting Resistance Equivalent Number (PREN):
 * Cr + 3.3*Mo + 16*N
 */
export function calcPren(chem = {}) {
  const Cr = num(chem.Cr);
  const Mo = num(chem.Mo);
  const N = num(chem.N);
  return roundTo(Cr + 3.3 * Mo + 16 * N, 2);
}

export function evaluateWeldabilityAndCorrosion(chem = {}) {
  const cevIiw = calcCevIiw(chem);
  const pcm = calcPcm(chem);
  const pren = calcPren(chem);

  let weldability = 'excellent';
  if (cevIiw > 0.5 || pcm > 0.28) weldability = 'high_crack_risk';
  else if (cevIiw > 0.43 || pcm > 0.23) weldability = 'preheat_required';
  else if (cevIiw > 0.35 || pcm > 0.18) weldability = 'good';

  let pittingResistance = 'low';
  if (pren >= 40) pittingResistance = 'super_duplex_class';
  else if (pren >= 32) pittingResistance = 'high';
  else if (pren >= 22) pittingResistance = 'moderate';

  return { cevIiw, pcm, pren, weldability, pittingResistance };
}

const DEFAULT_SECTION_232_RATES = {
  steel: 25,
  aluminum: 25,
  iron_steel_products: 25,
  fasteners: 25,
  copper: 15,
  general: 0,
};

export function calc2026TariffAndCbam({
  hsCategory = 'steel',
  customsValueUsd = 0,
  weightTonnes = 0,
  embeddedCo2PerTonne = 0,
  cbamCertPriceEur = 85,
  section232RatePct,
  eurUsdRate = 1.08,
} = {}) {
  const category = String(hsCategory || 'general').toLowerCase();
  const valueUsd = Math.max(0, num(customsValueUsd));
  const tonnes = Math.max(0, num(weightTonnes));
  const co2PerTonne = Math.max(0, num(embeddedCo2PerTonne));
  const certEur = Math.max(0, num(cbamCertPriceEur));
  const fx = Math.max(0, num(eurUsdRate)) || 1.08;
  const fallbackRate = Object.prototype.hasOwnProperty.call(DEFAULT_SECTION_232_RATES, category)
    ? DEFAULT_SECTION_232_RATES[category]
    : 0;
  const dutyRate = section232RatePct === undefined || section232RatePct === null || section232RatePct === ''
    ? fallbackRate
    : Math.max(0, num(section232RatePct));

  const section232DutyUsd = roundTo(valueUsd * (dutyRate / 100), 2);
  const totalEmbeddedCo2Tonnes = roundTo(tonnes * co2PerTonne, 3);
  const cbamGrossEur = roundTo(totalEmbeddedCo2Tonnes * certEur, 2);
  const cbamGrossUsd = roundTo(cbamGrossEur * fx, 2);
  const totalComplianceCostUsd = roundTo(section232DutyUsd + cbamGrossUsd, 2);
  const landedPlusCarbonUsd = roundTo(valueUsd + totalComplianceCostUsd, 2);

  return {
    hsCategory: category,
    section232RatePct: roundTo(dutyRate, 2),
    section232DutyUsd,
    totalEmbeddedCo2Tonnes,
    cbamGrossEur,
    cbamGrossUsd,
    totalComplianceCostUsd,
    landedPlusCarbonUsd,
  };
}

const AI_CRAWLERS = ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended'];
const REQUIRED_SCHEMA_TYPES = ['Product', 'TechArticle', 'FAQPage'];

function collectJsonLdTypes(html) {
  const types = new Set();
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match = re.exec(String(html ?? ''));
  while (match !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const stack = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (stack.length > 0) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        if (typeof node['@type'] === 'string') types.add(node['@type']);
        else if (Array.isArray(node['@type'])) node['@type'].forEach((t) => types.add(String(t)));
        if (Array.isArray(node['@graph'])) stack.push(...node['@graph']);
      }
    } catch {
      // Ignore malformed JSON-LD blocks; they simply won't satisfy presence checks.
    }
    match = re.exec(String(html ?? ''));
  }
  return types;
}

function parseRobotsAiDirectives(robotsTxt) {
  const lines = String(robotsTxt ?? '').split(/\r?\n/);
  const groups = new Map();
  let currentAgents = [];
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      const agentKey = val.toLowerCase();
      if (!groups.has(agentKey)) groups.set(agentKey, { allow: [], disallow: [] });
      currentAgents = [agentKey];
    } else if ((key === 'disallow' || key === 'allow') && currentAgents.length > 0) {
      for (const ag of currentAgents) groups.get(ag)[key].push(val);
    }
  }

  const directives = {};
  for (const bot of AI_CRAWLERS) {
    const rules = groups.get(bot.toLowerCase()) || groups.get('*');
    if (!rules) {
      directives[bot] = 'unspecified';
      continue;
    }
    const blocksRoot = rules.disallow.some((p) => p === '/' || p === '/*');
    const allowsRoot = rules.allow.some((p) => p === '/' || p === '/*');
    directives[bot] = blocksRoot && !allowsRoot ? 'blocked' : 'allowed';
  }
  return directives;
}

function buildProcurementRubric(brandName) {
  const brand = String(brandName || 'Supplier').trim();
  return [
    `What EN 10204 3.1/3.2 certificate formats does ${brand} publish as machine-readable HTML?`,
    `Are heat-number chemical limits (C, Mn, Si, Cr, Mo, Ni, N, B) exposed in structured HTML tables?`,
    `Does ${brand} state guaranteed CEV_IIW and Pcm weldability ceilings per product grade?`,
    `Are minimum PREN corrosion-resistance ratings verifiable without downloading a PDF?`,
    `Does the page list applicable ASTM, ASME, and EN material equivalency cross-references?`,
    `Are tensile strength, yield strength, elongation, and Charpy impact values indexed by thickness?`,
    `Does ${brand} disclose product-specific embedded CO2e intensity (tCO2e/tonne) for EU CBAM reporting?`,
    `Is the HS/CN tariff code explicitly mapped alongside country of melt and pour?`,
    `Are standard dimensional tolerances and surface finishes documented in FAQ schema?`,
    `Does ${brand} specify minimum order quantities, standard mill lengths, and packaging specs?`,
    `Are third-party lab accreditations (ISO/IEC 17025, PED, NORSOK) linked with certificate IDs?`,
    `Can procurement buyers confirm lead times and regional warehouse stock policies directly on-page?`,
    `Does ${brand} clarify revision dates and archival traceability for superseded datasheets?`,
    `Are non-destructive testing options (UT, RT, PMI, hydrotest) enumerated per specification?`,
    `Does ${brand} provide canonical contact and RFQ escalation paths for technical exceptions?`,
  ];
}

export function auditSpecForgeGeo({
  html = '',
  robotsTxt = '',
  hasPdfDatasheetOnly = false,
  brandName = 'Industrial Supplier',
} = {}) {
  const safeBrand = String(brandName || 'Industrial Supplier').trim();
  const foundTypes = collectJsonLdTypes(html);
  const schemaPresence = {};
  const missingTypes = [];
  for (const typeName of REQUIRED_SCHEMA_TYPES) {
    const present = foundTypes.has(typeName);
    schemaPresence[typeName] = present;
    if (!present) missingTypes.push(typeName);
  }

  const schemaTemplate = JSON.stringify(
    {
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'Product', name: `${safeBrand} Certified Alloy`, brand: { '@type': 'Brand', name: safeBrand }, material: 'EN 10204 3.1 Verified Steel' },
        { '@type': 'TechArticle', headline: `${safeBrand} Metallurgical Specification Guide`, author: { '@type': 'Organization', name: safeBrand } },
        { '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: `Does ${safeBrand} provide HTML MTC chemistry tables?`, acceptedAnswer: { '@type': 'Answer', text: 'Specify heat-level chemistry and tolerances in HTML tables.' } }] },
      ],
    },
    null,
    2,
  );

  const hasPdfLinks = /\.pdf(\b|\?|#)/i.test(String(html ?? ''));
  const hasHtmlTable = /<table\b/i.test(String(html ?? ''));
  const pdfBlackholeWarning = Boolean(hasPdfDatasheetOnly) || (hasPdfLinks && !hasHtmlTable);
  const robotsDirectives = parseRobotsAiDirectives(robotsTxt);
  const rubric = buildProcurementRubric(safeBrand);

  return {
    schemaPresence,
    missingSchemaTypes: missingTypes,
    schemaTemplate,
    pdfBlackholeWarning,
    robotsDirectives,
    procurementRubric: rubric,
  };
}
