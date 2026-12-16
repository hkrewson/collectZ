const IMPORT_PROVIDERS = new Set([
  'bookorbit',
  'plex',
  'kavita',
  'cwa',
  'cwa_opds',
  'metron',
  'csv_generic',
  'csv_calibre',
  'csv_delicious'
]);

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

export function buildImportSourceHealth({ id, label, configured, jobs = [], providerIds = [id] } = {}) {
  const acceptedProviders = new Set(providerIds.map((providerId) => String(providerId || '').toLowerCase()));
  const providerJobs = jobs.filter((job) => acceptedProviders.has(String(job?.provider || '').toLowerCase()));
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

export function buildConfiguredServiceState({ id, label, configured, description, capability } = {}) {
  return {
    id,
    label,
    configured: Boolean(configured),
    description,
    capability,
    state: configured ? 'configured' : 'not_configured',
    stateLabel: configured ? 'Configured' : 'Not configured',
    tone: configured ? 'text-ok border-ok/40 bg-ok/10' : 'text-ghost border-edge bg-raised/30',
    reason: configured ? `${label} is available to its supported enrichment workflows.` : `${label} is not configured for this workspace.`
  };
}

function configuredDashboardProvider(providers, id) {
  return Boolean(providers.find((provider) => String(provider?.id || '').toLowerCase() === id)?.configured);
}

function latestDashboardProvider(providers, id) {
  return providers.find((provider) => String(provider?.id || '').toLowerCase() === id) || null;
}

function formatCadenceInterval(value) {
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0) return 'the configured interval';
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} day${days === 1 ? '' : 's'}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `${minutes} minutes`;
}

export function buildConnectedSourcesCatalog({
  dashboardProviders = [],
  bookOrbitConnectionCount = 0,
  workspaceIntegrations = null,
  jobs = []
} = {}) {
  const plexProvider = latestDashboardProvider(dashboardProviders, 'plex');
  const collectionSources = [
    {
      ...buildImportSourceHealth({
        id: 'bookorbit',
        label: 'BookOrbit',
        configured: bookOrbitConnectionCount > 0,
        jobs
      }),
      description: 'Authoritative book and comic collection intake with stable provider identities.',
      capability: 'Manual sync and durable job history',
      updateCadence: 'Manual sync; optional schedule per connection'
    },
    {
      ...buildImportSourceHealth({
        id: 'plex',
        label: 'Plex',
        configured: Boolean(plexProvider?.configured),
        jobs
      }),
      description: 'Movie, television, and audio collection intake with reconciliation support.',
      capability: plexProvider?.last_received_at ? 'Webhook activity and reconciliation' : 'Reconciliation and optional webhooks',
      updateCadence: workspaceIntegrations?.plexReconciliationSyncSettings?.enabled
        ? `Automatic every ${formatCadenceInterval(workspaceIntegrations.plexReconciliationSyncSettings.intervalMinutes)}`
        : 'Manual reconciliation; webhooks can process events',
      lastEventAt: plexProvider?.last_received_at || null
    },
    {
      ...buildImportSourceHealth({
        id: 'kavita',
        label: 'Kavita',
        configured: configuredDashboardProvider(dashboardProviders, 'kavita'),
        jobs
      }),
      description: 'Native book and comic collection intake from a workspace-owned Kavita server.',
      capability: 'Provider-owned import workflow',
      updateCadence: 'Manual sync only'
    }
  ];

  const metronConfigured = Boolean(
    String(workspaceIntegrations?.comicsProvider || '').toLowerCase() === 'metron' && workspaceIntegrations?.comicsApiKeySet
  );
  const hasMetronJob = jobs.some((job) => String(job?.provider || '').toLowerCase() === 'metron');
  if (metronConfigured || hasMetronJob) {
    collectionSources.push({
      ...buildImportSourceHealth({
        id: 'metron',
        label: 'Metron',
        configured: metronConfigured,
        jobs
      }),
      description: 'Comic collection intake and issue metadata from the configured Metron account.',
      capability: 'Collection import and metadata enrichment',
      updateCadence: 'Manual collection sync; metadata lookup on demand'
    });
  }

  const hasCwaJob = jobs.some((job) => ['cwa', 'cwa_opds'].includes(String(job?.provider || '').toLowerCase()));
  if (workspaceIntegrations || hasCwaJob) {
    collectionSources.push({
      ...buildImportSourceHealth({
        id: 'cwa',
        label: 'CWA OPDS',
        configured: Boolean(workspaceIntegrations?.cwaOpdsUrl),
        jobs,
        providerIds: ['cwa', 'cwa_opds']
      }),
      description: 'Inbound OPDS collection intake kept separate from outbound catalog distribution.',
      capability: 'Provider-owned OPDS import workflow',
      updateCadence: 'Manual sync only'
    });
  }

  const enrichmentServices = [
    buildConfiguredServiceState({
      id: 'books',
      label: 'Google Books',
      configured: configuredDashboardProvider(dashboardProviders, 'books'),
      description: 'Book metadata and cover enrichment.',
      capability: 'Metadata enrichment'
    }),
    buildConfiguredServiceState({
      id: 'comics',
      label: 'Comics metadata',
      configured: configuredDashboardProvider(dashboardProviders, 'comics'),
      description: 'Issue and series metadata from the selected comics provider.',
      capability: 'Metadata enrichment'
    }),
    buildConfiguredServiceState({
      id: 'barcode',
      label: 'Barcode lookup',
      configured: configuredDashboardProvider(dashboardProviders, 'barcode'),
      description: 'UPC and retail-identifier lookup for captured or entered items.',
      capability: 'Identifier lookup'
    })
  ];

  if (workspaceIntegrations) {
    enrichmentServices.push(
      buildConfiguredServiceState({
        id: 'tmdb',
        label: 'TMDB',
        configured: Boolean(workspaceIntegrations.tmdbApiKeySet),
        description: 'Movie and television metadata, artwork, and title matching.',
        capability: 'Metadata enrichment'
      }),
      buildConfiguredServiceState({
        id: 'audio',
        label: 'Audio metadata',
        configured: Boolean(workspaceIntegrations.audioApiKeySet),
        description: 'Album and release metadata from the selected audio provider.',
        capability: 'Metadata enrichment'
      }),
      buildConfiguredServiceState({
        id: 'games',
        label: 'Games metadata',
        configured: Boolean(
          workspaceIntegrations.gamesApiKeySet ||
          ((workspaceIntegrations.gamesClientIdSet ?? workspaceIntegrations.gamesClientId) && workspaceIntegrations.gamesClientSecretSet)
        ),
        description: 'Game title, platform, release, and artwork enrichment.',
        capability: 'Metadata enrichment'
      }),
      buildConfiguredServiceState({
        id: 'vision',
        label: 'Image OCR',
        configured: Boolean(workspaceIntegrations.visionEnabled && workspaceIntegrations.visionApiKeySet),
        description: 'Text and identifier extraction from capture images.',
        capability: 'Capture enrichment'
      }),
      buildConfiguredServiceState({
        id: 'pricecharting',
        label: 'PriceCharting',
        configured: Boolean(
          workspaceIntegrations.valuationProviders?.pricecharting?.enabled &&
          workspaceIntegrations.valuationProviders?.pricecharting?.apiKeySet
        ),
        description: 'Identifier-first market valuation enrichment.',
        capability: 'Valuation enrichment'
      }),
      buildConfiguredServiceState({
        id: 'ebay',
        label: 'eBay Browse',
        configured: Boolean(
          workspaceIntegrations.valuationProviders?.ebayBrowse?.enabled &&
          (workspaceIntegrations.valuationProviders?.ebayBrowse?.clientIdSet ??
            workspaceIntegrations.valuationProviders?.ebayBrowse?.clientId) &&
          workspaceIntegrations.valuationProviders?.ebayBrowse?.clientSecretSet
        ),
        description: 'Live listing samples used by the valuation fallback path.',
        capability: 'Valuation enrichment'
      })
    );
  }

  return { collectionSources, enrichmentServices };
}
