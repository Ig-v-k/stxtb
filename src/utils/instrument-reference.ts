import type { StatementPosition } from './imported-files';
import type { OnlineInstrument } from './online-instrument-lookup';

// Встроенный справочник бумаг (уровень 1): классификация без отправки данных в интернет.
// Обновляется вместе с приложением. Ключ — тикер в формате XTB («AAPL.US», «VWCE.DE»).
// Включены только бумаги с однозначной классификацией; неизвестная бумага остаётся «без данных».
// Секторы — по GICS (с учётом реклассификации 2023 г.); страна — страна регистрации эмитента.

export const SECTORS = [
  'informationTechnology',
  'communicationServices',
  'consumerDiscretionary',
  'consumerStaples',
  'healthCare',
  'financials',
  'industrials',
  'energy',
  'materials',
  'utilities',
  'realEstate',
] as const;
export type Sector = (typeof SECTORS)[number];

export const REGIONS = ['global', 'developed', 'us', 'europe', 'poland', 'em', 'otherDeveloped'] as const;
export type Region = (typeof REGIONS)[number];
/** Регионы, которые сами по себе диверсифицированы по странам. */
export const DIVERSIFIED_REGIONS: Region[] = ['global', 'developed'];

export const ASSET_TYPES = ['equity', 'bond', 'gold'] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

export type InstrumentInfo = {
  kind: 'stock' | 'etf';
  asset: AssetType;
  /** Может отсутствовать у бумаги, уточнённой онлайн без страны. */
  region?: Region;
  /** Для акций и секторных ETF; у широких ETF сектора нет. */
  sector?: Sector;
  /** Страна эмитента (ISO 3166-1 alpha-2), только для акций. */
  country?: string;
  /** Валюта котировки на бирже. */
  currency?: string;
  source: 'reference' | 'online' | 'isin';
};

type Entry = Omit<InstrumentInfo, 'source'>;

const COUNTRY_REGIONS: Record<string, Region> = {
  US: 'us',
  PL: 'poland',
  DE: 'europe', FR: 'europe', NL: 'europe', IT: 'europe', ES: 'europe', BE: 'europe',
  IE: 'europe', LU: 'europe', AT: 'europe', FI: 'europe', PT: 'europe', DK: 'europe',
  SE: 'europe', NO: 'europe', CH: 'europe', GB: 'europe',
  CA: 'otherDeveloped', JP: 'otherDeveloped', AU: 'otherDeveloped',
  TW: 'em', CN: 'em', BR: 'em', IN: 'em', KR: 'em', MX: 'em',
};

const SUFFIX_CURRENCIES: Record<string, string> = {
  US: 'USD',
  PL: 'PLN',
  DE: 'EUR', FR: 'EUR', NL: 'EUR', IT: 'EUR', ES: 'EUR', BE: 'EUR', PT: 'EUR', FI: 'EUR', AT: 'EUR', IE: 'EUR',
};

function stock(sector: Sector, country: string, currency: string): Entry {
  return { kind: 'stock', asset: 'equity', sector, country, region: COUNTRY_REGIONS[country] ?? 'otherDeveloped', currency };
}

function etf(region: Region, currency: string, asset: AssetType = 'equity', sector?: Sector): Entry {
  return { kind: 'etf', asset, region, currency, sector };
}

const IT = 'informationTechnology';
const CS = 'communicationServices';
const CD = 'consumerDiscretionary';
const ST = 'consumerStaples';
const HC = 'healthCare';
const FN = 'financials';
const IN = 'industrials';
const EN = 'energy';
const MT = 'materials';
const UT = 'utilities';
const RE = 'realEstate';

const US_STOCKS: Record<string, Sector> = {
  AAPL: IT, MSFT: IT, NVDA: IT, AVGO: IT, ORCL: IT, CRM: IT, AMD: IT, ADBE: IT, CSCO: IT, ACN: IT,
  INTC: IT, QCOM: IT, IBM: IT, TXN: IT, INTU: IT, NOW: IT, AMAT: IT, MU: IT, LRCX: IT, KLAC: IT,
  ADI: IT, MRVL: IT, SNPS: IT, CDNS: IT, ANET: IT, DELL: IT, HPQ: IT, SMCI: IT, PLTR: IT, PANW: IT,
  CRWD: IT, SNOW: IT, NET: IT, ZM: IT, DOCU: IT,
  GOOGL: CS, GOOG: CS, META: CS, NFLX: CS, DIS: CS, T: CS, VZ: CS, TMUS: CS, CMCSA: CS, CHTR: CS,
  EA: CS, TTWO: CS, RBLX: CS, PINS: CS, SNAP: CS, ROKU: CS,
  AMZN: CD, TSLA: CD, HD: CD, MCD: CD, NKE: CD, SBUX: CD, LOW: CD, BKNG: CD, ABNB: CD, EBAY: CD,
  ETSY: CD, F: CD, GM: CD, RIVN: CD, LCID: CD, MAR: CD, CCL: CD, RCL: CD, NCLH: CD,
  WMT: ST, PG: ST, COST: ST, KO: ST, PEP: ST, PM: ST, MO: ST, MDLZ: ST, KHC: ST, TGT: ST, DG: ST,
  LLY: HC, UNH: HC, JNJ: HC, ABBV: HC, MRK: HC, TMO: HC, ABT: HC, AMGN: HC, PFE: HC, CVS: HC,
  MDT: HC, ISRG: HC, GILD: HC, BMY: HC, MRNA: HC,
  JPM: FN, V: FN, MA: FN, BAC: FN, WFC: FN, GS: FN, MS: FN, AXP: FN, PYPL: FN, BLK: FN, SCHW: FN,
  C: FN, COIN: FN, HOOD: FN, 'BRK.B': FN, BRKB: FN,
  CAT: IN, GE: IN, BA: IN, UBER: IN, UPS: IN, RTX: IN, LMT: IN, HON: IN, DE: IN, MMM: IN,
  LYFT: IN, DAL: IN, UAL: IN, AAL: IN,
  XOM: EN, CVX: EN, COP: EN, OXY: EN, SLB: EN,
  LIN: MT, FCX: MT, NEM: MT, SHW: MT, DOW: MT,
  NEE: UT, DUK: UT, SO: UT,
  AMT: RE, PLD: RE, O: RE, SPG: RE, EPR: RE, OHI: RE,
  // Ипотечные REIT с 2023 г. относятся к финансам (GICS).
  NLY: FN,
};

// Американские депозитарные расписки: торгуются в USD, эмитент зарегистрирован в другой стране.
const US_ADRS: Record<string, [Sector, string]> = {
  TSM: [IT, 'TW'], ASML: [IT, 'NL'], ARM: [IT, 'GB'], NVO: [HC, 'DK'], BABA: [CD, 'CN'], SHOP: [IT, 'CA'],
  BTI: [ST, 'GB'],
};

const EU_STOCKS: Record<string, [Sector, string, string]> = {
  'SAP.DE': [IT, 'DE', 'EUR'], 'SIE.DE': [IN, 'DE', 'EUR'], 'ALV.DE': [FN, 'DE', 'EUR'],
  'DTE.DE': [CS, 'DE', 'EUR'], 'MBG.DE': [CD, 'DE', 'EUR'], 'BMW.DE': [CD, 'DE', 'EUR'],
  'VOW3.DE': [CD, 'DE', 'EUR'], 'BAS.DE': [MT, 'DE', 'EUR'], 'BAYN.DE': [HC, 'DE', 'EUR'],
  'ADS.DE': [CD, 'DE', 'EUR'], 'MUV2.DE': [FN, 'DE', 'EUR'], 'IFX.DE': [IT, 'DE', 'EUR'],
  'DBK.DE': [FN, 'DE', 'EUR'], 'RHM.DE': [IN, 'DE', 'EUR'],
  'MC.FR': [CD, 'FR', 'EUR'], 'OR.FR': [ST, 'FR', 'EUR'], 'TTE.FR': [EN, 'FR', 'EUR'],
  'SAN.FR': [HC, 'FR', 'EUR'], 'AIR.FR': [IN, 'NL', 'EUR'], 'BNP.FR': [FN, 'FR', 'EUR'],
  'RMS.FR': [CD, 'FR', 'EUR'], 'SU.FR': [IN, 'FR', 'EUR'], 'KER.FR': [CD, 'FR', 'EUR'],
  'ASML.NL': [IT, 'NL', 'EUR'], 'ADYEN.NL': [FN, 'NL', 'EUR'], 'INGA.NL': [FN, 'NL', 'EUR'],
  'PRX.NL': [CD, 'NL', 'EUR'],
};

const PL_STOCKS: Record<string, Sector> = {
  PKN: EN, PKO: FN, PEO: FN, PZU: FN, SPL: FN, MBK: FN, ALR: FN, KRU: FN,
  KGH: MT, KTY: MT, LPP: CD, ALE: CD, PCO: CD, CCC: CD, DNP: ST, ZAB: ST,
  CDR: CS, CPS: CS, OPL: CS, PGE: UT, TPE: UT, ENA: UT, BDX: IN, ACP: IT,
};

const ETFS: Record<string, Entry> = {
  'VWCE.DE': etf('global', 'EUR'),
  'IWDA.UK': etf('developed', 'USD'),
  'EUNL.DE': etf('developed', 'EUR'),
  'IUSN.DE': etf('developed', 'EUR'),
  'CSPX.UK': etf('us', 'USD'),
  'SXR8.DE': etf('us', 'EUR'),
  'VUSA.DE': etf('us', 'EUR'),
  'VUAA.DE': etf('us', 'EUR'),
  'SPYD.DE': etf('us', 'EUR'),
  'SXRV.DE': etf('us', 'EUR'),
  'CNDX.UK': etf('us', 'USD'),
  'EQQQ.DE': etf('us', 'EUR'),
  'QDVE.DE': etf('us', 'EUR', 'equity', IT),
  'XDWT.DE': etf('developed', 'EUR', 'equity', IT),
  'IS3N.DE': etf('em', 'EUR'),
  'EIMI.UK': etf('em', 'USD'),
  'EXSA.DE': etf('europe', 'EUR'),
  'MEUD.FR': etf('europe', 'EUR'),
  'ETFBW20TR.PL': etf('poland', 'PLN'),
  'ETFBS80TR.PL': etf('poland', 'PLN'),
  'VAGF.DE': etf('global', 'EUR', 'bond'),
  'EUNA.DE': etf('global', 'EUR', 'bond'),
  'IGLN.UK': etf('global', 'USD', 'gold'),
  '4GLD.DE': etf('global', 'EUR', 'gold'),
};

const REFERENCE: Record<string, Entry> = (() => {
  const table: Record<string, Entry> = { ...ETFS };
  for (const [ticker, sector] of Object.entries(US_STOCKS)) table[`${ticker}.US`] = stock(sector, 'US', 'USD');
  for (const [ticker, [sector, country]] of Object.entries(US_ADRS)) table[`${ticker}.US`] = stock(sector, country, 'USD');
  for (const [ticker, [sector, country, currency]] of Object.entries(EU_STOCKS)) table[ticker] = stock(sector, country, currency);
  for (const [ticker, sector] of Object.entries(PL_STOCKS)) table[`${ticker}.PL`] = stock(sector, 'PL', 'PLN');
  return table;
})();

export const REFERENCE_SIZE = Object.keys(REFERENCE).length;

function suffixOf(symbol: string) {
  return /\.([A-Z]{2})$/.exec(symbol)?.[1];
}

/** Валюта котировки по суффиксу биржи; для Лондона (UK) неоднозначно (GBP, GBX или USD). */
export function getListingCurrency(position: StatementPosition, info: InstrumentInfo | null) {
  if (info?.currency) return info.currency;
  const suffix = suffixOf(position.symbol.trim().toUpperCase());
  return suffix ? SUFFIX_CURRENCIES[suffix] : undefined;
}

export function isInReference(position: StatementPosition) {
  const symbol = position.symbol.trim().toUpperCase();
  return Boolean(REFERENCE[symbol] ?? (suffixOf(symbol) ? undefined : REFERENCE[`${symbol}.US`]));
}

/**
 * Классификация позиции: 1) встроенный справочник; 2) онлайн-данные (если пользователь их включил);
 * 3) для акции — страна по префиксу ISIN (страна регистрации, без сектора).
 * Для фондов ISIN не используется: IE/LU — это домициль, а не экспозиция.
 * ETF, известный только по онлайн-типу, возвращает null: его регион и класс активов неизвестны.
 */
export function lookupInstrument(
  position: StatementPosition,
  looksLikeEtf: boolean,
  online?: OnlineInstrument
): InstrumentInfo | null {
  const symbol = position.symbol.trim().toUpperCase();
  const entry = REFERENCE[symbol] ?? (suffixOf(symbol) ? undefined : REFERENCE[`${symbol}.US`]);
  if (entry) return { ...entry, source: 'reference' };
  const isEtf = online?.kind ? online.kind === 'etf' : looksLikeEtf;
  if (isEtf) return null;
  const isinCountry = /^([A-Z]{2})[A-Z0-9]{10}$/.exec(position.isin.trim().toUpperCase())?.[1];
  if (online && (online.country || online.sector)) {
    const country = online.country ?? isinCountry;
    return {
      kind: 'stock',
      asset: 'equity',
      sector: online.sector,
      country,
      region: country ? COUNTRY_REGIONS[country] : undefined,
      source: 'online',
    };
  }
  const region = isinCountry ? COUNTRY_REGIONS[isinCountry] : undefined;
  if (!isinCountry || !region) return null;
  return { kind: 'stock', asset: 'equity', country: isinCountry, region, source: 'isin' };
}
