export function compareVersionStrings(left, right) {
  const normalize = (value) =>
    String(value || '')
      .replace(/^v/i, '')
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);
  const a = normalize(left);
  const b = normalize(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

export function browserCompanionState(installed, latestVersion) {
  if (!installed?.installed) return 'not_detected';
  if (!installed.connected) return 'needs_connection';
  if (compareVersionStrings(installed.version, latestVersion) < 0) return 'update_available';
  return 'current';
}
