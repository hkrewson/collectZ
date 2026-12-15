import { describe, expect, it } from 'vitest';
import { readDashboardStateFromLocation } from './dashboardRouting';

describe('dashboard integration routing', () => {
  it('preserves the browser companion section from a legacy dashboard URL', () => {
    expect(readDashboardStateFromLocation('/dashboard', '?tab=admin-integrations&integration=companion')).toEqual({
      tab: 'admin-integrations',
      integrationSection: 'companion'
    });
  });

  it('preserves the browser companion section from a canonical integration URL', () => {
    expect(readDashboardStateFromLocation('/integrations/companion')).toEqual({
      tab: 'admin-integrations',
      integrationSection: 'companion'
    });
  });
});

describe('import workspace routing', () => {
  it.each([
    ['/library/import', 'library-import'],
    ['/library/import/review', 'library-import-review'],
    ['/library/import/sources', 'library-import-activity'],
    ['/library/import/activity', 'library-import-activity'],
    ['/library/import/files', 'library-import']
  ])('maps %s to %s', (path, tab) => {
    expect(readDashboardStateFromLocation(path)).toEqual({
      tab,
      integrationSection: 'audio'
    });
  });

  it.each(['/library/capture', '/library/import-review'])('routes legacy review entry %s into Review Queue', (path) => {
    expect(readDashboardStateFromLocation(path)).toEqual({
      tab: 'library-import-review',
      integrationSection: 'audio'
    });
  });

  it('routes the legacy capture query into Review Queue', () => {
    expect(readDashboardStateFromLocation('/dashboard', '?tab=library-capture')).toEqual({
      tab: 'library-import-review',
      integrationSection: 'audio'
    });
  });
});
