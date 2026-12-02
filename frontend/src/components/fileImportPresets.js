export const COLLECTZ_CSV_TEMPLATES = Object.freeze([
  Object.freeze({ id: 'mixed', label: 'Mixed media', description: 'Movies, TV, books, comics, audio, and games.' }),
  Object.freeze({ id: 'movies-tv', label: 'Movies and TV', description: 'Movies, TV series, and individual episodes.' }),
  Object.freeze({ id: 'books-comics', label: 'Books and comics', description: 'Books, graphic novels, and comic issues.' }),
  Object.freeze({ id: 'audio', label: 'Audio', description: 'Albums and other owned audio releases.' }),
  Object.freeze({ id: 'games', label: 'Games', description: 'Physical and digital video game editions.' })
]);

export function collectzCsvTemplateById(id) {
  return COLLECTZ_CSV_TEMPLATES.find((template) => template.id === id) || COLLECTZ_CSV_TEMPLATES[0];
}

export const FILE_IMPORT_PRESETS = Object.freeze([
  Object.freeze({
    id: 'collectz',
    label: 'CollectZ CSV',
    sourceLabel: 'CollectZ template or compatible CSV',
    description: 'Import mixed library records using CollectZ field names. Use | to separate multiple owned formats.',
    destination: 'The active library; each row supplies its media type.',
    matching: 'Identifiers first, then provider identity, then title and year fallback.',
    endpoint: '/media/import-csv',
    provider: 'csv_generic',
    jobLabel: 'CSV',
    chooseLabel: 'Choose CollectZ CSV file',
    templatePath: '/media/import/template-csv'
  }),
  Object.freeze({
    id: 'calibre',
    label: 'Calibre',
    sourceLabel: 'Calibre CSV export',
    description: 'Import book and comic records from a Calibre catalog export.',
    destination: 'The active library; supported rows become books or comics.',
    matching: 'ISBN and provider identity before normalized title metadata.',
    endpoint: '/media/import-csv/calibre',
    provider: 'csv_calibre',
    jobLabel: 'Calibre',
    chooseLabel: 'Choose Calibre CSV file',
    templatePath: null
  }),
  Object.freeze({
    id: 'delicious',
    label: 'Delicious Library',
    sourceLabel: 'Delicious Library CSV export',
    description: 'Import a mixed-media Delicious Library export with source-aware normalization.',
    destination: 'The active library; supported rows retain their detected media type.',
    matching: 'UPC, ISBN, ASIN, and provider identity before title fallback.',
    endpoint: '/media/import-csv/delicious',
    provider: 'csv_delicious',
    jobLabel: 'Delicious',
    chooseLabel: 'Choose Delicious Library CSV file',
    templatePath: null
  })
]);

export function fileImportPresetById(id) {
  return FILE_IMPORT_PRESETS.find((preset) => preset.id === id) || FILE_IMPORT_PRESETS[0];
}
