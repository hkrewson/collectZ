import { describe, expect, it } from 'vitest';
import { FILE_IMPORT_PRESETS, fileImportPresetById } from './fileImportPresets';

describe('file import presets', () => {
  it('preserves each existing endpoint and durable job provider', () => {
    expect(FILE_IMPORT_PRESETS.map(({ id, endpoint, provider }) => ({ id, endpoint, provider }))).toEqual([
      { id: 'collectz', endpoint: '/media/import-csv', provider: 'csv_generic' },
      { id: 'calibre', endpoint: '/media/import-csv/calibre', provider: 'csv_calibre' },
      { id: 'delicious', endpoint: '/media/import-csv/delicious', provider: 'csv_delicious' }
    ]);
  });

  it('keeps the CollectZ template scoped to the CollectZ preset', () => {
    expect(fileImportPresetById('collectz').templatePath).toBe('/media/import/template-csv');
    expect(fileImportPresetById('calibre').templatePath).toBeNull();
    expect(fileImportPresetById('delicious').templatePath).toBeNull();
    expect(fileImportPresetById('unknown').id).toBe('collectz');
  });
});
