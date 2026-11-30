'use strict';

const path = require('path');
const { parseCsvText } = require('./csv');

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

function normalizeRow(row, preset, rowNumber) {
  const title = clean(value(row, 'title', 'name'), 500);
  const mediaType = inferMediaType(row, preset);
  const yearText = clean(value(row, 'year', 'pubdate', 'date'), 40);
  const yearMatch = yearText.match(/\b(18|19|20)\d{2}\b/);
  const normalized = {
    title,
    media_type: mediaType,
    year: yearMatch ? Number(yearMatch[0]) : null,
    format: clean(value(row, 'format', 'formats'), 120) || null,
    creator: clean(value(row, 'authors', 'author', 'director', 'artist'), 500) || null,
    edition: clean(value(row, 'edition'), 255) || null,
    identifiers: {
      isbn: clean(value(row, 'isbn', 'isbn13'), 80) || null,
      upc: clean(value(row, 'upc', 'ean', 'ean_upc'), 80) || null,
      asin: clean(value(row, 'asin'), 80) || null
    },
    notes: clean(value(row, 'notes', 'comments'), 2000) || null
  };
  const errors = [];
  const warnings = [];
  if (!title) errors.push({ code: 'title_required', field: 'title', message: 'A title is required.' });
  if (!MEDIA_TYPES.has(mediaType))
    errors.push({ code: 'media_type_invalid', field: 'media_type', message: 'A supported media type is required.' });
  if (yearText && !yearMatch) warnings.push({ code: 'year_unrecognized', field: 'year', message: 'The year could not be recognized.' });
  if (!normalized.identifiers.isbn && !normalized.identifiers.upc && !normalized.identifiers.asin) {
    warnings.push({ code: 'identifier_missing', field: 'identifiers', message: 'No ISBN, UPC/EAN, or ASIN was found.' });
  }
  return { rowNumber, sourceData: row, normalizedData: normalized, errors, warnings, status: errors.length ? 'invalid' : 'valid' };
}

function prepareStaging(buffer, preset) {
  if (!PRESETS.has(preset)) throw new Error('Unknown file import preset');
  const parsed = detectAndParse(buffer);
  const rows = parsed.rows.map((row, index) => normalizeRow(row, preset, index + 2));
  return {
    headers: parsed.headers.map((header) => clean(header, 160)),
    mapping: mappingFor(parsed.headers, preset),
    encoding: parsed.encoding,
    delimiter: parsed.delimiter,
    rows,
    validCount: rows.filter((row) => row.status === 'valid').length,
    invalidCount: rows.filter((row) => row.status === 'invalid').length
  };
}

module.exports = { MAX_ROWS, PRESETS, safeFilename, prepareStaging };
