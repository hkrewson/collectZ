import { describe, expect, it } from 'vitest';

import { canManageWorkspaceContent } from './productEdition';

describe('canManageWorkspaceContent', () => {
  it('preserves local-runtime content management when workspace details are intentionally hidden', () => {
    expect(canManageWorkspaceContent({ productEdition: 'local', userRole: 'user', membershipRole: null })).toBe(true);
    expect(canManageWorkspaceContent({ productEdition: 'local', userRole: 'admin', membershipRole: null })).toBe(true);
  });

  it('keeps viewer and support accounts read-only in the local runtime', () => {
    expect(canManageWorkspaceContent({ productEdition: 'local', userRole: 'viewer', membershipRole: null })).toBe(false);
    expect(canManageWorkspaceContent({ productEdition: 'local', userRole: 'support_admin', membershipRole: null })).toBe(false);
  });

  it('uses the explicit membership role when the platform exposes workspace context', () => {
    expect(canManageWorkspaceContent({ productEdition: 'platform', userRole: 'user', membershipRole: 'member' })).toBe(true);
    expect(canManageWorkspaceContent({ productEdition: 'platform', userRole: 'admin', membershipRole: 'viewer' })).toBe(false);
    expect(canManageWorkspaceContent({ productEdition: 'platform', userRole: 'user', membershipRole: null })).toBe(false);
  });
});
