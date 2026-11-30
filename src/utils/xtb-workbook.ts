import * as XLSX from '@e965/xlsx';

import type { ImportedReport, StatementPeriod, StatementPosition, StatementStatistic } from './imported-files';
import { formatDecimal } from './number-format';
import { parsePeriodDate, parseStatisticNumber } from './statement-stats';
import { normalizeMetricId } from '../i18n/metric-localization';

type Cell = string | number | boolean | Date | null | undefined;
type Row = Cell[];
type Table = { headers: string[]; rows: Row[] };
type Trade = {
  profit: number;
  purchaseValue: number | null;
  openedAt: number | null;
  closedAt: number | null;
};

const DAY_MS = 86_400_000;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const ACCOUNT_CURRENCIES = new Set([
  'USD',
  'EUR',
  'GBP',
  'RUB',
  'PLN',
  'CZK',
  'HUF',
  'CHF',
  'JPY',
  'CAD',
  'AUD',
  'HKD',
  'USDT',
]);

function normalize(value: Cell) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase();
}

function getTable(rows: Row[], requiredHeaders: string[]): Table | null {
  const headerIndex = rows.findIndex((row) => {
    const headers = row.map(normalize);
    return requiredHeaders.every((header) => headers.includes(header.toLowerCase()));
  });
  if (headerIndex < 0) {
    return null;
  }

  return {
    headers: rows[headerIndex].map((cell) => String(cell ?? '').trim()),
    rows: rows.slice(headerIndex + 1),
  };
}

function getColumnIndex(headers: string[], ...names: string[]) {
  const normalizedHeaders = headers.map((header) => normalize(header));
  return normalizedHeaders.findIndex((header) =>
    names.some((name) => header === name.toLowerCase())
  );
}

function getCell(row: Row, headers: string[], ...names: string[]): Cell {
  const index = getColumnIndex(headers, ...names);
  return index < 0 ? undefined : row[index];
}

function toNumber(value: Cell) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    return parseStatisticNumber(value);
  }
  return null;
}

function toDate(value: Cell) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(EXCEL_EPOCH + Math.floor(value) * DAY_MS).toISOString().slice(0, 10);
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string') {
    return parsePeriodDate(value) ?? null;
  }
  return null;
}

// Дата и время сделки в мс (UTC): число Excel с дробной частью или строка «2024-03-05 14:22:10» / «05.03.2024 14:22».
function toTimestamp(value: Cell) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return EXCEL_EPOCH + value * DAY_MS;
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.getTime();
  }
  if (typeof value !== 'string') {
    return null;
  }
  const match =
    /(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(value) ??
    /(\d{1,2})[./](\d{1,2})[./](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(value);
  if (!match) {
    return null;
  }
  const isoOrder = match[1].length === 4;
  const year = Number(isoOrder ? match[1] : match[3]);
  const month = Number(match[2]);
  const day = Number(isoOrder ? match[3] : match[1]);
  const time = Date.UTC(year, month - 1, day, Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0));
  return Number.isFinite(time) ? time : null;
}

function findPeriod(sheets: Row[][]): StatementPeriod | null {
  let start: string | null = null;
  let end: string | null = null;

  for (const rows of sheets) {
    for (const row of rows.slice(0, 6)) {
      for (let index = 0; index < row.length - 1; index += 1) {
        const label = normalize(row[index]);
        if (label === 'date from (utc)') {
          start = toDate(row[index + 1]);
        } else if (label === 'date to (utc)') {
          end = toDate(row[index + 1]);
        }
      }
    }
    if (start && end) {
      break;
    }
  }

  return start && end && start <= end
    ? { kind: 'range', start, end, source: 'xlsx' }
    : null;
}

function formatAmount(value: number) {
  return formatDecimal(value);
}

function formatMoney(value: number, currency?: string, signed = false) {
  const symbols: Record<string, string> = {
    USD: '$',
    EUR: '€',
    GBP: '£',
    RUB: '₽',
    PLN: 'zł',
    CZK: 'Kč',
    HUF: 'Ft',
    CHF: 'CHF',
    JPY: '¥',
    CAD: 'CA$',
    AUD: 'A$',
    HKD: 'HK$',
    USDT: '₮',
  };
  const symbol = currency ? symbols[currency.toUpperCase()] ?? currency : '';
  const sign = value < 0 ? '-' : signed && value > 0 ? '+' : '';
  return `${sign}${symbol}${formatDecimal(Math.abs(value))}`;
}

function addStatistic(statistics: StatementStatistic[], label: string, value: string) {
  const existing = statistics.find((item) => item.label === label);
  if (existing) {
    existing.value = value;
  } else {
    statistics.push({ id: normalizeMetricId(label), label, value });
  }
}

function sumColumn(rows: Row[], headers: string[], ...names: string[]) {
  let total = 0;
  let count = 0;
  for (const row of rows) {
    const value = toNumber(getCell(row, headers, ...names));
    if (value !== null) {
      total += value;
      count += 1;
    }
  }
  return count ? total : null;
}

function getClosedTrades(table: Table | null): Trade[] {
  if (!table) {
    return [];
  }

  return table.rows.flatMap((row) => {
    const ticker = getCell(row, table.headers, 'Ticker');
    const profit = toNumber(getCell(row, table.headers, 'Profit/Loss'));
    if (!ticker || profit === null) {
      return [];
    }
    return [{
      profit,
      purchaseValue: toNumber(getCell(row, table.headers, 'Purchase Value')),
      // Названия колонок времени в выгрузках XTB различаются; если колонки нет, сроки удержания не считаются.
      openedAt: toTimestamp(getCell(row, table.headers, 'Open Time', 'Open Time (UTC)', 'Open Date')),
      closedAt: toTimestamp(getCell(row, table.headers, 'Close Time', 'Close Time (UTC)', 'Close Date')),
    }];
  });
}

function addTradeMetrics(
  statistics: StatementStatistic[],
  trades: Trade[],
  currency?: string
) {
  addStatistic(statistics, 'Закрытых сделок', String(trades.length));
  if (trades.length === 0) {
    const noTrades = '— (нет закрытых сделок за период)';
    addStatistic(statistics, 'Win Rate', noTrades);
    addStatistic(statistics, 'Profit Factor', noTrades);
    addStatistic(statistics, 'Payoff Ratio', noTrades);
    addStatistic(statistics, 'Expectancy', noTrades);
    return;
  }

  const winners = trades.filter((trade) => trade.profit > 0);
  const losers = trades.filter((trade) => trade.profit < 0);
  const winningTotal = winners.reduce((sum, trade) => sum + trade.profit, 0);
  const losingTotal = losers.reduce((sum, trade) => sum + Math.abs(trade.profit), 0);
  const winRate = (winners.length / trades.length) * 100;
  const profitFactor =
    losingTotal > 0
      ? formatAmount(winningTotal / losingTotal)
      : winners.length > 0
        ? '∞ (нет убыточных сделок)'
        : '— (нет прибыльных сделок)';
  const payoffRatio =
    winners.length > 0 && losers.length > 0
      ? formatAmount((winningTotal / winners.length) / (losingTotal / losers.length))
      : '— (нужны прибыльные и убыточные сделки)';
  const expectancy = trades.reduce((sum, trade) => sum + trade.profit, 0) / trades.length;

  addStatistic(statistics, 'Win Rate', `${formatAmount(winRate)}%`);
  addStatistic(statistics, 'Profit Factor', profitFactor);
  addStatistic(statistics, 'Payoff Ratio', payoffRatio);
  addStatistic(statistics, 'Expectancy', formatMoney(expectancy, currency, true));

  // Концентрация прибыли: остаётся ли результат положительным без одной лучшей сделки.
  const totalProfit = trades.reduce((sum, trade) => sum + trade.profit, 0);
  const bestProfit = Math.max(...trades.map((trade) => trade.profit));
  if (trades.length >= 2 && bestProfit > 0) {
    addStatistic(statistics, 'Результат без лучшей сделки', formatMoney(totalProfit - bestProfit, currency, true));
  }

  // Средний срок удержания прибыльных и убыточных сделок (эффект диспозиции).
  const averageHoldingDays = (selected: Trade[]) => {
    const durations = selected.flatMap((trade) =>
      trade.openedAt !== null && trade.closedAt !== null && trade.closedAt >= trade.openedAt
        ? [(trade.closedAt - trade.openedAt) / DAY_MS]
        : []
    );
    return durations.length === selected.length && durations.length > 0
      ? durations.reduce((sum, value) => sum + value, 0) / durations.length
      : null;
  };
  const winnersHolding = averageHoldingDays(winners);
  const losersHolding = averageHoldingDays(losers);
  if (winnersHolding !== null && losersHolding !== null) {
    addStatistic(statistics, 'Дней удержания: сделки в плюсе', `${formatAmount(winnersHolding)} дн`);
    addStatistic(statistics, 'Дней удержания: сделки в минусе', `${formatAmount(losersHolding)} дн`);
  }

  const purchaseValue = trades.reduce(
    (sum, trade) => sum + (trade.purchaseValue ?? 0),
    0
  );
  const allPurchaseValuesAvailable = trades.every((trade) => trade.purchaseValue !== null);
  if (allPurchaseValuesAvailable && purchaseValue > 0) {
    addStatistic(
      statistics,
      'Realized PnL (%)',
      `${formatAmount((trades.reduce((sum, trade) => sum + trade.profit, 0) / purchaseValue) * 100)}%`
    );
  }
}

function getXtbSheetRows(workbook: XLSX.WorkBook) {
  const rowsByName = new Map<string, Row[]>();
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (sheet) {
      rowsByName.set(
        name.trim().toLowerCase(),
        XLSX.utils.sheet_to_json<Row>(sheet, { header: 1, raw: true, defval: '' })
      );
    }
  }
  return rowsByName;
}

// Some XLSX exports leave local ZIP sizes or data descriptors inconsistent with the central directory.
function repairZeroLocalZipSizes(bytes: Uint8Array) {
  const endOfCentralDirectorySignature = [0x50, 0x4b, 0x05, 0x06];
  const centralDirectorySignature = [0x50, 0x4b, 0x01, 0x02];
  const localFileSignature = [0x50, 0x4b, 0x03, 0x04];
  const hasSignature = (offset: number, signature: number[]) =>
    signature.every((value, byteIndex) => bytes[offset + byteIndex] === value);
  const minEndOffset = Math.max(0, bytes.length - 22 - 0xffff);
  let endOffset = -1;

  for (let offset = bytes.length - 22; offset >= minEndOffset; offset -= 1) {
    if (hasSignature(offset, endOfCentralDirectorySignature)) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0 || endOffset + 22 > bytes.length) {
    return bytes;
  }

  const readUint16 = (offset: number) => bytes[offset] | (bytes[offset + 1] << 8);
  const readUint32 = (offset: number) =>
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>> 0;
  const entryCount = readUint16(endOffset + 10);
  let directoryOffset = readUint32(endOffset + 16);
  const repaired = bytes.slice();
  let changed = false;
  const writeUint16 = (offset: number, value: number) => {
    repaired[offset] = value & 0xff;
    repaired[offset + 1] = (value >>> 8) & 0xff;
  };
  const writeUint32 = (offset: number, value: number) => {
    repaired[offset] = value & 0xff;
    repaired[offset + 1] = (value >>> 8) & 0xff;
    repaired[offset + 2] = (value >>> 16) & 0xff;
    repaired[offset + 3] = (value >>> 24) & 0xff;
  };

  for (let index = 0; index < entryCount; index += 1) {
    if (
      directoryOffset + 46 > bytes.length ||
      !hasSignature(directoryOffset, centralDirectorySignature)
    ) {
      return bytes;
    }

    const compressedSize = readUint32(directoryOffset + 20);
    const uncompressedSize = readUint32(directoryOffset + 24);
    const nameLength = readUint16(directoryOffset + 28);
    const extraLength = readUint16(directoryOffset + 30);
    const commentLength = readUint16(directoryOffset + 32);
    const localOffset = readUint32(directoryOffset + 42);
    const nextDirectoryOffset =
      directoryOffset + 46 + nameLength + extraLength + commentLength;

    if (nextDirectoryOffset > bytes.length) {
      return bytes;
    }
    directoryOffset = nextDirectoryOffset;

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff ||
      localOffset + 30 > bytes.length ||
      !hasSignature(localOffset, localFileSignature)
    ) {
      continue;
    }

    const localFlags = readUint16(localOffset + 6);
    const localNameLength = readUint16(localOffset + 26);
    const localExtraLength = readUint16(localOffset + 28);
    if (localOffset + 30 + localNameLength + localExtraLength > bytes.length) {
      continue;
    }

    const hasDataDescriptor = (localFlags & 0x8) !== 0;
    if (hasDataDescriptor) {
      // The parser reads descriptor sizes from the file body, which may be missing or malformed.
      writeUint16(localOffset + 6, localFlags & ~0x8);
      changed = true;
    }

    for (const [fieldOffset, centralValue] of [
      [18, compressedSize],
      [22, uncompressedSize],
    ]) {
      if (hasDataDescriptor) {
        writeUint32(localOffset + fieldOffset, centralValue);
        changed = true;
      } else if (readUint32(localOffset + fieldOffset) === 0 && centralValue !== 0) {
        writeUint32(localOffset + fieldOffset, centralValue);
        changed = true;
      }
    }
  }

  return changed ? repaired : bytes;
}

export function parseXtbWorkbook(
  bytes: Uint8Array,
  name: string,
  size: number | null
): ImportedReport {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(repairZeroLocalZipSizes(bytes), {
      type: 'array',
      cellDates: false,
    });
  } catch {
    throw new Error('Не удалось прочитать XLSX. Проверьте, что это не поврежденный файл.');
  }

  const rowsByName = getXtbSheetRows(workbook);
  const closedRows = rowsByName.get('closed positions') ?? [];
  const cashRows = rowsByName.get('cash operations') ?? [];
  const openRows = rowsByName.get('open positions') ?? [];
  let period = findPeriod([closedRows, cashRows, openRows]);
  const closedTable = getTable(closedRows, ['Ticker', 'Profit/Loss']);
  const cashTable = getTable(cashRows, ['Type', 'Amount']);
  const openPositionTable = getTable(openRows, [
    'Instrument/Position',
    'Ticker',
    'Value',
  ]);
  const openSummaryTable = getTable(openRows, ['Metric', 'Amount', 'Currency']);

  if (!closedTable && !cashTable && !openPositionTable && !openSummaryTable) {
    throw new Error('В XLSX не найдены листы или таблицы формата «История операций» XTB.');
  }

  const statistics: StatementStatistic[] = [];
  const currenciesByProduct = new Map<string, Set<string>>();
  const openValueByCurrency = new Map<string, number>();
  const openProfitByCurrency = new Map<string, number>();

  if (openSummaryTable) {
    for (const row of openSummaryTable.rows) {
      const metric = normalize(getCell(row, openSummaryTable.headers, 'Metric'));
      const amount = toNumber(getCell(row, openSummaryTable.headers, 'Amount'));
      const currency = String(getCell(row, openSummaryTable.headers, 'Currency') ?? '')
        .trim()
        .toUpperCase();
      const product = String(getCell(row, openSummaryTable.headers, 'Product') ?? '').trim();
      if (amount === null || !currency || !product) {
        continue;
      }

      const productCurrencies = currenciesByProduct.get(product) ?? new Set<string>();
      productCurrencies.add(currency);
      currenciesByProduct.set(product, productCurrencies);
      if (metric === 'open position value') {
        openValueByCurrency.set(
          currency,
          (openValueByCurrency.get(currency) ?? 0) + amount
        );
      } else if (metric === 'open position profit') {
        openProfitByCurrency.set(
          currency,
          (openProfitByCurrency.get(currency) ?? 0) + amount
        );
      }
    }
  }

  const currencies = new Set([
    ...openValueByCurrency.keys(),
    ...openProfitByCurrency.keys(),
  ]);
  const fileCurrency = /^([A-Z]{3,4})_/i.exec(name)?.[1]?.toUpperCase();
  const accountCurrency =
    currencies.size === 1
      ? Array.from(currencies)[0]
      : currencies.size === 0 && fileCurrency && ACCOUNT_CURRENCIES.has(fileCurrency)
        ? fileCurrency
        : undefined;
  const positions: StatementPosition[] = [];
  const cashFlows: Array<{ date: string; amount: number }> = [];
  if (openPositionTable) {
    for (const row of openPositionTable.rows) {
      const ticker = String(getCell(row, openPositionTable.headers, 'Ticker') ?? '').trim();
      const type = String(getCell(row, openPositionTable.headers, 'Type') ?? '').trim();
      const value = toNumber(getCell(row, openPositionTable.headers, 'Value'));
      const volume = toNumber(getCell(row, openPositionTable.headers, 'Volume'));
      const product = String(getCell(row, openPositionTable.headers, 'Product') ?? '').trim();
      if (!ticker || type || value === null) {
        continue;
      }

      const productCurrencies = currenciesByProduct.get(product);
      const currency =
        productCurrencies?.size === 1
          ? Array.from(productCurrencies)[0]
          : productCurrencies === undefined && currencies.size === 0
            ? accountCurrency
            : undefined;
      positions.push({
        number: String(positions.length + 1),
        symbol: ticker,
        instrumentName: String(
          getCell(row, openPositionTable.headers, 'Instrument/Position') ?? ticker
        ).trim(),
        isin: '',
        assetClass: String(getCell(row, openPositionTable.headers, 'Category') ?? '').trim(),
        marketValue: formatMoney(value, currency),
        volume: volume === null ? '' : formatAmount(volume),
      });
    }
  }

  if (currencies.size === 1) {
    const currency = Array.from(currencies)[0];
    const openValue = openValueByCurrency.get(currency);
    const openProfit = openProfitByCurrency.get(currency);
    if (openValue !== undefined) {
      addStatistic(
        statistics,
        'Стоимость открытых позиций',
        formatMoney(openValue, currency)
      );
    }
    if (openProfit !== undefined) {
      addStatistic(statistics, 'Unrealized PnL', formatMoney(openProfit, currency, true));
      const costBasis = openValue === undefined ? null : openValue - openProfit;
      addStatistic(
        statistics,
        'Unrealized PnL (%)',
        costBasis !== null && costBasis > 0
          ? `${formatAmount((openProfit / costBasis) * 100)}%`
          : '— (нет стоимости приобретения)'
      );
    }
  }

  const trades = getClosedTrades(closedTable);
  addTradeMetrics(statistics, trades, accountCurrency);
  if (trades.length > 0) {
    const realizedProfit = trades.reduce((sum, trade) => sum + trade.profit, 0);
    addStatistic(
      statistics,
      'Realized PnL',
      formatMoney(realizedProfit, accountCurrency, true)
    );
    addStatistic(statistics, 'Прибыль / убыток', formatMoney(realizedProfit, accountCurrency, true));
  }

  if (cashTable) {
    const operationTotals = new Map<string, number>();
    let totalIncome = 0;
    let tradedValue = 0;
    let cashBalance = 0;
    let firstOperation: { time: number; type: string } | null = null;
    for (const row of cashTable.rows) {
      const type = String(getCell(row, cashTable.headers, 'Type') ?? '').trim();
      const amount = toNumber(getCell(row, cashTable.headers, 'Amount'));
      if (!type || amount === null) {
        continue;
      }

      const normalizedType = normalize(type);
      // Строка «Total» — итог листа, не операция.
      if (normalizedType === 'total') {
        continue;
      }
      cashBalance += amount;
      const time = toTimestamp(getCell(row, cashTable.headers, 'Time'));
      if (time !== null && (!firstOperation || time < firstOperation.time)) {
        firstOperation = { time, type: normalizedType };
      }
      const label =
        /dividend|дивиденд/.test(normalizedType)
          ? 'Дивиденды'
          : /withholding tax|interest tax|tax|налог/.test(normalizedType)
            ? 'Налоги'
            : /free funds interest|interest|процент/.test(normalizedType)
              ? 'Проценты на свободные средства'
              : /commission|fee|sec fee|stamp duty|комисси|сбор/.test(normalizedType)
                ? 'Комиссии'
                : /deposit|top.?up|transfer in|пополн|внесени/.test(normalizedType)
                  ? 'Пополнения'
                  : /withdraw|transfer out|вывод|сняти/.test(normalizedType)
                    ? 'Выводы'
                    : /swap|rollover|своп/.test(normalizedType)
                      ? 'Свопы'
                      : null;
      if (label) {
        operationTotals.set(label, (operationTotals.get(label) ?? 0) + amount);
      }
      if ((label === 'Пополнения' || label === 'Выводы') && time !== null) {
        cashFlows.push({ date: new Date(time).toISOString().slice(0, 10), amount });
      }
      if (/^(?:dividend|free funds interest|interest)$/.test(normalizedType)) {
        totalIncome += amount;
      }
      if (/^(?:stock purchase|stock sell)$/.test(normalizedType)) {
        tradedValue += Math.abs(amount);
      }
    }

    for (const [label, amount] of operationTotals) {
      addStatistic(statistics, label, formatMoney(amount, accountCurrency));
    }
    addStatistic(statistics, 'Общий доход', formatMoney(totalIncome, accountCurrency));
    addStatistic(statistics, 'Объем сделок', formatMoney(tradedValue, accountCurrency));

    // Выгрузка за всю историю: сумма всех денежных операций = текущий остаток денег на счёте,
    // а стоимость счёта = остаток + стоимость открытых позиций. Признаки полной истории:
    // первая операция — пополнение, и до неё в периоде выгрузки больше месяца без операций.
    // Тогда начало периода сдвигается на первую операцию, чтобы пересчёт «в год» не делил на пустые годы.
    const openValue = accountCurrency ? openValueByCurrency.get(accountCurrency) : undefined;
    const firstDate = firstOperation ? new Date(firstOperation.time).toISOString().slice(0, 10) : null;
    if (
      period?.kind === 'range' &&
      firstOperation &&
      firstDate &&
      /deposit|top.?up|пополн/.test(firstOperation.type) &&
      firstOperation.time - Date.parse(period.start) > 31 * DAY_MS &&
      openValue !== undefined &&
      cashBalance >= 0
    ) {
      addStatistic(statistics, 'Свободные средства', formatMoney(cashBalance, accountCurrency));
      addStatistic(statistics, 'Стоимость счета', formatMoney(cashBalance + openValue, accountCurrency));
      addStatistic(statistics, 'Стоимость счёта: расчёт', `остаток денег + позиции; вся история с ${firstDate}`);
      period = { ...period, start: firstDate };
    }
  }

  if (closedTable) {
    const commission = sumColumn(closedTable.rows, closedTable.headers, 'Commission');
    const swaps =
      sumColumn(closedTable.rows, closedTable.headers, 'Swap') ?? 0;
    const rollover =
      sumColumn(closedTable.rows, closedTable.headers, 'Rollover') ?? 0;
    if (commission !== null) {
      const previousCommission = toNumber(
        statistics.find((item) => item.label === 'Комиссии')?.value
      );
      addStatistic(
        statistics,
        'Комиссии',
        formatMoney(
          -(Math.abs(previousCommission ?? 0) + Math.abs(commission)),
          accountCurrency
        )
      );
    }
    if (swaps !== 0 || rollover !== 0) {
      const previousSwaps = toNumber(
        statistics.find((item) => item.label === 'Свопы')?.value
      );
      addStatistic(
        statistics,
        'Свопы',
        formatMoney((previousSwaps ?? 0) + swaps + rollover, accountCurrency)
      );
    }
  }

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    size,
    period,
    statistics,
    accountCurrency,
    positions,
    cashFlows: cashFlows.length ? cashFlows : undefined,
    analysisError:
      !period && statistics.length === 0 && positions.length === 0
        ? 'В файле не найден период, денежные операции или открытые позиции.'
        : undefined,
  };
}
