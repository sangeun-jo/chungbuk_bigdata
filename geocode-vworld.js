#!/usr/bin/env node

const fs = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_INPUT = path.join(__dirname, 'heritage.csv');
const DEFAULT_OUTPUT = path.join(__dirname, 'heritage.geocoded.csv');
const DEFAULT_KEY = process.env.VWORLD_KEY || '7362468A-8386-3A88-9D21-448AE005F17D';

function parseArgs(argv) {
  const options = {
    input: DEFAULT_INPUT,
    output: DEFAULT_OUTPUT,
    key: DEFAULT_KEY,
    limit: Infinity,
    delayMs: 150,
  };

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];

    if (arg === '--input' && next) {
      options.input = path.resolve(next);
      i += 1;
    } else if (arg === '--output' && next) {
      options.output = path.resolve(next);
      i += 1;
    } else if (arg === '--key' && next) {
      options.key = next;
      i += 1;
    } else if (arg === '--limit' && next) {
      options.limit = Number(next);
      i += 1;
    } else if (arg === '--delay' && next) {
      options.delayMs = Number(next);
      i += 1;
    }
  }

  return options;
}

function splitCsvLine(line) {
  const values = [];
  let current = '';
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"') {
      if (quoted && next === '"') {
        current += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      values.push(current);
      current = '';
    } else {
      current += char;
    }
  }

  values.push(current);
  return values;
}

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];

  const headers = splitCsvLine(lines[0]).map((header) => header.trim());
  return lines.slice(1).map((line) => {
    const values = splitCsvLine(line);
    const row = {};
    headers.forEach((header, index) => {
      row[header] = (values[index] || '').trim();
    });
    return row;
  });
}

function escapeCsvValue(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function toCsv(rows) {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((header) => escapeCsvValue(row[header])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestCoord({ key, address, type }) {
  const url = new URL('https://api.vworld.kr/req/address');
  url.searchParams.set('service', 'address');
  url.searchParams.set('request', 'GetCoord');
  url.searchParams.set('version', '2.0');
  url.searchParams.set('crs', 'EPSG:4326');
  url.searchParams.set('size', '1');
  url.searchParams.set('page', '1');
  url.searchParams.set('format', 'json');
  url.searchParams.set('errorformat', 'json');
  url.searchParams.set('key', key);
  url.searchParams.set('type', type);
  url.searchParams.set('address', address);

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${address}`);
  }

  const payload = await response.json();
  const result = payload?.response?.result;
  const point = result?.point;
  if (!point?.x || !point?.y) return null;

  return {
    lng: Number(point.x),
    lat: Number(point.y),
    type,
  };
}

async function geocodeAddress(key, address) {
  const attempts = ['road', 'parcel'];
  for (const type of attempts) {
    try {
      const result = await requestCoord({ key, address, type });
      if (result) return result;
    } catch (error) {
      if (type === attempts.at(-1)) {
        return null;
      }
    }
  }
  return null;
}

async function main() {
  const options = parseArgs(process.argv);

  if (!options.key) {
    throw new Error('VWorld API key is required. Set VWORLD_KEY or use --key.');
  }

  const inputText = await fs.readFile(options.input, 'utf8');
  const rows = parseCsv(inputText);
  const items = rows.slice(0, Number.isFinite(options.limit) ? options.limit : rows.length);

  const outputRows = [];
  let successCount = 0;

  for (let index = 0; index < items.length; index += 1) {
    const row = items[index];
    const address = row.address || '';
    let lat = '';
    let lng = '';
    let geocodeType = '';
    let geocodeStatus = 'empty';

    if (address) {
      const result = await geocodeAddress(options.key, address);
      if (result) {
        lat = String(result.lat);
        lng = String(result.lng);
        geocodeType = result.type;
        geocodeStatus = 'ok';
        successCount += 1;
      } else {
        geocodeStatus = 'not_found';
      }
    }

    outputRows.push({
      title: row.title || '',
      address,
      thumbnail: row.thumbnail || '',
      lat,
      lng,
      geocode_type: geocodeType,
      geocode_status: geocodeStatus,
    });

    process.stdout.write(`\r${index + 1}/${items.length} processed, ${successCount} matched`);
    if (index < items.length - 1) {
      await sleep(options.delayMs);
    }
  }

  process.stdout.write('\n');
  await fs.writeFile(options.output, toCsv(outputRows), 'utf8');
  console.log(`Wrote ${outputRows.length} rows to ${options.output}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});