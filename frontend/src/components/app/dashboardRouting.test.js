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
