import type { StatementPosition } from './imported-files';
import type { Sector } from './instrument-reference';

// Уровень 3: уточнение бумаг, которых нет во встроенном справочнике, через публичные сервисы без ключа.
// Вызывается только если пользователь включил «Уточнять бумаги онлайн» в настройках.
// Отправляются ТОЛЬКО идентификаторы бумаг (ISIN или тикер с биржей) — без сумм, количеств, дат и номера счёта.
//   OpenFIGI (Bloomberg) — тип бумаги: акция или фонд (ETF).
//   Wikidata (Wikimedia, данные CC0) — страна эмитента и отрасли, из которых выводится сектор.

export type OnlineInstrument = {
  kind?: 'stock' | 'etf';
  /** ISO 3166-1 alpha-2. */
  country?: string;
  sector?: Sector;
  checkedAt: string;
};

export type LookupLogEntry = {
  at: string;
  provider: 'OpenFIGI' | 'Wikidata';
  ids: string[];
  error?: string;
};

export type LookupResult = {
  instruments: Record<string, OnlineInstrument>;
  log: LookupLogEntry[];
};

const OPENFIGI_URL = 'https://api.openfigi.com/v3/mapping';
const WIKIDATA_URL = 'https://query.wikidata.org/sparql';
const WIKIMEDIA_USER_AGENT = 'STXTB/1.0 (portfolio statistics app)';
// Без ключа OpenFIGI принимает до 10 запросов в одном вызове.
const OPENFIGI_BATCH = 10;
const WIKIDATA_BATCH = 40;

// Суффикс тикера XTB → код биржи OpenFIGI.
const EXCHANGE_CODES: Record<string, string> = {
  US: 'US', DE: 'GR', UK: 'LN', PL: 'PW', FR: 'FP', NL: 'NA', IT: 'IM', ES: 'SM', BE: 'BB', PT: 'PL', FI: 'FH',
};

/** Ключ кэша: ISIN, если он есть в отчёте (PDF), иначе тикер XTB (XLSX). */
export function getLookupKey(position: StatementPosition) {
  const isin = position.isin.trim().toUpperCase();
  return /^[A-Z]{2}[A-Z0-9]{10}$/.test(isin) ? isin : position.symbol.trim().toUpperCase();
}

function splitTicker(symbol: string) {
  const match = /^(.+)\.([A-Z]{2})$/.exec(symbol);
  return match ? { base: match[1], suffix: match[2] } : { base: symbol, suffix: undefined };
}

function chunks<T>(items: T[], size: number) {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

// Отрасли Wikidata (английские названия) → сектор GICS. Порядок важен: более узкие шаблоны раньше.
const INDUSTRY_SECTORS: Array<[RegExp, Sector]> = [
  [/real estate|\breit\b/i, 'realEstate'],
  [/electric utility|electric power|electricity|water supply|utility/i, 'utilities'],
  [/semiconductor|software|information technology|computer|electronics|cloud computing|mobile phone|it service/i, 'informationTechnology'],
  [/telecommunication|video game|mass media|media industry|internet|social network|advertising|entertainment|broadcasting|publishing|film/i, 'communicationServices'],
  [/pharmaceutical|biotechnology|health|medical|hospital/i, 'healthCare'],
  [/bank|insurance|financial|asset management|investment|payment|stock exchange|credit/i, 'financials'],
  [/petroleum|\boil\b|natural gas|fossil fuel|energy industry|coal/i, 'energy'],
  [/mining|metal|steel|chemical|copper|aluminium|paper|building material/i, 'materials'],
  [/food|beverage|drink|tobacco|grocery|supermarket|household|personal care|brewing|cosmetics/i, 'consumerStaples'],
  [/automotive|car manufacturer|retail|e-commerce|apparel|clothing|fashion|hotel|restaurant|luxury|leisure|consumer electronics|tourism/i, 'consumerDiscretionary'],
  [/aerospace|defen[cs]e|airline|construction|engineering|railway|transport|logistics|machinery|industrial|shipping|conglomerate/i, 'industrials'],
];

/** Сектор по отраслям Wikidata: голосование большинством; при равенстве — сектор первой отрасли. */
export function sectorFromIndustries(industries: string[]): Sector | undefined {
  const votes = new Map<Sector, number>();
  const order: Sector[] = [];
  for (const industry of industries) {
    const match = INDUSTRY_SECTORS.find(([pattern]) => pattern.test(industry));
    if (!match) continue;
    const sector = match[1];
    if (!votes.has(sector)) order.push(sector);
    votes.set(sector, (votes.get(sector) ?? 0) + 1);
  }
  let best: Sector | undefined;
  for (const sector of order) {
    if (!best || (votes.get(sector) ?? 0) > (votes.get(best) ?? 0)) best = sector;
  }
  return best;
}

async function lookupOpenFigi(keys: string[], log: LookupLogEntry[]) {
  const kinds = new Map<string, 'stock' | 'etf'>();
  for (const batch of chunks(keys, OPENFIGI_BATCH)) {
    const jobs = batch.map((key) => {
      if (/^[A-Z]{2}[A-Z0-9]{10}$/.test(key)) return { idType: 'ID_ISIN', idValue: key };
      const { base, suffix } = splitTicker(key);
      const exchCode = suffix ? EXCHANGE_CODES[suffix] : undefined;
      return exchCode ? { idType: 'TICKER', idValue: base, exchCode } : { idType: 'TICKER', idValue: base };
    });
    try {
      const response = await fetch(OPENFIGI_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(jobs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const results = (await response.json()) as Array<{ data?: Array<{ securityType?: string; securityType2?: string }> }>;
      results.forEach((result, index) => {
        const item = result.data?.[0];
        if (!item) return;
        const type = `${item.securityType ?? ''} ${item.securityType2 ?? ''}`;
        if (/\bETP\b|mutual fund|\bETF\b|fund/i.test(type)) kinds.set(batch[index], 'etf');
        else if (/common stock|depositary receipt|\bADR\b|\bGDR\b|REIT|equity/i.test(type)) kinds.set(batch[index], 'stock');
      });
      log.push({ at: new Date().toISOString(), provider: 'OpenFIGI', ids: batch });
    } catch (error) {
      log.push({ at: new Date().toISOString(), provider: 'OpenFIGI', ids: batch, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return kinds;
}

function sparqlString(value: string) {
  return `"${value.replace(/["\\]/g, '')}"`;
}

type WikidataBinding = Record<string, { value: string } | undefined>;

async function lookupWikidata(keys: string[], log: LookupLogEntry[]) {
  const found = new Map<string, { country?: string; industries: string[]; items: Set<string> }>();
  for (const batch of chunks(keys, WIKIDATA_BATCH)) {
    const isins = batch.filter((key) => /^[A-Z]{2}[A-Z0-9]{10}$/.test(key));
    const tickers = batch.filter((key) => !isins.includes(key));
    const tickerBases = new Map(tickers.map((key) => [splitTicker(key).base, key]));
    const query = `SELECT ?key ?item ?iso ?industryLabel WHERE {
  {
    VALUES ?key { ${isins.map(sparqlString).join(' ') || '""'} }
    ?item wdt:P946 ?key .
  } UNION {
    VALUES ?key { ${Array.from(tickerBases.keys()).map(sparqlString).join(' ') || '""'} }
    ?item p:P414 ?listing . ?listing pq:P249 ?key .
  }
  OPTIONAL { ?item wdt:P17 ?country . ?country wdt:P297 ?iso . }
  OPTIONAL { ?item wdt:P452 ?industry . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
    try {
      const response = await fetch(`${WIKIDATA_URL}?query=${encodeURIComponent(query)}`, {
        headers: {
          Accept: 'application/sparql-results+json',
          // Wikimedia блокирует запросы без осмысленного User-Agent (HTTP 403). Только название приложения,
          // без данных пользователя. В браузере User-Agent задать нельзя — там работает Api-User-Agent.
          'User-Agent': WIKIMEDIA_USER_AGENT,
          'Api-User-Agent': WIKIMEDIA_USER_AGENT,
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = (await response.json()) as { results?: { bindings?: WikidataBinding[] } };
      for (const binding of json.results?.bindings ?? []) {
        const rawKey = binding.key?.value;
        if (!rawKey) continue;
        const key = isins.includes(rawKey) ? rawKey : tickerBases.get(rawKey);
        if (!key) continue;
        const entry = found.get(key) ?? { industries: [], items: new Set<string>() };
        if (binding.item?.value) entry.items.add(binding.item.value);
        if (binding.iso?.value && !entry.country) entry.country = binding.iso.value.toUpperCase();
        const industry = binding.industryLabel?.value;
        if (industry && !entry.industries.includes(industry)) entry.industries.push(industry);
        found.set(key, entry);
      }
      log.push({ at: new Date().toISOString(), provider: 'Wikidata', ids: batch });
    } catch (error) {
      log.push({ at: new Date().toISOString(), provider: 'Wikidata', ids: batch, error: error instanceof Error ? error.message : String(error) });
    }
  }
  // Тикер без биржи может принадлежать разным компаниям: неоднозначные совпадения отбрасываются.
  for (const [key, entry] of found) {
    if (entry.items.size !== 1) found.delete(key);
  }
  return found;
}

export async function lookupInstrumentsOnline(keys: string[]): Promise<LookupResult> {
  const log: LookupLogEntry[] = [];
  const unique = Array.from(new Set(keys)).filter(Boolean);
  if (unique.length === 0) return { instruments: {}, log };
  const [kinds, wikidata] = await Promise.all([lookupOpenFigi(unique, log), lookupWikidata(unique, log)]);
  const failed = new Set(log.filter((entry) => entry.error).flatMap((entry) => entry.ids));
  const checkedAt = new Date().toISOString();
  const instruments: Record<string, OnlineInstrument> = {};
  for (const key of unique) {
    // При сетевой ошибке результат не кэшируется, чтобы повторить запрос позже.
    if (failed.has(key)) continue;
    const kind = kinds.get(key);
    const data = wikidata.get(key);
    instruments[key] = {
      kind,
      country: data?.country,
      sector: kind === 'etf' ? undefined : data ? sectorFromIndustries(data.industries) : undefined,
      checkedAt,
    };
  }
  return { instruments, log };
}
