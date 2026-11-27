#!/usr/bin/env node
// Генерирует src/utils/sp500-dividend-yields.ts из таблицы Р. Шиллера (ie_data.xls, https://shillerdata.com/).
// Запускается разработчиком перед релизом; приложение ничего не скачивает.
//
//   node scripts/update-sp500-dividends.js путь/к/ie_data.xls
//
// В листе Data: колонка A — дата (2026.1 = октябрь 2026), B — P (среднее S&P 500 за месяц),
// C — D (дивиденды за 12 месяцев на единицу индекса). Годовая дивидендная доходность месяца = D / P.
// Месяцы без D (последние 2–3 месяца в таблице) не записываются: приложение их не экстраполирует.

const fs = require('fs');
const path = require('path');
const XLSX = require('@e965/xlsx');

const FIRST_YEAR = 2006;
const source = process.argv[2];
if (!source) {
  console.error('Usage: node scripts/update-sp500-dividends.js <ie_data.xls>');
  process.exit(1);
}

const workbook = XLSX.readFile(source);
const sheet = workbook.Sheets.Data;
if (!sheet) {
  console.error('Sheet "Data" not found.');
  process.exit(1);
}

const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
const yields = [];
for (const row of rows) {
  const [date, price, dividend] = row;
  if (typeof date !== 'number' || typeof price !== 'number' || typeof dividend !== 'number') continue;
  const year = Math.floor(date);
  const month = Math.round((date - year) * 100);
  if (year < FIRST_YEAR || month < 1 || month > 12 || price <= 0 || dividend <= 0) continue;
  const value = dividend / price;
  // Защита от сдвига колонок: доходность S&P 500 за десятилетия была в пределах 1–4%.
  if (value < 0.005 || value > 0.06) {
    console.error(`Suspicious dividend yield ${value} for ${year}-${month}; check the file layout.`);
    process.exit(1);
  }
  yields.push([`${year}-${String(month).padStart(2, '0')}`, Number(value.toFixed(6))]);
}

if (yields.length < 12) {
  console.error('Too few months with dividends found.');
  process.exit(1);
}

const last = yields[yields.length - 1][0];
const generatedAt = new Date().toISOString().slice(0, 10);
const body = yields.map(([month, value]) => `  ['${month}', ${value}],`).join('\n');
const output = `// Сгенерировано scripts/update-sp500-dividends.js ${generatedAt}; не редактировать вручную.
// Источник: Robert J. Shiller, ie_data.xls (https://shillerdata.com/), колонки P и D.
// Значение — годовая дивидендная доходность S&P 500 в месяце (D / P).

export const SP500_DIVIDENDS_SOURCE = 'Shiller';
export const SP500_DIVIDENDS_LAST_MONTH = '${last}';

export const SP500_DIVIDEND_YIELDS: ReadonlyArray<readonly [month: string, annualYield: number]> = [
${body}
];
`;

const target = path.join(__dirname, '..', 'src', 'utils', 'sp500-dividend-yields.ts');
fs.writeFileSync(target, output);
console.log(`Wrote ${yields.length} months (${yields[0][0]} … ${last}) to ${path.relative(process.cwd(), target)}`);
