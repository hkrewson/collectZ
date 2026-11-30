const IMPORT_PROVIDERS = new Set(['bookorbit', 'plex', 'csv_generic', 'csv_calibre', 'csv_delicious']);

function finiteCount(...values) {
  for (const value of values) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed));
  }
  return 0;
}

function jobTimestamp(job) {
  const value = job?.updated_at || job?.created_at || job?.finished_at || job?.started_at;
  const parsed = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function mergeJob(current = {}, incoming = {}) {
  return {
    ...current,
    ...incoming,
    progress: { ...(current.progress || {}), ...(incoming.progress || {}) },
    summary: { ...(current.summary || {}), ...(incoming.summary || {}) }
  };
}

export function mergeImportJobs(browserJobs = [], durableJobs = [], limit = 20) {
  const byId = new Map();
  for (const job of [...browserJobs, ...durableJobs]) {
    if (!job?.id || !IMPORT_PROVIDERS.has(String(job.provider || '').toLowerCase())) continue;
    const key = Number(job.id);
    byId.set(key, mergeJob(byId.get(key), job));
  }
  return [...byId.values()]
    .sort((left, right) => jobTimestamp(right) - jobTimestamp(left) || Number(right.id || 0) - Number(left.id || 0))
    .slice(0, Math.max(1, limit));
}

export function importJobOutcomes(job = {}) {
  const progress = job.progress || {};
  const summary = job.summary || {};
  return {
    created: finiteCount(progress.created, summary.created, summary.createdCount),
    updated: finiteCount(progress.updated, summary.updated, summary.updatedCount),
    skipped: finiteCount(
      progress.skipped,
      summary.skipped,
      summary.skippedCount,
      finiteCount(summary.skipped_invalid) + finiteCount(summary.skipped_collection)
    ),
    errors: finiteCount(progress.errorCount, summary.errorCount, Array.isArray(summary.errors) ? summary.errors.length : undefined)
  };
}

export function summarizeImportJobs(jobs = []) {
  return jobs.reduce(
    (totals, job) => {
      const status = String(job?.status || '').toLowerCase();
      if (status === 'queued' || status === 'running') totals.running += 1;
      if (status === 'succeeded') totals.completed += 1;
      if (status === 'failed') totals.failed += 1;
      const outcomes = importJobOutcomes(job);
      totals.created += outcomes.created;
      totals.updated += outcomes.updated;
      totals.skipped += outcomes.skipped;
      totals.errors += outcomes.errors;
      return totals;
    },
    { running: 0, completed: 0, failed: 0, created: 0, updated: 0, skipped: 0, errors: 0 }
  );
}

export function buildImportSourceHealth({ id, label, configured, jobs = [] } = {}) {
  const providerJobs = jobs.filter((job) => String(job?.provider || '').toLowerCase() === id);
  const latest = providerJobs[0] || null;
  const evidenceAt = latest?.updated_at || latest?.created_at || null;

  if (!configured) {
    return {
      id,
      label,
      state: 'not_configured',
      stateLabel: 'Not configured',
      tone: 'text-ghost border-edge bg-raised/30',
      reason: `${label} is not configured for this workspace.`,
      evidenceAt: null,
      latestJob: latest
    };
  }

  if (latest && ['queued', 'running'].includes(String(latest.status || '').toLowerCase())) {
    return {
      id,
      label,
      state: 'running',
      stateLabel: 'Running',
      tone: 'text-warn border-warn/40 bg-warn/10',
      reason: `Job #${latest.id} is ${String(latest.status).toLowerCase()}.`,
      evidenceAt,
      latestJob: latest
    };
  }

  if (latest && String(latest.status || '').toLowerCase() === 'failed') {
    return {
      id,
      label,
      state: 'attention',
      stateLabel: 'Attention needed',
      tone: 'text-err border-err/40 bg-err/10',
      reason: `The latest ${label} job failed. Open Connected Sources to inspect or retry it.`,
      evidenceAt,
      latestJob: latest
    };
  }

  if (latest && String(latest.status || '').toLowerCase() === 'succeeded') {
    const outcomes = importJobOutcomes(latest);
    const hasReportedErrors = outcomes.errors > 0 || latest?.summary?.completedWithErrors;
    return {
      id,
      label,
      state: hasReportedErrors ? 'attention' : 'healthy',
      stateLabel: hasReportedErrors ? 'Attention needed' : 'Healthy',
      tone: hasReportedErrors ? 'text-warn border-warn/40 bg-warn/10' : 'text-ok border-ok/40 bg-ok/10',
      reason: hasReportedErrors
        ? `The latest ${label} job completed with ${outcomes.errors || 'reported'} error${outcomes.errors === 1 ? '' : 's'}.`
        : `The latest ${label} job completed successfully.`,
      evidenceAt,
      latestJob: latest
    };
  }

  return {
    id,
    label,
    state: 'never_run',
    stateLabel: 'Never run',
    tone: 'text-dim border-edge bg-raised/30',
    reason: `${label} is configured, but no import job is available in this scoped history.`,
    evidenceAt: null,
    latestJob: latest
  };
}
