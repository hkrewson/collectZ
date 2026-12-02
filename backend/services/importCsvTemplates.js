'use strict';

const TEMPLATE_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: 'mixed',
    label: 'Mixed media',
    filename: 'collectz-mixed-media-template.csv',
    description: 'Movies, TV, books, comics, audio, and games in one file.',
    headers: [
      'title',
      'media_type',
      'year',
      'owned_formats',
      'format',
      'creator',
      'director',
      'cast',
      'genre',
      'user_rating',
      'runtime',
      'upc',
      'isbn',
      'asin',
      'edition',
      'platform',
      'publisher',
      'location',
      'notes'
    ],
    rows: [
      [
        'The Matrix',
        'movie',
        1999,
        'bluray|digital',
        'bluray',
        '',
        'Lana Wachowski, Lilly Wachowski',
        'Keanu Reeves, Laurence Fishburne',
        'Science Fiction',
        4.5,
        136,
        '085391163545',
        '',
        '',
        '25th Anniversary',
        '',
        '',
        'Living Room',
        'Example movie'
      ],
      [
        'Wool',
        'book',
        2012,
        'paperback|digital',
        'paperback',
        'Hugh Howey',
        '',
        '',
        'Science Fiction',
        4.5,
        '',
        '',
        '9781476735402',
        '',
        'First edition',
        '',
        'Simon & Schuster',
        'Office',
        'Example book'
      ]
    ]
  }),
  Object.freeze({
    id: 'movies-tv',
    label: 'Movies and TV',
    filename: 'collectz-movies-tv-template.csv',
    description: 'Movies, TV series, and individual TV episodes.',
    headers: [
      'title',
      'media_type',
      'year',
      'release_date',
      'owned_formats',
      'format',
      'director',
      'cast',
      'genre',
      'rating',
      'user_rating',
      'runtime',
      'upc',
      'asin',
      'edition',
      'region',
      'location',
      'notes'
    ],
    rows: [
      [
        'The Matrix',
        'movie',
        1999,
        '1999-03-31',
        'bluray|digital',
        'bluray',
        'Lana Wachowski, Lilly Wachowski',
        'Keanu Reeves, Laurence Fishburne',
        'Science Fiction',
        8.7,
        4.5,
        136,
        '085391163545',
        '',
        '25th Anniversary',
        'A',
        'Living Room',
        'Example movie'
      ],
      [
        'Twin Peaks',
        'tv_series',
        1990,
        '1990-04-08',
        'bluray',
        'bluray',
        'David Lynch',
        'Kyle MacLachlan, Sheryl Lee',
        'Drama',
        8.8,
        5,
        47,
        '',
        '',
        'The Entire Mystery',
        'A',
        'Living Room',
        'Example series'
      ]
    ]
  }),
  Object.freeze({
    id: 'books-comics',
    label: 'Books and comics',
    filename: 'collectz-books-comics-template.csv',
    description: 'Books, graphic novels, and comic issues.',
    headers: [
      'title',
      'media_type',
      'year',
      'owned_formats',
      'format',
      'creator',
      'isbn',
      'asin',
      'edition',
      'publisher',
      'series',
      'series_index',
      'issue_number',
      'volume',
      'writer',
      'artist',
      'location',
      'notes'
    ],
    rows: [
      [
        'Wool',
        'book',
        2012,
        'paperback|digital',
        'paperback',
        'Hugh Howey',
        '9781476735402',
        '',
        'First edition',
        'Simon & Schuster',
        'Silo',
        1,
        '',
        '',
        '',
        '',
        'Office',
        'Example book'
      ],
      [
        'Groo: Death and Taxes 03',
        'comic_book',
        2001,
        'paper',
        'paper',
        'Sergio Aragonés',
        '',
        '',
        'Direct edition',
        'Dark Horse Comics',
        'Groo: Death and Taxes',
        3,
        3,
        1,
        'Mark Evanier',
        'Sergio Aragonés',
        'Comic box 1',
        'Example comic'
      ]
    ]
  }),
  Object.freeze({
    id: 'audio',
    label: 'Audio',
    filename: 'collectz-audio-template.csv',
    description: 'Albums and other owned audio releases.',
    headers: [
      'title',
      'media_type',
      'year',
      'release_date',
      'owned_formats',
      'format',
      'creator',
      'genre',
      'rating',
      'user_rating',
      'upc',
      'asin',
      'edition',
      'publisher',
      'location',
      'notes'
    ],
    rows: [
      [
        'Kind of Blue',
        'audio',
        1959,
        '1959-08-17',
        'vinyl|cd',
        'vinyl',
        'Miles Davis',
        'Jazz',
        9.4,
        5,
        '886976805719',
        '',
        'Legacy edition',
        'Columbia',
        'Record shelf',
        'Example album'
      ]
    ]
  }),
  Object.freeze({
    id: 'games',
    label: 'Games',
    filename: 'collectz-games-template.csv',
    description: 'Physical and digital video game editions.',
    headers: [
      'title',
      'media_type',
      'year',
      'release_date',
      'owned_formats',
      'format',
      'creator',
      'genre',
      'user_rating',
      'upc',
      'asin',
      'edition',
      'platform',
      'developer',
      'region',
      'location',
      'notes'
    ],
    rows: [
      [
        'The Legend of Zelda: A Link to the Past',
        'game',
        1992,
        '1992-04-13',
        'cartridge',
        'cartridge',
        'Nintendo',
        'Action adventure',
        5,
        '045496830021',
        '',
        'Player’s Choice',
        'Super Nintendo',
        'Nintendo EAD',
        'North America',
        'Game shelf',
        'Example game'
      ]
    ]
  })
]);

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function listImportCsvTemplates() {
  return TEMPLATE_DEFINITIONS.map(({ id, label, filename, description }) => ({ id, label, filename, description }));
}

function resolveImportCsvTemplate(id = 'mixed') {
  const normalized = String(id || 'mixed')
    .trim()
    .toLowerCase();
  return TEMPLATE_DEFINITIONS.find((template) => template.id === normalized) || null;
}

function buildImportCsvTemplate(id = 'mixed') {
  const template = resolveImportCsvTemplate(id);
  if (!template) return null;
  return {
    ...template,
    csv: [template.headers, ...template.rows].map((row) => row.map(csvCell).join(',')).join('\n')
  };
}

module.exports = {
  buildImportCsvTemplate,
  listImportCsvTemplates,
  resolveImportCsvTemplate
};
