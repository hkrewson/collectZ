import { describe, expect, it } from 'vitest';
import {
  buildConnectedSourcesCatalog,
  buildImportSourceHealth,
  importJobOutcomes,
  mergeImportJobs,
  summarizeImportJobs
} from './importHealth';

describe('import health readback', () => {
  it('merges durable job evidence over browser cache without duplicating jobs', () => {
    const jobs = mergeImportJobs(
      [{ id: 4, provider: 'bookorbit', status: 'running', progress: { processed: 2 } }],
      [
        {
          id: 4,
          provider: 'bookorbit',
          status: 'succeeded',
          updated_at: '2026-11-29T20:00:00.000Z',
          progress: { created: 3 }
        },
        { id: 5, provider: 'valuation', status: 'succeeded' }
      ]
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: 4, status: 'succeeded', progress: { processed: 2, created: 3 } });
  });

  it('normalizes recent outcomes from progress and summary evidence', () => {
    const jobs = [
      {
        id: 1,
        provider: 'plex',
        status: 'succeeded',
        progress: { created: 2, updated: 1, skipped: 3, errorCount: 0 }
      },
      {
        id: 2,
        provider: 'bookorbit',
        status: 'failed',
        summary: { created: 1, skipped_invalid: 2, skipped_collection: 1, errorCount: 1 }
      }
    ];

    expect(importJobOutcomes(jobs[1])).toEqual({ created: 1, updated: 0, skipped: 3, errors: 1 });
    expect(summarizeImportJobs(jobs)).toEqual({
      running: 0,
      completed: 1,
      failed: 1,
      created: 3,
      updated: 1,
      skipped: 6,
      errors: 1
    });
  });

  it('explains configured, failed, running, and missing source evidence', () => {
    expect(buildImportSourceHealth({ id: 'plex', label: 'Plex', configured: false }).stateLabel).toBe('Not configured');
    expect(buildImportSourceHealth({ id: 'plex', label: 'Plex', configured: true }).stateLabel).toBe('Never run');
    expect(
      buildImportSourceHealth({
        id: 'plex',
        label: 'Plex',
        configured: true,
        jobs: [{ id: 9, provider: 'plex', status: 'running' }]
      }).stateLabel
    ).toBe('Running');
    expect(
      buildImportSourceHealth({
        id: 'plex',
        label: 'Plex',
        configured: true,
        jobs: [{ id: 10, provider: 'plex', status: 'failed' }]
      }).stateLabel
    ).toBe('Attention needed');
  });

  it('groups collection sources and enrichment services without projecting private configuration details', () => {
    const catalog = buildConnectedSourcesCatalog({
      dashboardProviders: [
        { id: 'plex', configured: true, detail: 'http://private-plex.local', last_received_at: '2026-11-29T18:00:00.000Z' },
        { id: 'kavita', configured: true, detail: 'http://private-kavita.local' },
        { id: 'books', configured: true },
        { id: 'barcode', configured: false },
        { id: 'comics', configured: true }
      ],
      bookOrbitConnectionCount: 1,
      workspaceIntegrations: {
        cwaOpdsUrl: 'http://private-cwa.local/opds',
        comicsProvider: 'metron',
        comicsApiKeySet: true,
        plexReconciliationSyncSettings: { enabled: true, intervalMinutes: 180 },
        tmdbApiKeySet: true,
        audioApiKeySet: false,
        gamesClientId: 'configured-client',
        gamesClientSecretSet: true,
        visionEnabled: true,
        visionApiKeySet: true,
        valuationProviders: {
          pricecharting: { enabled: true, apiKeySet: true },
          ebayBrowse: { enabled: false, clientId: '', clientSecretSet: false }
        }
      },
      jobs: [
        { id: 40, provider: 'cwa_opds', status: 'succeeded', updated_at: '2026-11-29T19:00:00.000Z' },
        { id: 41, provider: 'metron', status: 'succeeded', updated_at: '2026-11-29T20:00:00.000Z' }
      ]
    });

    expect(catalog.collectionSources.map((source) => source.label)).toEqual(['BookOrbit', 'Plex', 'Kavita', 'Metron', 'CWA OPDS']);
    expect(catalog.enrichmentServices.find((source) => source.id === 'tmdb')?.stateLabel).toBe('Configured');
    expect(catalog.enrichmentServices.find((source) => source.id === 'audio')?.stateLabel).toBe('Not configured');
    expect(catalog.collectionSources.find((source) => source.id === 'cwa')?.stateLabel).toBe('Healthy');
    expect(catalog.collectionSources.find((source) => source.id === 'metron')).toMatchObject({
      stateLabel: 'Healthy',
      updateCadence: 'Manual collection sync; metadata lookup on demand'
    });
    expect(catalog.collectionSources.find((source) => source.id === 'plex')?.updateCadence).toBe('Automatic every 3 hours');
    expect(JSON.stringify(catalog)).not.toContain('private-plex.local');
    expect(JSON.stringify(catalog)).not.toContain('private-kavita.local');
    expect(JSON.stringify(catalog)).not.toContain('private-cwa.local');
    expect(JSON.stringify(catalog)).not.toContain('configured-client');
  });
});
