import { describe, expect, it } from 'vitest';
import { browserCompanionState, compareVersionStrings } from './browserCompanionLifecycle';

describe('browser companion lifecycle', () => {
  it('compares dotted extension versions numerically', () => {
    expect(compareVersionStrings('0.3.10', '0.3.4')).toBe(1);
    expect(compareVersionStrings('0.3.4', '0.3.4')).toBe(0);
    expect(compareVersionStrings('0.3.3', '0.3.4')).toBe(-1);
  });

  it('derives user-facing lifecycle state without treating silence as connected', () => {
    expect(browserCompanionState(null, '0.3.4')).toBe('not_detected');
    expect(browserCompanionState({ installed: true, connected: true, version: '0.3.3' }, '0.3.4')).toBe('update_available');
    expect(browserCompanionState({ installed: true, connected: true, version: '0.3.4' }, '0.3.4')).toBe('current');
  });
});
