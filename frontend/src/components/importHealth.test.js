import { describe, expect, it } from 'vitest';
import { buildImportSourceHealth, importJobOutcomes, mergeImportJobs, summarizeImportJobs } from './importHealth';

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
});
