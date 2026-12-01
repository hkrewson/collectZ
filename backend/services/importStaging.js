'use strict';

const path = require('path');
const { parseCsvText } = require('./csv');
const { mapDeliciousItemTypeToMediaType } = require('./importMapping');

const PRESETS = new Set(['collectz', 'calibre', 'delicious']);
const MEDIA_TYPES = new Set(['movie', 'tv_series', 'tv_episode', 'book', 'audio', 'game', 'comic_book']);
const MAX_ROWS = 5000;

function clean(value, limit = 1000) {
  return String(value ?? '')
    .trim()
    .slice(0, limit);
}

function value(row, ...names) {
  const entries = Object.entries(row || {});
  for (const name of names) {
    const found = entries.find(([key]) => clean(key).toLowerCase() === name.toLowerCase());
    if (found) return found[1];
  }
  return '';
}

function safeFilename(filename) {
  return (path.basename(clean(filename, 255)) || 'import.csv').replace(/[^A-Za-z0-9._ -]/g, '_').slice(-255);
}

function detectAndParse(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('CSV file is empty');
  if (buffer.includes(0)) throw new Error('CSV must be UTF-8 text');
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (text.includes('\uFFFD')) throw new Error('CSV must use UTF-8 encoding');
  const parsed = parseCsvText(text);
  if (!parsed.headers.length) throw new Error('CSV is empty');
  if (parsed.rows.length > MAX_ROWS) throw new Error(`CSV exceeds the ${MAX_ROWS} row staging limit`);
  return { ...parsed, encoding: 'utf-8', delimiter: ',' };
}

function inferMediaType(row, preset) {
  if (preset === 'calibre') {
    const tags = clean(value(row, 'tags')).toLowerCase();
    const formats = clean(value(row, 'formats', 'format')).toLowerCase();
    return tags.includes('comic') || tags.includes('manga') || /\b(cbz|cbr)\b/.test(formats) ? 'comic_book' : 'book';
  }
  const raw = clean(value(row, 'media_type', 'media type', 'type', 'item type'))
    .toLowerCase()
    .replace(/[ -]+/g, '_');
  const aliases = {
    film: 'movie',
    movies: 'movie',
    television: 'tv_series',
    tv: 'tv_series',
    books: 'book',
    comic: 'comic_book',
    comics: 'comic_book',
    music: 'audio'
  };
  return aliases[raw] || raw || (preset === 'delicious' ? 'movie' : '');
}

function normalizeStagedMediaType(valueToNormalize, preset = '') {
  const raw = clean(valueToNormalize, 80);
  if (!raw) return '';
  if (preset === 'delicious') return mapDeliciousItemTypeToMediaType(raw) || raw.toLowerCase().replace(/[ -]+/g, '_');
  const normalized = raw.toLowerCase().replace(/[ -]+/g, '_');
  const aliases = {
    film: 'movie',
    movies: 'movie',
    television: 'tv_series',
    tv: 'tv_series',
    books: 'book',
    comic: 'comic_book',
    comics: 'comic_book',
    music: 'audio',
    videogame: 'game',
    video_game: 'game'
  };
  return aliases[normalized] || normalized;
}

function mappingFor(headers, preset) {
  const aliases = {
    title: ['title', 'name'],
    media_type: ['media_type', 'media type', 'type', 'item type'],
    year: ['year', 'pubdate', 'date'],
    format: ['format', 'formats'],
    creator: ['authors', 'author', 'director', 'artist'],
    isbn: ['isbn', 'isbn13'],
    upc: ['upc', 'ean', 'ean_upc'],
    asin: ['asin'],
    edition: ['edition'],
    notes: ['notes', 'comments']
  };
  const map = {};
  for (const header of headers) {
    const normalized = clean(header).toLowerCase();
    const target = Object.entries(aliases).find(([, names]) => names.includes(normalized))?.[0];
    if (target && !map[target]) map[target] = header;
  }
  if (preset === 'calibre') map.media_type = '$inferred:calibre';
  return map;
}

function mappedValue(row, mapping, field, ...fallbackNames) {
  const source = mapping?.[field];
  if (source && !String(source).startsWith('$inferred:')) return row?.[source] ?? '';
  return value(row, ...fallbackNames);
}

function validateNormalized(normalized) {
  const title = clean(normalized?.title, 500);
  const mediaType = clean(normalized?.media_type, 40);
  const year = normalized?.year === null || normalized?.year === '' || normalized?.year === undefined ? null : Number(normalized.year);
  const result = {
    title,
    media_type: mediaType,
    year: Number.isInteger(year) && year >= 1800 && year <= 2100 ? year : null,
    format: clean(normalized?.format, 120) || null,
    creator: clean(normalized?.creator, 500) || null,
    edition: clean(normalized?.edition, 255) || null,
    identifiers: {
      isbn: clean(normalized?.identifiers?.isbn, 80) || null,
      upc: clean(normalized?.identifiers?.upc, 80) || null,
      asin: clean(normalized?.identifiers?.asin, 80) || null
    },
    notes: clean(normalized?.notes, 2000) || null
  };
  const errors = [];
  const warnings = [];
  if (!title) errors.push({ code: 'title_required', field: 'title', message: 'A title is required.' });
  if (!MEDIA_TYPES.has(mediaType))
    errors.push({ code: 'media_type_invalid', field: 'media_type', message: 'A supported media type is required.' });
  if (year !== null && result.year === null)
    warnings.push({ code: 'year_unrecognized', field: 'year', message: 'The year must be between 1800 and 2100.' });
  if (!result.identifiers.isbn && !result.identifiers.upc && !result.identifiers.asin) {
    warnings.push({ code: 'identifier_missing', field: 'identifiers', message: 'No ISBN, UPC/EAN, or ASIN was found.' });
  }
  return { normalizedData: result, errors, warnings, status: errors.length ? 'invalid' : 'valid' };
}

function normalizeRow(row, preset, rowNumber, mapping = mappingFor(Object.keys(row || {}), preset)) {
  const title = clean(mappedValue(row, mapping, 'title', 'title', 'name'), 500);
  const inferredType = inferMediaType(row, preset);
  const mappedType = clean(mappedValue(row, mapping, 'media_type', 'media_type', 'media type', 'type', 'item type'));
  const mediaType = normalizeStagedMediaType(
    mapping?.media_type === '$inferred:calibre' ? inferredType : mappedType || inferredType,
    preset
  );
  const yearText = clean(mappedValue(row, mapping, 'year', 'year', 'pubdate', 'date'), 40);
  const yearMatch = yearText.match(/\b(18|19|20)\d{2}\b/);
  const normalized = {
    title,
    media_type: mediaType,
    year: yearMatch ? Number(yearMatch[0]) : null,
    format: clean(mappedValue(row, mapping, 'format', 'format', 'formats'), 120) || null,
    creator: clean(mappedValue(row, mapping, 'creator', 'authors', 'author', 'director', 'artist'), 500) || null,
    edition: clean(mappedValue(row, mapping, 'edition', 'edition'), 255) || null,
    identifiers: {
      isbn: clean(mappedValue(row, mapping, 'isbn', 'isbn', 'isbn13'), 80) || null,
      upc: clean(mappedValue(row, mapping, 'upc', 'upc', 'ean', 'ean_upc'), 80) || null,
      asin: clean(mappedValue(row, mapping, 'asin', 'asin'), 80) || null
    },
    notes: clean(mappedValue(row, mapping, 'notes', 'notes', 'comments'), 2000) || null
  };
  const validated = validateNormalized(normalized);
  if (yearText && !yearMatch) {
    validated.warnings = validated.warnings.filter((warning) => warning.code !== 'year_unrecognized');
    validated.warnings.push({ code: 'year_unrecognized', field: 'year', message: 'The year could not be recognized.' });
  }
  return { rowNumber, sourceData: row, ...validated };
}

function prepareStaging(buffer, preset) {
  if (!PRESETS.has(preset)) throw new Error('Unknown file import preset');
  const parsed = detectAndParse(buffer);
  const mapping = mappingFor(parsed.headers, preset);
  const rows = parsed.rows.map((row, index) => normalizeRow(row, preset, index + 2, mapping));
  return {
    headers: parsed.headers.map((header) => clean(header, 160)),
    mapping,
    encoding: parsed.encoding,
    delimiter: parsed.delimiter,
    rows,
    validCount: rows.filter((row) => row.status === 'valid').length,
    invalidCount: rows.filter((row) => row.status === 'invalid').length
  };
}

module.exports = {
  MAX_ROWS,
  MEDIA_TYPES,
  PRESETS,
  safeFilename,
  mappingFor,
  normalizeStagedMediaType,
  normalizeRow,
  validateNormalized,
  prepareStaging
};
