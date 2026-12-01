'use strict';

const path = require('path');
const { parseCsvText } = require('./csv');
const { mapDeliciousItemTypeToMediaType } = require('./importMapping');
const { normalizeDeliciousRow } = require('./deliciousNormalize');

const PRESETS = new Set(['collectz', 'calibre', 'delicious']);
const MEDIA_TYPES = new Set(['movie', 'tv_series', 'tv_episode', 'book', 'audio', 'game', 'comic_book']);
const MAX_ROWS = 5000;
const STAGED_IMPORT_FIELDS = Object.freeze([
  'title',
  'original_title',
  'media_type',
  'release_date',
  'year',
  'format',
  'owned_formats',
  'creator',
  'genre',
  'director',
  'cast',
  'rating',
  'user_rating',
  'overview',
  'runtime',
  'external_url',
  'image_url',
  'isbn',
  'upc',
  'asin',
  'edition',
  'publisher',
  'series',
  'series_index',
  'issue_number',
  'volume',
  'writer',
  'artist',
  'platform',
  'developer',
  'region',
  'location',
  'signed_by',
  'signed_role',
  'signed_on',
  'signed_at',
  'notes'
]);
const DETAIL_FIELDS = Object.freeze([
  'publisher',
  'series',
  'series_index',
  'issue_number',
  'volume',
  'writer',
  'artist',
  'platform',
  'developer',
  'region'
]);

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
    original_title: ['original_title', 'original title'],
    media_type: ['media_type', 'media type', 'type', 'item type'],
    release_date: ['release_date', 'release date', 'pubdate', 'publication date'],
    year: ['year', 'pubdate', 'date'],
    format: ['format', 'formats'],
    owned_formats: ['owned_formats', 'owned formats'],
    creator: ['authors', 'author', 'creator'],
    genre: ['genre', 'genres'],
    director: ['director'],
    cast: ['cast', 'actors', 'actor'],
    rating: ['rating'],
    user_rating: ['user_rating', 'user rating'],
    overview: ['overview', 'summary', 'description'],
    runtime: ['runtime'],
    external_url: ['external_url', 'external url', 'tmdb_url', 'tmdb url'],
    image_url: ['image_url', 'image url', 'poster_path', 'poster path'],
    isbn: ['isbn', 'isbn13'],
    upc: ['upc', 'ean', 'ean_upc'],
    asin: ['asin', 'amazon_item_id', 'amazon item id', 'amazon link'],
    edition: ['edition'],
    publisher: ['publisher'],
    series: ['series'],
    series_index: ['series_index', 'series index'],
    issue_number: ['issue_number', 'issue number'],
    volume: ['volume'],
    writer: ['writer'],
    artist: ['artist'],
    platform: ['platform'],
    developer: ['developer'],
    region: ['region'],
    location: ['location'],
    signed_by: ['signed_by', 'signed by'],
    signed_role: ['signed_role', 'signed role'],
    signed_on: ['signed_on', 'signed on'],
    signed_at: ['signed_at', 'signed at'],
    notes: ['notes', 'comments']
  };
  const map = {};
  for (const header of headers) {
    const normalized = clean(header).toLowerCase();
    const target = Object.entries(aliases).find(([, names]) => names.includes(normalized))?.[0];
    if (target && !map[target]) map[target] = header;
  }
  if (preset === 'calibre') map.media_type = '$inferred:calibre';
  if (preset === 'delicious' && map.rating) {
    map.user_rating = map.rating;
    delete map.rating;
  }
  if (preset === 'delicious' && !map.platform) map.platform = '$inferred:delicious-platform';
  return map;
}

function mappedValue(row, mapping, field, ...fallbackNames) {
  const source = mapping?.[field];
  if (source && !String(source).startsWith('$inferred:')) return row?.[source] ?? '';
  return value(row, ...fallbackNames);
}

function mappedSourceIs(mapping, field, source) {
  return clean(mapping?.[field], 160).toLowerCase() === source.toLowerCase();
}

function dateOnly(valueToNormalize) {
  const raw = clean(valueToNormalize, 80);
  if (!raw) return null;
  const iso = raw.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) {
    const candidate = `${iso[1]}-${String(iso[2]).padStart(2, '0')}-${String(iso[3]).padStart(2, '0')}`;
    const parsed = new Date(`${candidate}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate) return candidate;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function finiteNumber(valueToNormalize, { min = -Infinity, max = Infinity } = {}) {
  if (valueToNormalize === null || valueToNormalize === undefined || clean(valueToNormalize) === '') return null;
  const parsed = Number(valueToNormalize);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function ownedFormats(valueToNormalize, fallback = '') {
  const values = Array.isArray(valueToNormalize) ? valueToNormalize : clean(valueToNormalize, 1000).split(/[|;,]/);
  const normalized = values.map((entry) => clean(entry, 120)).filter(Boolean);
  if (!normalized.length && clean(fallback, 120)) normalized.push(clean(fallback, 120));
  return [...new Set(normalized)];
}

function validateNormalized(normalized) {
  const title = clean(normalized?.title, 500);
  const mediaType = clean(normalized?.media_type, 40);
  const year = normalized?.year === null || normalized?.year === '' || normalized?.year === undefined ? null : Number(normalized.year);
  const result = {
    title,
    original_title: clean(normalized?.original_title, 500) || null,
    media_type: mediaType,
    release_date: dateOnly(normalized?.release_date),
    year: Number.isInteger(year) && year >= 1800 && year <= 2100 ? year : null,
    format: clean(normalized?.format, 120) || null,
    owned_formats: ownedFormats(normalized?.owned_formats, normalized?.format),
    creator: clean(normalized?.creator, 500) || null,
    genre: clean(normalized?.genre, 500) || null,
    director: clean(normalized?.director, 500) || null,
    cast: clean(normalized?.cast, 2000) || null,
    rating: finiteNumber(normalized?.rating, { min: 0, max: 10 }),
    user_rating: finiteNumber(normalized?.user_rating, { min: 0, max: 10 }),
    overview: clean(normalized?.overview, 5000) || null,
    runtime: finiteNumber(normalized?.runtime, { min: 0, max: 100000 }),
    external_url: clean(normalized?.external_url, 2000) || null,
    image_url: clean(normalized?.image_url, 2000) || null,
    edition: clean(normalized?.edition, 255) || null,
    details: Object.fromEntries(DETAIL_FIELDS.map((field) => [field, clean(normalized?.details?.[field], 500) || null])),
    location: clean(normalized?.location, 255) || null,
    signed_by: clean(normalized?.signed_by, 500) || null,
    signed_role: clean(normalized?.signed_role, 120) || null,
    signed_on: dateOnly(normalized?.signed_on),
    signed_at: clean(normalized?.signed_at, 500) || null,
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
  if (clean(normalized?.release_date) && !result.release_date)
    warnings.push({ code: 'release_date_unrecognized', field: 'release_date', message: 'The release date could not be recognized.' });
  if (clean(normalized?.signed_on) && !result.signed_on)
    warnings.push({ code: 'signed_on_unrecognized', field: 'signed_on', message: 'The signing date could not be recognized.' });
  for (const field of ['rating', 'user_rating']) {
    if (clean(normalized?.[field]) && result[field] === null)
      warnings.push({
        code: `${field}_unrecognized`,
        field,
        message: `${field === 'rating' ? 'Rating' : 'User rating'} must be between 0 and 10.`
      });
  }
  if (clean(normalized?.runtime) && result.runtime === null)
    warnings.push({ code: 'runtime_unrecognized', field: 'runtime', message: 'Runtime must be a positive number.' });
  if (!result.identifiers.isbn && !result.identifiers.upc && !result.identifiers.asin)
    warnings.push({ code: 'identifier_missing', field: 'identifiers', message: 'No ISBN, UPC/EAN, or ASIN was found.' });
  return { normalizedData: result, errors, warnings, status: errors.length ? 'invalid' : 'valid' };
}

function normalizeRow(row, preset, rowNumber, mapping = mappingFor(Object.keys(row || {}), preset)) {
  const delicious = preset === 'delicious' ? normalizeDeliciousRow(row) : null;
  const mappedTitle = clean(mappedValue(row, mapping, 'title', 'title', 'name'), 500);
  const useDeliciousTitle = delicious && mappedSourceIs(mapping, 'title', 'title');
  const title = clean(useDeliciousTitle ? delicious.normalizedTitle : mappedTitle, 500);
  const inferredType = inferMediaType(row, preset);
  const mappedType = clean(mappedValue(row, mapping, 'media_type', 'media_type', 'media type', 'type', 'item type'));
  const mediaType = normalizeStagedMediaType(
    mapping?.media_type === '$inferred:calibre' ? inferredType : mappedType || inferredType,
    preset
  );
  const yearText = clean(mappedValue(row, mapping, 'year', 'year', 'pubdate', 'date'), 40);
  const releaseDateRaw = mappedValue(row, mapping, 'release_date', 'release_date', 'release date', 'pubdate');
  const yearSource = yearText || releaseDateRaw || delicious?.creationDateRaw || '';
  const yearMatch = clean(yearSource, 80).match(/\b(18|19|20)\d{2}\b/);
  const format = clean(mappedValue(row, mapping, 'format', 'format', 'formats'), 120) || null;
  const details = Object.fromEntries(
    DETAIL_FIELDS.map((field) => [
      field,
      clean(
        field === 'platform' && mapping?.platform === '$inferred:delicious-platform'
          ? delicious?.normalizedPlatform
          : mappedValue(row, mapping, field, field, field.replace('_', ' ')),
        500
      ) || null
    ])
  );
  const mappedIsbn = mappedValue(row, mapping, 'isbn', 'isbn', 'isbn13');
  const mappedUpc = mappedValue(row, mapping, 'upc', 'upc', 'ean', 'ean_upc');
  const mappedAsin = mappedValue(row, mapping, 'asin', 'asin', 'amazon_item_id', 'amazon item id');
  const normalized = {
    title,
    original_title:
      clean(
        useDeliciousTitle && delicious.rawTitle !== title
          ? delicious.rawTitle
          : mappedValue(row, mapping, 'original_title', 'original_title', 'original title'),
        500
      ) || null,
    media_type: mediaType,
    release_date: dateOnly(releaseDateRaw),
    year: yearMatch ? Number(yearMatch[0]) : null,
    format,
    owned_formats: ownedFormats(mappedValue(row, mapping, 'owned_formats', 'owned_formats', 'owned formats'), format),
    creator: clean(mappedValue(row, mapping, 'creator', 'authors', 'author', 'creator'), 500) || null,
    genre: clean(mappedValue(row, mapping, 'genre', 'genre', 'genres'), 500) || null,
    director: clean(mappedValue(row, mapping, 'director', 'director'), 500) || null,
    cast: clean(mappedValue(row, mapping, 'cast', 'cast', 'actors', 'actor'), 2000) || null,
    rating: finiteNumber(preset === 'delicious' ? '' : mappedValue(row, mapping, 'rating', 'rating'), { min: 0, max: 10 }),
    user_rating: finiteNumber(mappedValue(row, mapping, 'user_rating', 'user_rating', 'user rating'), { min: 0, max: 10 }),
    overview: clean(mappedValue(row, mapping, 'overview', 'overview', 'summary', 'description'), 5000) || null,
    runtime: finiteNumber(mappedValue(row, mapping, 'runtime', 'runtime'), { min: 0, max: 100000 }),
    external_url: clean(mappedValue(row, mapping, 'external_url', 'external_url', 'external url', 'tmdb_url', 'tmdb url'), 2000) || null,
    image_url: clean(mappedValue(row, mapping, 'image_url', 'image_url', 'image url', 'poster_path', 'poster path'), 2000) || null,
    edition: clean(mappedValue(row, mapping, 'edition', 'edition'), 255) || null,
    details,
    location: clean(mappedValue(row, mapping, 'location', 'location'), 255) || null,
    signed_by: clean(mappedValue(row, mapping, 'signed_by', 'signed_by', 'signed by'), 500) || null,
    signed_role: clean(mappedValue(row, mapping, 'signed_role', 'signed_role', 'signed role'), 120) || null,
    signed_on: dateOnly(mappedValue(row, mapping, 'signed_on', 'signed_on', 'signed on')),
    signed_at: clean(mappedValue(row, mapping, 'signed_at', 'signed_at', 'signed at'), 500) || null,
    identifiers: {
      isbn: clean(delicious && mappedSourceIs(mapping, 'isbn', 'isbn') ? delicious.isbn : mappedIsbn, 80) || null,
      upc: clean(delicious && mappedSourceIs(mapping, 'upc', 'ean') ? delicious.ean : mappedUpc, 80) || null,
      asin: clean(delicious && mappedSourceIs(mapping, 'asin', 'amazon link') ? delicious.amazonItemId : mappedAsin, 80) || null
    },
    notes: clean(mappedValue(row, mapping, 'notes', 'notes', 'comments'), 2000) || null
  };
  const validated = validateNormalized(normalized);
  if (yearSource && !yearMatch) {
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
  STAGED_IMPORT_FIELDS,
  safeFilename,
  mappingFor,
  normalizeStagedMediaType,
  normalizeRow,
  validateNormalized,
  prepareStaging
};
