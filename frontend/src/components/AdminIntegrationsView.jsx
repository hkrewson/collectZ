import StoredCredentialInput from './app/StoredCredentialInput';
import { cloneElement, isValidElement, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { CheckboxControl, FixedPageShell, SectionTabPanel, SectionTabs, UtilityPageHeader } from './app/AppPrimitives';
import BookOrbitConnectionsPanel from './BookOrbitConnectionsPanel';
import DurableJobStatusPanel from './DurableJobStatusPanel';
import BrowserCompanionPanel from './BrowserCompanionPanel';
import McpIntegrationPanel from './McpIntegrationPanel';

const BARCODE_PRESETS = {
  upcitemdb: { barcodePreset: 'upcitemdb', barcodeProvider: 'upcitemdb', barcodeApiUrl: 'https://api.upcitemdb.com/prod/trial/lookup' },
  barcodelookup: {
    barcodePreset: 'barcodelookup',
    barcodeProvider: 'barcodelookup',
    barcodeApiUrl: 'https://api.barcodelookup.com/v3/products'
  }
};
const COMICS_PRESETS = {
  metron: { comicsPreset: 'metron', comicsProvider: 'metron', comicsApiUrl: 'https://metron.cloud/api/issue/', comicsUsername: '' },
  gcd: { comicsPreset: 'gcd', comicsProvider: 'gcd', comicsApiUrl: 'https://www.comics.org/api/series/name/', comicsUsername: '' },
  comicvine: {
    comicsPreset: 'comicvine',
    comicsProvider: 'comicvine',
    comicsApiUrl: 'https://comicvine.gamespot.com/api/search/',
    comicsUsername: ''
  }
};
const INTEGRATION_FEATURE_LABELS = {
  metrics_enabled: 'Metrics Export',
  external_log_export_enabled: 'External Log Export'
};
const LOG_EXPORT_BACKEND_OPTIONS = [
  { value: '', label: 'Use runtime env defaults' },
  { value: 'off', label: 'Off' },
  { value: 'gelf_udp', label: 'GELF UDP' },
  { value: 'gelf_tcp', label: 'GELF TCP' },
  { value: 'stdout_json', label: 'stdout JSON' },
  { value: 'syslog_udp', label: 'Syslog UDP' },
  { value: 'syslog_tcp', label: 'Syslog TCP' }
];
const DEFAULT_PLEX_DISPLAY_PREFERENCES = {
  layoutMode: 'standard',
  showPoster: true,
  showBackdrop: true,
  showContext: true,
  showPlayer: true,
  showProgress: true,
  showUpdatedAt: true,
  showPausedSessions: true,
  showSessionList: true,
  textScale: 'standard'
};
const PLEX_PANELS = [
  { id: 'setup', label: 'Setup' },
  { id: 'sync', label: 'Sync' },
  { id: 'webhook', label: 'Webhook' },
  { id: 'advanced', label: 'Advanced' }
];
const PLEX_SECTION_TYPE_MEDIA = {
  movie: 'Movie',
  show: 'TV',
  artist: 'Audio',
  album: 'Audio',
  music: 'Audio'
};
const PLEX_CONFLICT_STATUS_FILTERS = [
  { id: 'open', label: 'Open' },
  { id: 'resolved', label: 'Resolved' }
];
const INTEGRATION_VISIBLE_FLAGS = new Set(Object.keys(INTEGRATION_FEATURE_LABELS));
const SETTINGS_SECTION_FEATURES = {
  metrics: 'metrics_enabled',
  logs: 'external_log_export_enabled'
};
const INTEGRATION_GROUPS = [
  { id: 'audio', label: 'Audio', providers: [{ id: 'audio', label: 'Audio' }] },
  {
    id: 'books',
    label: 'Books',
    providers: [
      { id: 'bookorbit', label: 'BookOrbit' },
      { id: 'books', label: 'Google Books' },
      { id: 'cwa', label: 'OPDS' },
      { id: 'kavita', label: 'Kavita' },
      { id: 'comics', label: 'Comics' }
    ]
  },
  { id: 'companion', label: 'Browser Companion', providers: [{ id: 'companion', label: 'Browser Companion' }] },
  { id: 'mcp', label: 'MCP', providers: [{ id: 'mcp', label: 'MCP' }] },
  { id: 'games', label: 'Games', providers: [{ id: 'games', label: 'Games' }] },
  {
    id: 'movies-tv',
    label: 'Movies & TV',
    providers: [
      { id: 'plex', label: 'Plex' },
      { id: 'tmdb', label: 'TMDB' }
    ]
  },
  {
    id: 'estimated-value',
    label: 'Estimated Value',
    requiresValuation: true,
    providers: [
      { id: 'pricecharting', label: 'PriceCharting' },
      { id: 'ebay', label: 'eBay Browse' }
    ]
  },
  {
    id: 'capture',
    label: 'Capture',
    providers: [
      { id: 'barcode', label: 'Barcode' },
      { id: 'vision', label: 'OCR' }
    ]
  },
  { id: 'logs', label: 'External Logs', requiresRuntime: true, providers: [{ id: 'logs', label: 'External Logs' }] },
  { id: 'metrics', label: 'Metrics', requiresRuntime: true, providers: [{ id: 'metrics', label: 'Metrics' }] }
];

function IntegrationSectionPanel({ group, providerId, onProviderChange, children }) {
  if (!group) return null;
  const hasProviderTabs = group.providers.length > 1;
  return (
    <SectionTabPanel activeId={group.id} tabKey={group.id} idBase="integration-sections" className="min-w-0 space-y-4">
      {hasProviderTabs ? (
        <>
          <SectionTabs
            tabs={group.providers}
            activeId={providerId}
            onChange={onProviderChange}
            ariaLabel={`${group.label} providers`}
            idBase="integration-providers"
            listClassName="flex-wrap"
          />
          <SectionTabPanel activeId={providerId} tabKey={providerId} idBase="integration-providers">
            {children}
          </SectionTabPanel>
        </>
      ) : (
        children
      )}
    </SectionTabPanel>
  );
}

function LabeledField({ label, className = '', children, cx }) {
  const generatedId = useId();
  const controlId = isValidElement(children) ? children.props.id || generatedId : generatedId;
  return (
    <div className={cx('field', className)}>
      <label className="label" htmlFor={controlId}>
        {label}
      </label>
      {isValidElement(children) ? cloneElement(children, { id: controlId }) : children}
    </div>
  );
}

function StatusBadge({ status, cx }) {
  const map = {
    ok: 'badge-ok',
    configured: 'badge-ok',
    auth_failed: 'badge-err',
    error: 'badge-err',
    missing: 'badge-warn',
    unknown: 'badge-dim'
  };
  const labels = {
    ok: 'Connected',
    configured: 'Configured',
    auth_failed: 'Auth Failed',
    error: 'Error',
    missing: 'Missing Key',
    unknown: 'Unknown'
  };
  return <span className={cx('badge', map[status] || 'badge-dim')}>{labels[status] || 'Unknown'}</span>;
}

function IntegrationSourceBadge({ source, cx }) {
  if (!source) return null;
  const effectiveSource = source.effective_source || 'default';
  const label = effectiveSource === 'workspace' ? 'Workspace' : effectiveSource === 'default' ? 'Default' : 'Not configured';
  const tone = effectiveSource === 'workspace' ? 'badge-ok' : effectiveSource === 'default' ? 'badge-dim' : 'badge-warn';
  return <span className={cx('badge', tone)}>{label}</span>;
}

function IntegrationFeatureToggle({ feature, disabled, saving, onToggle }) {
  const enabled = Boolean(feature?.enabled);
  return (
    <div className="flex items-start justify-between gap-4 py-4">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink">{INTEGRATION_FEATURE_LABELS[feature.key] || feature.key}</p>
        <p className="mt-1 text-sm text-ghost">{feature.description || 'No description'}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={`${enabled ? 'Disable' : 'Enable'} ${INTEGRATION_FEATURE_LABELS[feature.key] || feature.key}`}
        disabled={disabled || saving}
        onClick={() => onToggle(feature, !enabled)}
        className={[
          'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-all duration-150',
          'focus:outline-none focus:ring-2 focus:ring-gold/30 focus:ring-offset-2 focus:ring-offset-surface',
          enabled ? 'border-gold/30 bg-gold/15' : 'border-edge bg-raised/80',
          disabled || saving ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-muted'
        ].join(' ')}
      >
        <span
          className={[
            'inline-block h-5 w-5 rounded-full transition-transform duration-150 shadow-sm',
            enabled ? 'bg-gold' : 'bg-dim',
            enabled ? 'translate-x-6' : 'translate-x-1'
          ].join(' ')}
        />
      </button>
    </div>
  );
}

function InlineFeatureFlagState({ loading, error, readOnly, feature }) {
  if (loading) {
    return <p className="text-sm text-dim">Loading integration setting…</p>;
  }
  if (error) {
    return <p className="text-sm text-err">{error}</p>;
  }
  if (!feature) {
    return <p className="text-sm text-warn">This integration setting is currently unavailable.</p>;
  }
  if (readOnly) {
    return <p className="text-sm text-warn">This setting is read-only in this environment (`FEATURE_FLAGS_READ_ONLY=true`).</p>;
  }
  return null;
}

function RuntimeCheckRow({ check }) {
  const toneClass = check?.level === 'ok' ? 'text-ok' : check?.level === 'warn' ? 'text-warn' : 'text-dim';

  return (
    <li className="grid gap-1 py-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
      <div>
        <p className={`text-sm font-medium ${toneClass}`}>{check?.title || 'Runtime note'}</p>
      </div>
      <p className="text-sm text-dim">{check?.detail || ''}</p>
    </li>
  );
}

function RuntimeKeyValueList({ rows = [] }) {
  if (!rows.length) return null;
  return (
    <dl className="divide-y divide-edge/60 border-y border-edge/60">
      {rows.map((row) => (
        <div key={row.label} className="grid gap-1 px-4 py-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
          <dt className="text-sm text-ghost">{row.label}</dt>
          <dd className="text-sm text-ink">{row.mono ? <span className="font-mono text-[13px]">{row.value}</span> : row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function DisclosureSection({ title, summary, children, defaultOpen = false }) {
  return (
    <details className="rounded-md border border-edge/60" open={defaultOpen}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 text-sm">
        <span className="font-medium text-ink">{title}</span>
        <span className="min-w-0 text-right text-dim">{summary}</span>
      </summary>
      <div className="border-t border-edge/60 px-4 py-4 space-y-3">{children}</div>
    </details>
  );
}

function PlainSettingsSection({ title, detail, actions, children }) {
  return (
    <section className="border-t border-edge/70 pt-4 space-y-3">
      {title || detail || actions ? (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title ? <p className="text-sm font-medium text-ink">{title}</p> : null}
            {detail ? <p className="mt-1 text-xs text-ghost">{detail}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

const PLEX_RECONCILIATION_BUCKETS = [
  ['alreadyLinked', 'Linked'],
  ['wouldUpdate', 'Updates'],
  ['wouldCreate', 'Creates'],
  ['conflict', 'Conflicts']
];

function normalizePlexReconciliationResult(result = null) {
  if (!result) return null;
  const summary = result.summary || {};
  const buckets = summary.buckets || result.buckets || {};
  return {
    ...result,
    summary,
    buckets: {
      alreadyLinked: Array.isArray(buckets.alreadyLinked) ? buckets.alreadyLinked : [],
      wouldUpdate: Array.isArray(buckets.wouldUpdate) ? buckets.wouldUpdate : [],
      wouldCreate: Array.isArray(buckets.wouldCreate) ? buckets.wouldCreate : [],
      conflict: Array.isArray(buckets.conflict) ? buckets.conflict : []
    }
  };
}

function PlexReconciliationRow({ row, children }) {
  const item = row?.item || {};
  const existing = row?.existing || null;
  const title = item.title || existing?.title || 'Untitled Plex item';
  const itemBits = [
    item.media_type,
    item.year,
    item.tmdb_id ? `TMDB ${item.tmdb_id}` : null,
    item.sectionId ? `Section ${item.sectionId}` : null
  ].filter(Boolean);
  const existingBits = existing
    ? [
        existing.title,
        existing.year,
        existing.import_source ? `Source ${existing.import_source}` : null,
        existing.id ? `collectZ #${existing.id}` : null
      ].filter(Boolean)
    : [];

  return (
    <div className="rounded-md border border-edge/70 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium text-ink">{title}</span>
        {row?.matchedBy && <span className="text-xs text-ghost">{row.matchedBy}</span>}
      </div>
      {itemBits.length > 0 && <p className="mt-1 text-xs text-ghost">{itemBits.join(' · ')}</p>}
      {existingBits.length > 0 && <p className="mt-1 text-xs text-dim">Existing: {existingBits.join(' · ')}</p>}
      {row?.reason && <p className="mt-1 text-xs text-warn">{row.reason}</p>}
      {children}
    </div>
  );
}

function PlexConflictReviewQueue({
  reviews = [],
  totalCount = 0,
  matchFilters = [],
  loading = '',
  statusFilter = 'open',
  matchFilter = 'all',
  onStatusFilterChange,
  onMatchFilterChange,
  onResolve
}) {
  const matchOptions = useMemo(() => {
    const rows = Array.isArray(matchFilters) ? matchFilters : [];
    if (rows.length > 0) {
      return [
        { value: 'all', label: `All reasons${totalCount ? ` (${totalCount})` : ''}` },
        ...rows.map((row) => ({
          value: String(row?.value || 'unknown'),
          label: `${String(row?.value || 'unknown')} (${Number(row?.count || 0)})`
        }))
      ];
    }
    const values = new Set();
    reviews.forEach((review) => values.add(String(review?.matchedBy || 'unknown')));
    return [{ value: 'all', label: 'All reasons' }, ...[...values].sort().map((value) => ({ value, label: value }))];
  }, [matchFilters, reviews, totalCount]);
  const reviewLimit = 25;
  const visibleReviews = reviews.slice(0, reviewLimit);
  const isResolved = statusFilter === 'resolved';
  const visibleCount = Number(totalCount || reviews.length || 0);

  return (
    <div className="rounded-md border border-edge/70">
      <div className="flex items-center justify-between gap-3 border-b border-edge/70 px-3 py-2">
        <div>
          <p className="text-sm font-medium text-ink">Conflict review</p>
          <p className="text-xs text-ghost">Resolve rows that automatic Plex sync could not safely attach.</p>
        </div>
        <span className="text-sm text-dim">
          {reviews.length}
          {visibleCount && reviews.length !== visibleCount ? ` / ${visibleCount}` : ''}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-edge/70 px-3 py-2">
        {PLEX_CONFLICT_STATUS_FILTERS.map((filter) => (
          <button
            key={filter.id}
            type="button"
            className={statusFilter === filter.id ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
            onClick={() => onStatusFilterChange?.(filter.id)}
          >
            {filter.label}
          </button>
        ))}
        <select
          className="input h-9 w-auto min-w-36 text-sm"
          value={matchFilter}
          onChange={(event) => onMatchFilterChange?.(event.target.value)}
          aria-label="Filter Plex conflicts by match reason"
        >
          {matchOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-2 p-3">
        {reviews.length === 0 ? (
          <p className="text-sm text-dim">
            {isResolved ? 'No resolved Plex conflicts match this view.' : 'No open Plex conflicts match this view.'}
          </p>
        ) : (
          visibleReviews.map((review) => (
            <PlexReconciliationRow key={review.id} row={review}>
              {isResolved ? (
                <p className="mt-2 text-xs text-ghost">
                  Resolution: <span className="text-dim">{review.resolution || 'resolved'}</span>
                  {review.resolvedAt ? ` · ${new Date(review.resolvedAt).toLocaleString()}` : ''}
                </p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {review.existingMediaId && (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={
                        loading === `plex-conflict-attach-${review.id}` ||
                        loading === `plex-conflict-create-${review.id}` ||
                        loading === `plex-conflict-dismiss-${review.id}`
                      }
                      onClick={() => onResolve?.(review.id, 'attach_existing', review.existingMediaId)}
                    >
                      Attach to existing
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={
                      loading === `plex-conflict-attach-${review.id}` ||
                      loading === `plex-conflict-create-${review.id}` ||
                      loading === `plex-conflict-dismiss-${review.id}`
                    }
                    onClick={() => onResolve?.(review.id, 'create_separate')}
                  >
                    Create separate title
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={
                      loading === `plex-conflict-attach-${review.id}` ||
                      loading === `plex-conflict-create-${review.id}` ||
                      loading === `plex-conflict-dismiss-${review.id}`
                    }
                    onClick={() => onResolve?.(review.id, 'dismiss')}
                  >
                    Dismiss
                  </button>
                </div>
              )}
            </PlexReconciliationRow>
          ))
        )}
        {reviews.length > reviewLimit && (
          <p className="text-xs text-ghost">
            Showing {reviewLimit} of {reviews.length} rows.
          </p>
        )}
      </div>
    </div>
  );
}

function PlexReconciliationReadback({ result }) {
  const normalized = normalizePlexReconciliationResult(result);
  if (!normalized) return null;
  const summary = normalized.summary || {};
  const autoApplied = summary.autoApplied || {};
  const isSyncResult =
    summary.processingMode === 'full_library_reconciliation_sync' || normalized.processingMode === 'full_library_reconciliation_sync';

  return (
    <div className="space-y-3">
      {isSyncResult && (
        <div className="grid gap-2 sm:grid-cols-3">
          {[
            ['Created', autoApplied.created],
            ['Updated', autoApplied.updated],
            ['Needs review', summary.conflictReviewCount]
          ].map(([label, value]) => (
            <div key={label} className="rounded-md border border-edge/70 px-3 py-2">
              <p className="text-xs text-ghost">{label}</p>
              <p className="mt-1 text-lg font-semibold text-ink">{Number(value || 0)}</p>
            </div>
          ))}
        </div>
      )}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {[
          ['Scanned', summary.scanned],
          ['Linked', summary.alreadyLinked],
          ['Updates', summary.wouldUpdate],
          ['Creates', summary.wouldCreate],
          ['Conflicts', summary.conflict]
        ].map(([label, value]) => (
          <div key={label} className="rounded-md border border-edge/70 px-3 py-2">
            <p className="text-xs text-ghost">{label}</p>
            <p className="mt-1 text-lg font-semibold text-ink">{Number(value || 0)}</p>
          </div>
        ))}
      </div>
      <div className="space-y-2">
        {(isSyncResult ? [['conflictReview', 'Sync issues']] : PLEX_RECONCILIATION_BUCKETS).map(([key, label]) => {
          const rows = key === 'conflictReview' ? summary.conflictReview || [] : normalized.buckets[key] || [];
          return (
            <details
              key={key}
              className="rounded-md border border-edge/70"
              open={(key === 'conflict' || key === 'conflictReview') && rows.length > 0}
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-3 py-2 text-sm">
                <span className="font-medium text-ink">{label}</span>
                <span className="text-dim">{rows.length}</span>
              </summary>
              <div className="space-y-2 border-t border-edge/70 p-3">
                {rows.length === 0 ? (
                  <p className="text-sm text-dim">No rows to show.</p>
                ) : (
                  rows
                    .slice(0, 25)
                    .map((row, index) => (
                      <PlexReconciliationRow key={`${key}-${row?.item?.plex_item_key || row?.existing?.id || index}`} row={row} />
                    ))
                )}
                {rows.length > 25 && <p className="text-xs text-ghost">Showing 25 of {rows.length} rows.</p>}
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}

export default function AdminIntegrationsView({
  apiCall,
  onToast,
  onQueueJob,
  Spinner,
  cx,
  section: externalSection,
  onSectionChange,
  activeLibraryId,
  endpointBase = '/admin/settings/integrations',
  featureFlagsEndpoint = '/admin/feature-flags',
  title = 'Integrations',
  includeRuntimeSections = true,
  includeValuationSections = false,
  allowImports = true,
  visibleSections = null
}) {
  const integrationGroups = useMemo(() => {
    const allowed = Array.isArray(visibleSections) && visibleSections.length ? new Set(visibleSections) : null;
    return INTEGRATION_GROUPS.filter(
      (group) => (!group.requiresRuntime || includeRuntimeSections) && (!group.requiresValuation || includeValuationSections)
    )
      .map((group) => ({ ...group, providers: group.providers.filter((provider) => !allowed || allowed.has(provider.id)) }))
      .filter((group) => group.providers.length);
  }, [includeRuntimeSections, includeValuationSections, visibleSections]);
  const integrationSections = useMemo(() => integrationGroups.flatMap((group) => group.providers), [integrationGroups]);
  const [section, setSection] = useState(externalSection || integrationSections[0]?.id || 'logs');
  const providerLabel = integrationSections.find((provider) => provider.id === section)?.label;
  const [plexPanel, setPlexPanel] = useState('setup');
  const [form, setForm] = useState({
    barcodePreset: 'upcitemdb',
    barcodeProvider: 'upcitemdb',
    barcodeApiUrl: '',
    barcodeApiKey: '',
    clearBarcodeApiKey: false,
    tmdbPreset: 'tmdb',
    tmdbProvider: 'tmdb',
    tmdbApiUrl: 'https://api.themoviedb.org/3/search/movie',
    tmdbApiKey: '',
    clearTmdbApiKey: false,
    plexPreset: 'plex',
    plexProvider: 'plex',
    plexApiUrl: '',
    plexApiKey: '',
    plexLibrarySections: '',
    clearPlexApiKey: false,
    plexReconciliationSyncEnabled: false,
    plexReconciliationSyncIntervalMinutes: '360',
    plexReconciliationSyncLimit: '',
    plexReadbackRefreshEnabled: false,
    plexReadbackRefreshIntervalMinutes: '60',
    plexReadbackRefreshMaxItems: '100',
    plexRatingWritebackEnabled: false,
    plexWatchStateWritebackEnabled: false,
    booksPreset: 'googlebooks',
    booksProvider: 'googlebooks',
    booksApiUrl: 'https://www.googleapis.com/books/v1/volumes',
    booksApiKey: '',
    clearBooksApiKey: false,
    audioPreset: 'discogs',
    audioProvider: 'discogs',
    audioApiUrl: 'https://api.discogs.com/database/search',
    audioApiKey: '',
    clearAudioApiKey: false,
    gamesPreset: 'igdb',
    gamesProvider: 'igdb',
    gamesApiUrl: 'https://api.igdb.com/v4/games',
    gamesApiKey: '',
    gamesClientId: '',
    clearGamesClientId: false,
    gamesClientSecret: '',
    clearGamesApiKey: false,
    clearGamesClientSecret: false,
    comicsPreset: 'metron',
    comicsProvider: 'metron',
    comicsApiUrl: 'https://metron.cloud/api/issue/',
    comicsApiKey: '',
    comicsUsername: '',
    clearComicsUsername: false,
    clearComicsApiKey: false,
    kavitaBaseUrl: '',
    kavitaApiKey: '',
    clearKavitaApiKey: false,
    kavitaTimeoutMs: '20000',
    visionEnabled: false,
    visionPreset: 'ocrspace',
    visionProvider: 'ocrspace',
    visionApiUrl: 'https://api.ocr.space/parse/image',
    visionApiKey: '',
    clearVisionApiKey: false,
    visionApiKeyHeader: 'apikey',
    priceChartingEnabled: false,
    priceChartingApiUrl: 'https://www.pricecharting.com/api',
    priceChartingApiKey: '',
    clearPriceChartingApiKey: false,
    priceChartingRateLimitMs: '1100',
    eBayBrowseEnabled: false,
    eBayBrowseApiUrl: 'https://api.ebay.com/buy/browse/v1/item_summary/search',
    eBayBrowseClientId: '',
    clearEBayBrowseClientId: false,
    eBayBrowseClientSecret: '',
    clearEBayBrowseClientSecret: false,
    eBayBrowseMarketplaceId: 'EBAY_US',
    cwaOpdsUrl: '',
    cwaUsername: '',
    clearCwaUsername: false,
    cwaPassword: '',
    clearCwaPassword: false,
    logExportBackend: '',
    logExportHost: '',
    logExportPort: '',
    logExportHostLabel: '',
    logExportService: '',
    logExportDebug: false
  });
  const [meta, setMeta] = useState({
    barcodeApiKeySet: false,
    tmdbApiKeySet: false,
    plexApiKeySet: false,
    booksApiKeySet: false,
    audioApiKeySet: false,
    gamesApiKeySet: false,
    gamesClientSecretSet: false,
    comicsApiKeySet: false,
    visionApiKeySet: false,
    priceChartingApiKeySet: false,
    eBayBrowseClientSecretSet: false,
    cwaPasswordSet: false,
    kavitaApiKeySet: false,
    decryptHealth: { hasWarnings: false, warnings: [], remediation: '' }
  });
  const [status, setStatus] = useState({
    barcode: 'unknown',
    tmdb: 'unknown',
    plex: 'unknown',
    books: 'unknown',
    audio: 'unknown',
    games: 'unknown',
    comics: 'unknown',
    cwa: 'unknown',
    kavita: 'unknown',
    vision: 'unknown',
    pricecharting: 'unknown',
    ebay: 'unknown'
  });
  const [testLoading, setTestLoading] = useState('');
  const [testMessages, setTestMessages] = useState({});
  const testMsg = testMessages[section] || '';
  const setTestMsg = (message, messageSection = section) => {
    setTestMessages((current) => ({ ...current, [messageSection]: message }));
  };
  const [saving, setSaving] = useState(false);
  const [importingPlex, setImportingPlex] = useState(false);
  const [importingKavita, setImportingKavita] = useState(false);
  const [kavitaChapterFanout, setKavitaChapterFanout] = useState(true);
  const [plexAvailableSections, setPlexAvailableSections] = useState([]);
  const [plexProviders, setPlexProviders] = useState([]);
  const [plexNowPlayingSessions, setPlexNowPlayingSessions] = useState([]);
  const [plexNowPlayingChecked, setPlexNowPlayingChecked] = useState(false);
  const [plexDisplayToken, setPlexDisplayToken] = useState({ enabled: false, createdAt: null, lastUsedAt: null });
  const [plexDisplayLink, setPlexDisplayLink] = useState('');
  const [plexDisplayPreferences, setPlexDisplayPreferences] = useState(DEFAULT_PLEX_DISPLAY_PREFERENCES);
  const [savingPlexDisplayPreferences, setSavingPlexDisplayPreferences] = useState(false);
  const [plexWebhookReceiver, setPlexWebhookReceiver] = useState({
    enabled: false,
    lastReceivedAt: null,
    lastEvent: null,
    delivery: {},
    receiverPath: '/api/plex/webhooks/[token]'
  });
  const [plexWebhookReceiverLink, setPlexWebhookReceiverLink] = useState('');
  const [plexReconciliationLimit, setPlexReconciliationLimit] = useState('');
  const [plexReconciliationResult, setPlexReconciliationResult] = useState(null);
  const [plexReconciliationJob, setPlexReconciliationJob] = useState(null);
  const [plexReconciliationScheduler, setPlexReconciliationScheduler] = useState(null);
  const [plexReadbackRefreshScheduler, setPlexReadbackRefreshScheduler] = useState(null);
  const [plexReadbackRefreshResult, setPlexReadbackRefreshResult] = useState(null);
  const [plexConflictReviews, setPlexConflictReviews] = useState([]);
  const [plexConflictReviewTotalCount, setPlexConflictReviewTotalCount] = useState(0);
  const [plexConflictReviewMatchFilters, setPlexConflictReviewMatchFilters] = useState([]);
  const [plexConflictStatusFilter, setPlexConflictStatusFilter] = useState('open');
  const [plexConflictMatchFilter, setPlexConflictMatchFilter] = useState('all');
  const [featureFlags, setFeatureFlags] = useState([]);
  const [featureFlagsLoading, setFeatureFlagsLoading] = useState(true);
  const [featureFlagsReadOnly, setFeatureFlagsReadOnly] = useState(false);
  const [featureFlagsError, setFeatureFlagsError] = useState('');
  const [savingFeatureKey, setSavingFeatureKey] = useState('');
  const [observabilityRuntime, setObservabilityRuntime] = useState({ logs: null, metrics: null });
  const [logExportControl, setLogExportControl] = useState(null);
  const [integrationScope, setIntegrationScope] = useState(null);
  const workspaceJobReadbackAvailable = /^\/spaces\/\d+\/integrations$/.test(endpointBase);
  const plexSyncCadence = useMemo(() => {
    const enabled = Boolean(plexReconciliationScheduler?.runtime?.enabled);
    const intervalMinutes = Number(plexReconciliationScheduler?.runtime?.intervalMinutes || 0);
    const lastEnqueuedAt = plexReconciliationScheduler?.state?.lastStartedAt || null;
    const lastMs = lastEnqueuedAt ? new Date(lastEnqueuedAt).getTime() : Number.NaN;
    const nextEligibleAt =
      enabled && Number.isFinite(lastMs) && intervalMinutes > 0 ? new Date(lastMs + intervalMinutes * 60 * 1000).toISOString() : null;
    return {
      enabled,
      intervalMinutes,
      lastEnqueuedAt,
      nextEligibleAt,
      dueNow: enabled && !nextEligibleAt
    };
  }, [plexReconciliationScheduler]);
  const sensitiveOperationConfig = {
    requireRecentReauthentication: true,
    reauthenticationReason: 'Confirm your password before using or changing stored integration credentials.'
  };

  useEffect(() => {
    if (!externalSection || externalSection === section) return;
    const known = integrationSections.some((item) => item.id === externalSection);
    if (known) {
      // External dashboard route state owns the selected integration section.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSection(externalSection);
    }
  }, [externalSection, integrationSections, section]);

  useEffect(() => {
    if (integrationSections.some((item) => item.id === section)) return;
    if (integrationSections[0]?.id) {
      // Runtime/feature availability can remove the current section after initial selection.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSection(integrationSections[0].id);
    }
  }, [integrationSections, section]);

  const setSectionWithSync = (nextSection) => {
    setSection(nextSection);
    if (typeof onSectionChange === 'function') onSectionChange(nextSection);
  };

  useEffect(() => {
    apiCall('get', endpointBase)
      .then((data) => {
        setForm((f) => ({
          ...f,
          barcodePreset: data.barcodePreset || 'upcitemdb',
          barcodeProvider: data.barcodeProvider || '',
          barcodeApiUrl: data.barcodeApiUrl || '',
          tmdbPreset: data.tmdbPreset || 'tmdb',
          tmdbProvider: data.tmdbProvider || '',
          tmdbApiUrl: data.tmdbApiUrl || '',
          plexPreset: data.plexPreset || 'plex',
          plexProvider: data.plexProvider || 'plex',
          plexApiUrl: data.plexApiUrl || '',
          plexLibrarySections: Array.isArray(data.plexLibrarySections) ? data.plexLibrarySections.join(',') : '',
          plexReconciliationSyncEnabled: Boolean(data.plexReconciliationSyncSettings?.enabled),
          plexReconciliationSyncIntervalMinutes: String(data.plexReconciliationSyncSettings?.intervalMinutes || '360'),
          plexReconciliationSyncLimit: data.plexReconciliationSyncSettings?.limit ? String(data.plexReconciliationSyncSettings.limit) : '',
          plexReadbackRefreshEnabled: Boolean(data.plexReadbackRefreshSettings?.enabled),
          plexReadbackRefreshIntervalMinutes: String(data.plexReadbackRefreshSettings?.intervalMinutes || '60'),
          plexReadbackRefreshMaxItems: String(data.plexReadbackRefreshSettings?.maxItems || '100'),
          plexRatingWritebackEnabled: Boolean(data.plexWritebackSettings?.ratingEnabled),
          plexWatchStateWritebackEnabled: Boolean(data.plexWritebackSettings?.watchStateEnabled),
          booksPreset: data.booksPreset || 'googlebooks',
          booksProvider: data.booksProvider || 'googlebooks',
          booksApiUrl: data.booksApiUrl || 'https://www.googleapis.com/books/v1/volumes',
          audioPreset: data.audioPreset || 'discogs',
          audioProvider: data.audioProvider || 'discogs',
          audioApiUrl: data.audioApiUrl || 'https://api.discogs.com/database/search',
          gamesPreset: data.gamesPreset || 'igdb',
          gamesProvider: data.gamesProvider || 'igdb',
          gamesApiUrl: data.gamesApiUrl || 'https://api.igdb.com/v4/games',
          comicsPreset: data.comicsPreset || 'metron',
          comicsProvider: data.comicsProvider || 'metron',
          comicsApiUrl: data.comicsApiUrl || 'https://metron.cloud/api/issue/',
          visionEnabled: Boolean(data.visionEnabled),
          visionPreset: data.visionPreset || 'ocrspace',
          visionProvider: data.visionProvider || 'ocrspace',
          visionApiUrl: data.visionApiUrl || 'https://api.ocr.space/parse/image',
          visionApiKeyHeader: data.visionApiKeyHeader || 'apikey',
          priceChartingEnabled: Boolean(data.valuationProviders?.pricecharting?.enabled),
          priceChartingApiUrl: data.valuationProviders?.pricecharting?.apiUrl || 'https://www.pricecharting.com/api',
          priceChartingRateLimitMs: String(data.valuationProviders?.pricecharting?.rateLimitMs || '1100'),
          eBayBrowseEnabled: Boolean(data.valuationProviders?.ebayBrowse?.enabled),
          eBayBrowseApiUrl: data.valuationProviders?.ebayBrowse?.apiUrl || 'https://api.ebay.com/buy/browse/v1/item_summary/search',
          eBayBrowseMarketplaceId: data.valuationProviders?.ebayBrowse?.marketplaceId || 'EBAY_US',
          cwaOpdsUrl: data.cwaOpdsUrl || '',
          kavitaBaseUrl: data.kavitaBaseUrl || '',
          kavitaTimeoutMs: String(data.kavitaTimeoutMs || '20000'),
          logExportBackend: data.logExportControl?.stored?.backend || data.logExportControl?.effective?.backend || '',
          logExportHost: data.logExportControl?.stored?.host || data.logExportControl?.effective?.host || '',
          logExportPort: String(data.logExportControl?.stored?.port || data.logExportControl?.effective?.port || ''),
          logExportHostLabel: data.logExportControl?.stored?.hostLabel || data.logExportControl?.effective?.hostLabel || '',
          logExportService: data.logExportControl?.stored?.service || data.logExportControl?.effective?.service || '',
          logExportDebug: Boolean(data.logExportControl?.stored?.debugEnabled ?? data.logExportControl?.effective?.debugEnabled ?? false)
        }));
        setMeta({
          gamesClientIdSet: Boolean(data.gamesClientIdSet ?? data.gamesClientId),
          comicsUsernameSet: Boolean(data.comicsUsernameSet ?? data.comicsUsername),
          cwaUsernameSet: Boolean(data.cwaUsernameSet ?? data.cwaUsername),
          eBayBrowseClientIdSet: Boolean(data.valuationProviders?.ebayBrowse?.clientIdSet ?? data.valuationProviders?.ebayBrowse?.clientId),
          barcodeApiKeySet: Boolean(data.barcodeApiKeySet),
          tmdbApiKeySet: Boolean(data.tmdbApiKeySet),
          plexApiKeySet: Boolean(data.plexApiKeySet),
          booksApiKeySet: Boolean(data.booksApiKeySet),
          audioApiKeySet: Boolean(data.audioApiKeySet),
          gamesApiKeySet: Boolean(data.gamesApiKeySet),
          gamesClientSecretSet: Boolean(data.gamesClientSecretSet),
          comicsApiKeySet: Boolean(data.comicsApiKeySet),
          visionApiKeySet: Boolean(data.visionApiKeySet),
          priceChartingApiKeySet: Boolean(data.valuationProviders?.pricecharting?.apiKeySet),
          eBayBrowseClientSecretSet: Boolean(data.valuationProviders?.ebayBrowse?.clientSecretSet),
          cwaPasswordSet: Boolean(data.cwaPasswordSet),
          kavitaApiKeySet: Boolean(data.kavitaApiKeySet),
          decryptHealth: data.decryptHealth || { hasWarnings: false, warnings: [], remediation: '' }
        });
        setObservabilityRuntime(data.observabilityRuntime || { logs: null, metrics: null });
        setLogExportControl(data.logExportControl || null);
        setIntegrationScope(data.integrationScope || null);
        setPlexDisplayToken(data.plexNowPlayingDisplayToken || { enabled: false, createdAt: null, lastUsedAt: null });
        setPlexWebhookReceiver(
          data.plexWebhookReceiver || {
            enabled: false,
            lastReceivedAt: null,
            lastEvent: null,
            delivery: {},
            receiverPath: '/api/plex/webhooks/[token]'
          }
        );
        setPlexDisplayPreferences({
          ...DEFAULT_PLEX_DISPLAY_PREFERENCES,
          ...(data.plexNowPlayingDisplayPreferences || {})
        });
        setStatus({
          barcode: data.barcodeApiKeySet ? 'configured' : 'missing',
          tmdb: data.tmdbApiKeySet ? 'configured' : 'missing',
          plex: data.plexApiKeySet ? 'configured' : 'missing',
          books: data.booksApiKeySet ? 'configured' : 'missing',
          audio: data.audioApiKeySet ? 'configured' : 'missing',
          games:
            data.gamesApiKeySet || ((data.gamesClientIdSet ?? data.gamesClientId) && data.gamesClientSecretSet) ? 'configured' : 'missing',
          comics: data.comicsApiKeySet ? 'configured' : 'missing',
          vision: data.visionEnabled ? 'configured' : 'missing',
          pricecharting:
            data.valuationProviders?.pricecharting?.enabled && data.valuationProviders?.pricecharting?.apiKeySet ? 'configured' : 'missing',
          ebay:
            data.valuationProviders?.ebayBrowse?.enabled &&
            data.valuationProviders?.ebayBrowse?.clientSecretSet &&
            (data.valuationProviders?.ebayBrowse?.clientIdSet ?? data.valuationProviders?.ebayBrowse?.clientId)
              ? 'configured'
              : 'missing',
          cwa: data.cwaOpdsUrl ? 'configured' : 'missing',
          kavita: data.kavitaBaseUrl && data.kavitaApiKeySet ? 'configured' : 'missing'
        });
      })
      .catch(() => {});
  }, [apiCall, endpointBase]);

  useEffect(() => {
    if (!includeRuntimeSections) {
      // Workspace-scoped integrations do not expose runtime feature-flag controls.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFeatureFlags([]);
      setFeatureFlagsReadOnly(false);
      setFeatureFlagsError('');
      setFeatureFlagsLoading(false);
      return () => {};
    }
    let active = true;
    setFeatureFlagsLoading(true);
    setFeatureFlagsError('');
    apiCall('get', featureFlagsEndpoint)
      .then((payload) => {
        if (!active) return;
        setFeatureFlags(Array.isArray(payload?.flags) ? payload.flags.filter((flag) => INTEGRATION_VISIBLE_FLAGS.has(flag?.key)) : []);
        setFeatureFlagsReadOnly(Boolean(payload?.readOnly));
      })
      .catch((error) => {
        if (!active) return;
        setFeatureFlagsError(error?.response?.data?.error || 'Failed to load integration feature settings');
      })
      .finally(() => {
        if (active) setFeatureFlagsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiCall, featureFlagsEndpoint, includeRuntimeSections]);

  const refreshPlexReconciliationScheduler = useCallback(async () => {
    try {
      const result = await apiCall('get', '/media/plex-reconciliation-sync/scheduler');
      setPlexReconciliationScheduler(result);
    } catch (_) {
      setPlexReconciliationScheduler(null);
    }
  }, [apiCall]);

  const refreshPlexReadbackRefreshScheduler = useCallback(async () => {
    try {
      const result = await apiCall('get', '/media/plex-watch-state/refresh-scheduler');
      setPlexReadbackRefreshScheduler(result);
    } catch (_) {
      setPlexReadbackRefreshScheduler(null);
    }
  }, [apiCall]);

  const refreshPlexConflictReviews = useCallback(async () => {
    try {
      const status = plexConflictStatusFilter === 'resolved' ? 'resolved' : 'open';
      const match = encodeURIComponent(plexConflictMatchFilter || 'all');
      const result = await apiCall('get', `/media/plex-reconciliation-conflicts?status=${status}&matchedBy=${match}`);
      setPlexConflictReviews(Array.isArray(result?.reviews) ? result.reviews : []);
      setPlexConflictReviewTotalCount(Number(result?.totalCount || 0));
      setPlexConflictReviewMatchFilters(Array.isArray(result?.matchFilters) ? result.matchFilters : []);
    } catch (_) {
      setPlexConflictReviews([]);
      setPlexConflictReviewTotalCount(0);
      setPlexConflictReviewMatchFilters([]);
    }
  }, [apiCall, plexConflictMatchFilter, plexConflictStatusFilter]);

  useEffect(() => {
    if (section !== 'plex') return;
    // The Plex section refreshes scheduler and conflict-review readbacks when opened or filtered.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refreshPlexReconciliationScheduler();
    refreshPlexReadbackRefreshScheduler();
    refreshPlexConflictReviews();
  }, [refreshPlexConflictReviews, refreshPlexReadbackRefreshScheduler, refreshPlexReconciliationScheduler, section]);

  const applyBarcodePreset = (p) => setForm((f) => ({ ...f, ...(BARCODE_PRESETS[p] || {}) }));
  const applyComicsPreset = (p) => setForm((f) => ({ ...f, ...(COMICS_PRESETS[p] || {}) }));
  const plexSectionIds = useMemo(
    () =>
      form.plexLibrarySections
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    [form.plexLibrarySections]
  );
  const plexImportPlan = useMemo(() => {
    const selected = new Set(plexSectionIds.map(String));
    const detectedSections = Array.isArray(plexAvailableSections) ? plexAvailableSections : [];
    const matchedSections = detectedSections.filter((sec) => selected.has(String(sec.id)));
    const unmatchedIds = plexSectionIds.filter((id) => !matchedSections.some((sec) => String(sec.id) === String(id)));
    const targetSections = matchedSections.map((sec) => ({
      id: String(sec.id),
      title: sec.title || `Section ${sec.id}`,
      type: sec.type || 'unknown',
      mediaType: PLEX_SECTION_TYPE_MEDIA[String(sec.type || '').toLowerCase()] || 'Library'
    }));
    const mediaTypes = new Set(targetSections.map((sec) => sec.mediaType));
    if (unmatchedIds.length > 0) mediaTypes.add('Saved IDs');
    return {
      targetSections,
      unmatchedIds,
      mediaTypes: [...mediaTypes],
      count: plexSectionIds.length
    };
  }, [plexAvailableSections, plexSectionIds]);
  const featureFlagMap = useMemo(() => new Map(featureFlags.map((feature) => [feature.key, feature])), [featureFlags]);
  const getSectionStatus = (sectionId) => {
    const featureKey = SETTINGS_SECTION_FEATURES[sectionId];
    if (featureKey) {
      return featureFlagMap.get(featureKey)?.enabled ? 'configured' : 'missing';
    }
    return status[sectionId];
  };

  const togglePlexSection = (id) => {
    const next = new Set(plexSectionIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setForm((f) => ({ ...f, plexLibrarySections: [...next].join(',') }));
  };

  const toggleIntegrationFeature = async (feature, enabled) => {
    if (!feature?.key) return;
    setSavingFeatureKey(feature.key);
    try {
      const updated = await apiCall('patch', `${featureFlagsEndpoint}/${encodeURIComponent(feature.key)}`, { enabled });
      setFeatureFlags((prev) => prev.map((row) => (row.key === updated.key ? updated : row)));
      onToast(`${INTEGRATION_FEATURE_LABELS[feature.key] || feature.key} ${enabled ? 'enabled' : 'disabled'}`);
    } catch (error) {
      onToast(error?.response?.data?.error || 'Failed to update integration feature', 'error');
    } finally {
      setSavingFeatureKey('');
    }
  };

  const saveSection = async (sec) => {
    setSaving(true);
    const payload = {};
    if (sec === 'barcode')
      Object.assign(payload, {
        barcodePreset: form.barcodePreset,
        barcodeProvider: form.barcodeProvider,
        barcodeApiUrl: form.barcodeApiUrl,
        clearBarcodeApiKey: form.clearBarcodeApiKey,
        ...(form.barcodeApiKey && { barcodeApiKey: form.barcodeApiKey })
      });
    else if (sec === 'tmdb')
      Object.assign(payload, {
        tmdbPreset: form.tmdbPreset,
        tmdbProvider: form.tmdbProvider,
        tmdbApiUrl: form.tmdbApiUrl,
        clearTmdbApiKey: form.clearTmdbApiKey,
        ...(form.tmdbApiKey && { tmdbApiKey: form.tmdbApiKey })
      });
    else if (sec === 'plex')
      Object.assign(payload, {
        plexPreset: form.plexPreset,
        plexProvider: form.plexProvider,
        plexApiUrl: form.plexApiUrl,
        clearPlexApiKey: form.clearPlexApiKey,
        plexLibrarySections: form.plexLibrarySections
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
        plexReconciliationSyncSettings: {
          enabled: form.plexReconciliationSyncEnabled,
          intervalMinutes: form.plexReconciliationSyncIntervalMinutes,
          limit: form.plexReconciliationSyncLimit
        },
        plexReadbackRefreshSettings: {
          enabled: form.plexReadbackRefreshEnabled,
          intervalMinutes: form.plexReadbackRefreshIntervalMinutes,
          maxItems: form.plexReadbackRefreshMaxItems
        },
        plexWritebackSettings: {
          ratingEnabled: form.plexRatingWritebackEnabled,
          watchStateEnabled: form.plexWatchStateWritebackEnabled
        },
        ...(form.plexApiKey && { plexApiKey: form.plexApiKey })
      });
    else if (sec === 'books')
      Object.assign(payload, {
        booksPreset: form.booksPreset,
        booksProvider: form.booksProvider,
        booksApiUrl: form.booksApiUrl,
        clearBooksApiKey: form.clearBooksApiKey,
        ...(form.booksApiKey && { booksApiKey: form.booksApiKey })
      });
    else if (sec === 'audio')
      Object.assign(payload, {
        audioPreset: form.audioPreset,
        audioProvider: form.audioProvider,
        audioApiUrl: form.audioApiUrl,
        clearAudioApiKey: form.clearAudioApiKey,
        ...(form.audioApiKey && { audioApiKey: form.audioApiKey })
      });
    else if (sec === 'games')
      Object.assign(payload, {
        gamesPreset: form.gamesPreset,
        gamesProvider: form.gamesProvider,
        gamesApiUrl: form.gamesApiUrl,
        ...(form.gamesClientId.trim() ? { gamesClientId: form.gamesClientId.trim() } : {}),
        clearGamesClientId: form.clearGamesClientId,
        clearGamesApiKey: form.clearGamesApiKey,
        clearGamesClientSecret: form.clearGamesClientSecret,
        ...(form.gamesApiKey && { gamesApiKey: form.gamesApiKey }),
        ...(form.gamesClientSecret && { gamesClientSecret: form.gamesClientSecret })
      });
    else if (sec === 'vision')
      Object.assign(payload, {
        visionEnabled: form.visionEnabled,
        visionPreset: form.visionPreset,
        visionProvider: form.visionProvider,
        visionApiUrl: form.visionApiUrl,
        visionApiKeyHeader: form.visionApiKeyHeader,
        clearVisionApiKey: form.clearVisionApiKey,
        ...(form.visionApiKey && { visionApiKey: form.visionApiKey })
      });
    else if (sec === 'pricecharting')
      Object.assign(payload, {
        priceChartingEnabled: form.priceChartingEnabled,
        priceChartingApiUrl: form.priceChartingApiUrl,
        priceChartingRateLimitMs: form.priceChartingRateLimitMs,
        clearPriceChartingApiKey: form.clearPriceChartingApiKey,
        ...(form.priceChartingApiKey && { priceChartingApiKey: form.priceChartingApiKey })
      });
    else if (sec === 'ebay')
      Object.assign(payload, {
        eBayBrowseEnabled: form.eBayBrowseEnabled,
        eBayBrowseApiUrl: form.eBayBrowseApiUrl,
        ...(form.eBayBrowseClientId.trim() ? { eBayBrowseClientId: form.eBayBrowseClientId.trim() } : {}),
        clearEBayBrowseClientId: form.clearEBayBrowseClientId,
        eBayBrowseMarketplaceId: form.eBayBrowseMarketplaceId,
        clearEBayBrowseClientSecret: form.clearEBayBrowseClientSecret,
        ...(form.eBayBrowseClientSecret && { eBayBrowseClientSecret: form.eBayBrowseClientSecret })
      });
    else if (sec === 'comics')
      Object.assign(payload, {
        comicsPreset: form.comicsPreset,
        comicsProvider: form.comicsProvider,
        comicsApiUrl: form.comicsApiUrl,
        ...(form.comicsUsername.trim() ? { comicsUsername: form.comicsUsername.trim() } : {}),
        clearComicsUsername: form.clearComicsUsername,
        clearComicsApiKey: form.clearComicsApiKey,
        ...(form.comicsApiKey && { comicsApiKey: form.comicsApiKey })
      });
    else if (sec === 'cwa')
      Object.assign(payload, {
        cwaOpdsUrl: form.cwaOpdsUrl,
        ...(form.cwaUsername.trim() ? { cwaUsername: form.cwaUsername.trim() } : {}),
        clearCwaUsername: form.clearCwaUsername,
        clearCwaPassword: form.clearCwaPassword,
        ...(form.cwaPassword && { cwaPassword: form.cwaPassword })
      });
    else if (sec === 'kavita')
      Object.assign(payload, {
        kavitaBaseUrl: form.kavitaBaseUrl,
        kavitaTimeoutMs: form.kavitaTimeoutMs,
        clearKavitaApiKey: form.clearKavitaApiKey,
        ...(form.kavitaApiKey && { kavitaApiKey: form.kavitaApiKey })
      });
    else if (sec === 'logs')
      Object.assign(payload, {
        logExportBackend: form.logExportBackend,
        logExportHost: form.logExportHost,
        logExportPort: form.logExportPort,
        logExportHostLabel: form.logExportHostLabel,
        logExportService: form.logExportService,
        logExportDebug: form.logExportDebug
      });
    try {
      const updated = await apiCall('put', endpointBase, payload, sensitiveOperationConfig);
      setMeta({
        gamesClientIdSet: Boolean(updated.gamesClientIdSet ?? updated.gamesClientId),
        comicsUsernameSet: Boolean(updated.comicsUsernameSet ?? updated.comicsUsername),
        cwaUsernameSet: Boolean(updated.cwaUsernameSet ?? updated.cwaUsername),
        eBayBrowseClientIdSet: Boolean(
          updated.valuationProviders?.ebayBrowse?.clientIdSet ?? updated.valuationProviders?.ebayBrowse?.clientId
        ),
        barcodeApiKeySet: Boolean(updated.barcodeApiKeySet),
        tmdbApiKeySet: Boolean(updated.tmdbApiKeySet),
        plexApiKeySet: Boolean(updated.plexApiKeySet),
        booksApiKeySet: Boolean(updated.booksApiKeySet),
        audioApiKeySet: Boolean(updated.audioApiKeySet),
        gamesApiKeySet: Boolean(updated.gamesApiKeySet),
        gamesClientSecretSet: Boolean(updated.gamesClientSecretSet),
        comicsApiKeySet: Boolean(updated.comicsApiKeySet),
        visionApiKeySet: Boolean(updated.visionApiKeySet),
        priceChartingApiKeySet: Boolean(updated.valuationProviders?.pricecharting?.apiKeySet),
        eBayBrowseClientSecretSet: Boolean(updated.valuationProviders?.ebayBrowse?.clientSecretSet),
        cwaPasswordSet: Boolean(updated.cwaPasswordSet),
        kavitaApiKeySet: Boolean(updated.kavitaApiKeySet),
        decryptHealth: updated.decryptHealth || { hasWarnings: false, warnings: [], remediation: '' }
      });
      setObservabilityRuntime(updated.observabilityRuntime || { logs: null, metrics: null });
      setLogExportControl(updated.logExportControl || null);
      if (updated.integrationScope) setIntegrationScope(updated.integrationScope);
      if (updated.plexNowPlayingDisplayToken) setPlexDisplayToken(updated.plexNowPlayingDisplayToken);
      if (updated.plexWebhookReceiver) setPlexWebhookReceiver(updated.plexWebhookReceiver);
      if (updated.plexReconciliationSyncSettings) {
        setForm((f) => ({
          ...f,
          plexReconciliationSyncEnabled: Boolean(updated.plexReconciliationSyncSettings.enabled),
          plexReconciliationSyncIntervalMinutes: String(updated.plexReconciliationSyncSettings.intervalMinutes || '360'),
          plexReconciliationSyncLimit: updated.plexReconciliationSyncSettings.limit
            ? String(updated.plexReconciliationSyncSettings.limit)
            : '',
          plexReadbackRefreshEnabled: Boolean(updated.plexReadbackRefreshSettings?.enabled),
          plexReadbackRefreshIntervalMinutes: String(updated.plexReadbackRefreshSettings?.intervalMinutes || '60'),
          plexReadbackRefreshMaxItems: String(updated.plexReadbackRefreshSettings?.maxItems || '100'),
          plexRatingWritebackEnabled: Boolean(updated.plexWritebackSettings?.ratingEnabled),
          plexWatchStateWritebackEnabled: Boolean(updated.plexWritebackSettings?.watchStateEnabled)
        }));
        await refreshPlexReconciliationScheduler();
        await refreshPlexReadbackRefreshScheduler();
      }
      if (updated.plexNowPlayingDisplayPreferences) {
        setPlexDisplayPreferences({
          ...DEFAULT_PLEX_DISPLAY_PREFERENCES,
          ...updated.plexNowPlayingDisplayPreferences
        });
      }
      setStatus((s) => ({
        ...s,
        [sec]:
          sec === 'games'
            ? updated.gamesApiKeySet || ((updated.gamesClientIdSet ?? updated.gamesClientId) && updated.gamesClientSecretSet)
              ? 'configured'
              : 'missing'
            : sec === 'pricecharting'
              ? updated.valuationProviders?.pricecharting?.enabled && updated.valuationProviders?.pricecharting?.apiKeySet
                ? 'configured'
                : 'missing'
              : sec === 'ebay'
                ? updated.valuationProviders?.ebayBrowse?.enabled &&
                  (updated.valuationProviders?.ebayBrowse?.clientIdSet ?? updated.valuationProviders?.ebayBrowse?.clientId) &&
                  updated.valuationProviders?.ebayBrowse?.clientSecretSet
                  ? 'configured'
                  : 'missing'
                : sec === 'cwa'
                  ? updated.cwaOpdsUrl
                    ? 'configured'
                    : 'missing'
                  : sec === 'kavita'
                    ? updated.kavitaBaseUrl && updated.kavitaApiKeySet
                      ? 'configured'
                      : 'missing'
                    : sec === 'vision'
                      ? updated.visionEnabled
                        ? 'configured'
                        : 'missing'
                      : updated[`${sec}ApiKeySet`]
                        ? 'configured'
                        : 'missing'
      }));
      setForm((f) => ({
        ...f,
        gamesClientId: '',
        clearGamesClientId: false,
        comicsUsername: '',
        clearComicsUsername: false,
        cwaUsername: '',
        clearCwaUsername: false,
        eBayBrowseClientId: '',
        clearEBayBrowseClientId: false,
        barcodeApiKey: '',
        tmdbApiKey: '',
        plexApiKey: '',
        booksApiKey: '',
        audioApiKey: '',
        gamesApiKey: '',
        gamesClientSecret: '',
        comicsApiKey: '',
        cwaPassword: '',
        kavitaApiKey: '',
        visionApiKey: '',
        priceChartingApiKey: '',
        eBayBrowseClientSecret: '',
        clearBarcodeApiKey: false,
        clearTmdbApiKey: false,
        clearPlexApiKey: false,
        clearBooksApiKey: false,
        clearAudioApiKey: false,
        clearGamesApiKey: false,
        clearGamesClientSecret: false,
        clearComicsApiKey: false,
        clearCwaPassword: false,
        clearKavitaApiKey: false,
        clearVisionApiKey: false,
        clearPriceChartingApiKey: false,
        clearEBayBrowseClientSecret: false
      }));
      if (updated.kavitaBaseUrl !== undefined) {
        setForm((f) => ({
          ...f,
          kavitaBaseUrl: updated.kavitaBaseUrl || '',
          kavitaTimeoutMs: String(updated.kavitaTimeoutMs || f.kavitaTimeoutMs || '20000')
        }));
      }
      if (updated.valuationProviders) {
        setForm((f) => ({
          ...f,
          priceChartingEnabled: Boolean(updated.valuationProviders?.pricecharting?.enabled),
          priceChartingApiUrl: updated.valuationProviders?.pricecharting?.apiUrl || f.priceChartingApiUrl,
          priceChartingRateLimitMs: String(updated.valuationProviders?.pricecharting?.rateLimitMs || f.priceChartingRateLimitMs || '1100'),
          eBayBrowseEnabled: Boolean(updated.valuationProviders?.ebayBrowse?.enabled),
          eBayBrowseApiUrl: updated.valuationProviders?.ebayBrowse?.apiUrl || f.eBayBrowseApiUrl,
          eBayBrowseMarketplaceId: updated.valuationProviders?.ebayBrowse?.marketplaceId || 'EBAY_US'
        }));
      }
      if (updated.visionEnabled !== undefined) {
        setForm((f) => ({
          ...f,
          visionEnabled: Boolean(updated.visionEnabled),
          visionPreset: updated.visionPreset || 'ocrspace',
          visionProvider: updated.visionProvider || 'ocrspace',
          visionApiUrl: updated.visionApiUrl || 'https://api.ocr.space/parse/image',
          visionApiKeyHeader: updated.visionApiKeyHeader || 'apikey'
        }));
      }
      if (updated.logExportControl) {
        setForm((f) => ({
          ...f,
          logExportBackend: updated.logExportControl.stored?.backend || updated.logExportControl.effective?.backend || '',
          logExportHost: updated.logExportControl.stored?.host || updated.logExportControl.effective?.host || '',
          logExportPort: String(updated.logExportControl.stored?.port || updated.logExportControl.effective?.port || ''),
          logExportHostLabel: updated.logExportControl.stored?.hostLabel || updated.logExportControl.effective?.hostLabel || '',
          logExportService: updated.logExportControl.stored?.service || updated.logExportControl.effective?.service || '',
          logExportDebug: Boolean(
            updated.logExportControl.stored?.debugEnabled ?? updated.logExportControl.effective?.debugEnabled ?? false
          )
        }));
      }
      onToast(`${providerLabel} settings saved`);
      if (
        allowImports &&
        typeof onQueueJob === 'function' &&
        sec === 'comics' &&
        String(updated.comicsProvider || form.comicsProvider || '').toLowerCase() === 'metron' &&
        Boolean(updated.comicsApiKeySet)
      ) {
        try {
          const enqueue = await apiCall('post', '/media/import-comics?async=true', {});
          const jobId = enqueue?.job?.id;
          if (jobId) {
            onQueueJob?.({
              id: jobId,
              provider: 'metron',
              status: enqueue?.job?.status || 'queued',
              progress: enqueue?.job?.progress || null
            });
            setTestMsg(`METRON import queued (job #${jobId})`);
            onToast('Metron collection import started');
          }
        } catch (importErr) {
          onToast(importErr.response?.data?.error || 'Metron import could not be started', 'error');
        }
      }
    } catch (err) {
      onToast(err.response?.data?.error || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const test = async (sec) => {
    setTestLoading(sec);
    setTestMsg('');
    try {
      const payload =
        sec === 'tmdb'
          ? { title: 'The Matrix', year: '1999' }
          : sec === 'books'
            ? { title: 'Dust', author: 'Hugh Howey' }
            : sec === 'audio'
              ? { title: 'Kind of Blue', artist: 'Miles Davis' }
              : sec === 'games'
                ? { title: 'Halo' }
                : sec === 'pricecharting'
                  ? { title: 'Halo', media_type: 'game', upc: '885370541981' }
                  : sec === 'ebay'
                    ? { title: 'Halo', media_type: 'game', upc: '885370541981' }
                    : sec === 'comics'
                      ? { title: 'Batman' }
                      : sec === 'logs'
                        ? {
                            logExportBackend: form.logExportBackend,
                            logExportHost: form.logExportHost,
                            logExportPort: form.logExportPort,
                            logExportHostLabel: form.logExportHostLabel,
                            logExportService: form.logExportService,
                            logExportDebug: form.logExportDebug
                          }
                        : sec === 'cwa'
                          ? {}
                          : sec === 'kavita'
                            ? {
                                kavitaBaseUrl: form.kavitaBaseUrl,
                                kavitaTimeoutMs: form.kavitaTimeoutMs,
                                ...(form.kavitaApiKey && { kavitaApiKey: form.kavitaApiKey })
                              }
                            : {};
      const result = await apiCall('post', `${endpointBase}/test-${sec}`, payload, sensitiveOperationConfig);
      if (sec === 'logs') {
        setLogExportControl(result.logExportControl || result.config?.logExportControl || null);
        setObservabilityRuntime(result.observabilityRuntime || result.config?.observabilityRuntime || { logs: null, metrics: null });
        setStatus((s) => ({ ...s, logs: result.ok ? 'ok' : 'missing' }));
        setTestMsg(`LOGS: ${String(result.validation?.status || result.status || 'checked').toUpperCase()} — ${result.detail}`);
      } else {
        setStatus((s) => ({ ...s, [sec]: result.authenticated ? 'ok' : 'auth_failed' }));
        setTestMsg(`${sec.toUpperCase()}: ${result.authenticated ? 'Connected' : 'Auth failed'} — ${result.detail}`);
      }
      if (sec === 'plex') setPlexAvailableSections(Array.isArray(result.sections) ? result.sections : []);
    } catch (err) {
      setTestMsg(err.response?.data?.detail || `${sec} test failed`);
    } finally {
      setTestLoading('');
    }
  };

  const testPlexProviders = async () => {
    setTestLoading('plex-providers');
    setTestMsg('');
    try {
      const result = await apiCall('post', `${endpointBase}/test-plex-providers`, {}, sensitiveOperationConfig);
      setStatus((s) => ({ ...s, plex: result.authenticated ? 'ok' : 'auth_failed' }));
      setPlexProviders(Array.isArray(result.providers) ? result.providers : []);
      setTestMsg(`PLEX PROVIDERS: ${result.authenticated ? 'Connected' : 'Auth failed'} — ${result.detail}`);
    } catch (err) {
      setPlexProviders([]);
      setTestMsg(err.response?.data?.detail || 'Plex provider discovery failed');
    } finally {
      setTestLoading('');
    }
  };

  const testPlexNowPlaying = async () => {
    setTestLoading('plex-now-playing');
    setTestMsg('');
    setPlexNowPlayingChecked(false);
    try {
      const result = await apiCall('post', `${endpointBase}/test-plex-now-playing`, {}, sensitiveOperationConfig);
      setStatus((s) => ({ ...s, plex: result.authenticated ? 'ok' : 'auth_failed' }));
      setPlexNowPlayingSessions(Array.isArray(result.sessions) ? result.sessions : []);
      setPlexNowPlayingChecked(true);
      setTestMsg(`PLEX NOW PLAYING: ${result.authenticated ? 'Connected' : 'Auth failed'} — ${result.detail}`);
    } catch (err) {
      setPlexNowPlayingSessions([]);
      setPlexNowPlayingChecked(true);
      setTestMsg(err.response?.data?.detail || 'Plex now playing readback failed');
    } finally {
      setTestLoading('');
    }
  };

  const generatePlexDisplayToken = async () => {
    setTestLoading('plex-display-token');
    setTestMsg('');
    try {
      const result = await apiCall('post', `${endpointBase}/plex-now-playing-display-token`, {}, sensitiveOperationConfig);
      setPlexDisplayToken(result.plexNowPlayingDisplayToken || { enabled: true, createdAt: null, lastUsedAt: null });
      const path = result.displayPath || (result.token ? `/now-playing?token=${encodeURIComponent(result.token)}` : '');
      const link = path ? `${window.location.origin}${path}` : '';
      setPlexDisplayLink(link);
      setTestMsg('PLEX DISPLAY: Display link generated. This is the only time the token is shown.');
      onToast('Plex Now Playing display link generated');
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex display link could not be generated');
    } finally {
      setTestLoading('');
    }
  };

  const revokePlexDisplayToken = async () => {
    setTestLoading('plex-display-token');
    setTestMsg('');
    try {
      const result = await apiCall('delete', `${endpointBase}/plex-now-playing-display-token`, undefined, sensitiveOperationConfig);
      setPlexDisplayToken(result.plexNowPlayingDisplayToken || { enabled: false, createdAt: null, lastUsedAt: null });
      setPlexDisplayLink('');
      setTestMsg('PLEX DISPLAY: Display link revoked.');
      onToast('Plex Now Playing display link revoked');
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex display link could not be revoked');
    } finally {
      setTestLoading('');
    }
  };

  const generatePlexWebhookReceiverToken = async () => {
    setTestLoading('plex-webhook-receiver-token');
    setTestMsg('');
    try {
      const result = await apiCall('post', `${endpointBase}/plex-webhook-receiver-token`, {}, sensitiveOperationConfig);
      setPlexWebhookReceiver(result.plexWebhookReceiver || { enabled: true, lastReceivedAt: null, lastEvent: null, delivery: {} });
      setPlexWebhookReceiverLink(result.webhookUrl || result.webhookPath || '');
      setTestMsg('PLEX WEBHOOKS: Receiver URL generated. This is the only time the token is shown.');
      onToast('Plex webhook receiver URL generated');
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex webhook receiver URL could not be generated');
    } finally {
      setTestLoading('');
    }
  };

  const revokePlexWebhookReceiverToken = async () => {
    setTestLoading('plex-webhook-receiver-token');
    setTestMsg('');
    try {
      const result = await apiCall('delete', `${endpointBase}/plex-webhook-receiver-token`, undefined, sensitiveOperationConfig);
      setPlexWebhookReceiver(
        result.plexWebhookReceiver || {
          enabled: false,
          lastReceivedAt: null,
          lastEvent: null,
          delivery: {},
          receiverPath: '/api/plex/webhooks/[token]'
        }
      );
      setPlexWebhookReceiverLink('');
      setTestMsg('PLEX WEBHOOKS: Receiver URL revoked.');
      onToast('Plex webhook receiver URL revoked');
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex webhook receiver URL could not be revoked');
    } finally {
      setTestLoading('');
    }
  };

  const validatePlexWebhookReceiver = async () => {
    setTestLoading('plex-webhook-receiver-validate');
    setTestMsg('');
    try {
      const result = await apiCall('post', `${endpointBase}/plex-webhook-receiver-validate`, {}, sensitiveOperationConfig);
      setPlexWebhookReceiver(result.plexWebhookReceiver || plexWebhookReceiver);
      const status = String(result.validation?.status || 'checked').toUpperCase();
      setTestMsg(`PLEX WEBHOOKS: ${status} - ${result.validation?.detail || 'Receiver setup checked.'}`);
      onToast('Plex webhook receiver checked');
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex webhook receiver setup could not be checked');
    } finally {
      setTestLoading('');
    }
  };

  const updatePlexDisplayPreference = (key, value) => {
    setPlexDisplayPreferences((current) => ({
      ...current,
      [key]: value
    }));
  };

  const savePlexDisplayPreferences = async () => {
    setSavingPlexDisplayPreferences(true);
    setTestMsg('');
    try {
      const result = await apiCall('put', `${endpointBase}/plex-now-playing-display-preferences`, {
        preferences: plexDisplayPreferences
      });
      setPlexDisplayPreferences({
        ...DEFAULT_PLEX_DISPLAY_PREFERENCES,
        ...(result.plexNowPlayingDisplayPreferences || {})
      });
      setTestMsg('PLEX DISPLAY: Display preferences saved.');
      onToast('Plex Now Playing display preferences saved');
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex display preferences could not be saved');
    } finally {
      setSavingPlexDisplayPreferences(false);
    }
  };

  const runPlexImport = async () => {
    if (plexSectionIds.length === 0) {
      onToast('Select at least one Plex library before importing', 'error');
      setTestMsg('PLEX import: select at least one library section in Setup first.');
      return;
    }
    setImportingPlex(true);
    try {
      const enqueue = await apiCall('post', '/media/import-plex?async=true', { sectionIds: plexSectionIds });
      const jobId = enqueue?.job?.id;
      if (!jobId) throw new Error('Missing import job id');
      onQueueJob?.({
        id: jobId,
        provider: 'plex',
        status: enqueue?.job?.status || 'queued',
        progress: enqueue?.job?.progress || null
      });
      setTestMsg(`PLEX import queued (job #${jobId})`);
      onToast('Plex import started');
    } catch (err) {
      onToast(err.response?.data?.error || 'Plex import failed', 'error');
    } finally {
      setImportingPlex(false);
    }
  };

  const buildPlexReconciliationPayload = () => {
    const limit = Number(plexReconciliationLimit);
    return {
      sectionIds: plexSectionIds,
      ...(Number.isFinite(limit) && limit > 0 ? { limit: Math.min(50000, Math.floor(limit)) } : {})
    };
  };

  const runPlexReadbackRefresh = async () => {
    setTestLoading('plex-readback-refresh');
    setTestMsg('');
    try {
      const result = await apiCall('post', '/media/plex-watch-state/refresh-scheduler/run', {});
      setPlexReadbackRefreshResult(result?.summary || null);
      await refreshPlexReadbackRefreshScheduler();
      const summary = result?.summary || {};
      setTestMsg(
        `PLEX READBACK: watched ${Number(summary.mediaMetadataUpdated || 0) + Number(summary.seasonsCreated || 0) + Number(summary.seasonsUpdated || 0)}, ratings ${Number(summary.ratingsUpdated || 0)}.`
      );
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex readback refresh failed');
    } finally {
      setTestLoading('');
    }
  };

  const resolvePlexConflictReview = async (reviewId, action, targetMediaId = null) => {
    const loadingKey =
      action === 'create_separate'
        ? `plex-conflict-create-${reviewId}`
        : action === 'attach_existing'
          ? `plex-conflict-attach-${reviewId}`
          : `plex-conflict-dismiss-${reviewId}`;
    setTestLoading(loadingKey);
    setTestMsg('');
    try {
      const payload = targetMediaId ? { action, targetMediaId } : { action };
      const result = await apiCall('post', `/media/plex-reconciliation-conflicts/${reviewId}/resolve`, payload);
      await refreshPlexConflictReviews();
      setPlexConflictMatchFilter('all');
      const label =
        action === 'create_separate'
          ? 'created a separate title'
          : action === 'attach_existing'
            ? 'attached the Plex identity to the existing title'
            : 'dismissed the conflict';
      setTestMsg(`PLEX CONFLICT: ${label}.`);
      onToast(result?.review?.item?.title ? `Plex conflict resolved for ${result.review.item.title}` : 'Plex conflict resolved');
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex conflict resolution failed');
      onToast(err.response?.data?.error || 'Plex conflict resolution failed', 'error');
    } finally {
      setTestLoading('');
    }
  };

  const runPlexReconciliationPreview = async () => {
    setTestLoading('plex-reconciliation-preview');
    setTestMsg('');
    setPlexReconciliationJob(null);
    try {
      const result = await apiCall('post', '/media/plex-reconciliation-preview', buildPlexReconciliationPayload());
      setPlexReconciliationResult(normalizePlexReconciliationResult(result));
      setTestMsg(`PLEX CHECK: scanned ${Number(result?.summary?.scanned || 0)} item(s) without changes.`);
    } catch (err) {
      setTestMsg(err.response?.data?.error || 'Plex read-only check failed');
    } finally {
      setTestLoading('');
    }
  };

  const runPlexReconciliationPreviewJob = async () => {
    setTestLoading('plex-reconciliation-job');
    setTestMsg('');
    try {
      const queued = await apiCall('post', '/media/plex-reconciliation-preview/run', buildPlexReconciliationPayload());
      const jobId = queued?.job?.id || queued?.id;
      if (!jobId) throw new Error('Missing reconciliation job id');
      setPlexReconciliationJob({ id: jobId, status: queued?.job?.status || 'queued' });
      onQueueJob?.({
        id: jobId,
        provider: 'plex',
        status: queued?.job?.status || 'queued',
        progress: queued?.job?.progress || null
      });

      let latest = null;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 400 : 1000));
        latest = await apiCall('get', `/media/sync-jobs/${jobId}/result`);
        setPlexReconciliationJob({ id: jobId, status: latest?.status || 'unknown' });
        if (latest?.status === 'succeeded' || latest?.status === 'failed') break;
      }

      if (latest?.status === 'succeeded') {
        setPlexReconciliationResult(normalizePlexReconciliationResult(latest));
        setTestMsg(`PLEX CHECK: job #${jobId} scanned ${Number(latest?.summary?.scanned || 0)} item(s) without changes.`);
      } else if (latest?.status === 'failed') {
        setTestMsg(latest?.error || `Plex read-only check job #${jobId} failed`);
      } else {
        setTestMsg(`PLEX CHECK: job #${jobId} is still running.`);
      }
    } catch (err) {
      setTestMsg(err.response?.data?.error || err.message || 'Plex read-only check job failed');
    } finally {
      setTestLoading('');
    }
  };

  const runPlexReconciliationSyncJob = async () => {
    setTestLoading('plex-reconciliation-sync');
    setTestMsg('');
    try {
      const queued = await apiCall('post', '/media/plex-reconciliation-sync/run', buildPlexReconciliationPayload());
      const jobId = queued?.job?.id || queued?.id;
      if (!jobId) throw new Error('Missing reconciliation sync job id');
      setPlexReconciliationJob({ id: jobId, status: queued?.job?.status || 'queued' });
      onQueueJob?.({
        id: jobId,
        provider: 'plex',
        status: queued?.job?.status || 'queued',
        progress: queued?.job?.progress || null
      });

      let latest = null;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 500 : 1000));
        latest = await apiCall('get', `/media/sync-jobs/${jobId}/result`);
        setPlexReconciliationJob({ id: jobId, status: latest?.status || 'unknown' });
        if (latest?.status === 'succeeded' || latest?.status === 'failed') break;
      }

      if (latest?.status === 'succeeded') {
        setPlexReconciliationResult(normalizePlexReconciliationResult(latest));
        const summary = latest?.summary || {};
        setTestMsg(
          `PLEX SYNC: job #${jobId} created ${Number(summary?.autoApplied?.created || 0)}, updated ${Number(summary?.autoApplied?.updated || 0)}, review ${Number(summary?.conflictReviewCount || 0)}.`
        );
        refreshPlexReconciliationScheduler();
        refreshPlexConflictReviews();
      } else if (latest?.status === 'failed') {
        setTestMsg(latest?.error || `Plex reconciliation sync job #${jobId} failed`);
      } else {
        setTestMsg(`PLEX SYNC: job #${jobId} is still running.`);
      }
    } catch (err) {
      setTestMsg(err.response?.data?.error || err.message || 'Plex reconciliation sync job failed');
    } finally {
      setTestLoading('');
    }
  };

  const runKavitaImport = async () => {
    setImportingKavita(true);
    try {
      const enqueue = await apiCall('post', '/media/import-kavita?async=true', { chapterFanout: kavitaChapterFanout });
      const jobId = enqueue?.job?.id;
      if (!jobId) throw new Error('Missing import job id');
      onQueueJob?.({
        id: jobId,
        provider: 'kavita',
        status: enqueue?.job?.status || 'queued',
        progress: enqueue?.job?.progress || null
      });
      setTestMsg(`KAVITA import queued (job #${jobId})`);
      onToast('Kavita import started');
    } catch (err) {
      onToast(err.response?.data?.error || 'Kavita import failed', 'error');
    } finally {
      setImportingKavita(false);
    }
  };

  const runMetronSync = async () => {
    setTestLoading('metron-sync');
    try {
      const { job } = await apiCall('post', '/media/import-comics?async=true', {});
      if (!job?.id) throw new Error('Missing sync receipt.');
      onQueueJob?.({ ...job, provider: 'metron' });
      setTestMsg(`Metron sync queued (job #${job.id})`);
    } catch (error) {
      setTestMsg(error?.response?.data?.error || 'Metron sync could not be started.');
    } finally {
      setTestLoading('');
    }
  };

  const activeSectionStatus = getSectionStatus(section);
  const activeSectionSource = integrationScope?.sections?.[section] || null;
  const sectionFeature = SETTINGS_SECTION_FEATURES[section] ? featureFlagMap.get(SETTINGS_SECTION_FEATURES[section]) : null;
  const logsRuntime = observabilityRuntime.logs;
  const metricsRuntime = observabilityRuntime.metrics;
  const logLastValidation = logExportControl?.lastValidation || null;
  const logControlSourceLabel =
    logExportControl?.source === 'stored'
      ? 'Saved in Platform'
      : logExportControl?.source === 'env_override'
        ? 'Locked by runtime env'
        : 'Using runtime env defaults';
  const logValidationSummary = logLastValidation
    ? `${logLastValidation.status === 'passed' ? 'Passed' : logLastValidation.status === 'warning' ? 'Warning' : 'Failed'} · ${logLastValidation.backend || 'off'}`
    : 'Not yet run';
  const logsRuntimeSummary = logsRuntime
    ? `${logsRuntime.effectiveState === 'ready' ? 'Ready' : logsRuntime.effectiveState === 'attention' ? 'Needs attention' : 'Disabled'} · ${logsRuntime.configSource === 'stored' ? 'Saved in Platform' : logsRuntime.configSource === 'env_override' ? 'Locked by runtime env' : 'Using runtime env defaults'}`
    : '';
  const [headerCompact, setHeaderCompact] = useState(false);
  const handleBodyScroll = useCallback((event) => {
    setHeaderCompact(event.currentTarget.scrollTop > 24);
  }, []);

  const activeGroup = integrationGroups.find((group) => group.providers.some((provider) => provider.id === section));
  const activeGroupId = activeGroup?.id;
  const selectGroup = (groupId) => {
    const provider = integrationGroups.find((group) => group.id === groupId)?.providers[0];
    if (provider && groupId !== activeGroupId) setSectionWithSync(provider.id);
  };
  const mobileSectionPicker = (
    <div className="md:hidden">
      <label className="sr-only" htmlFor="integration-section-mobile">
        Integration
      </label>
      <select
        id="integration-section-mobile"
        className="select h-9 w-full"
        value={activeGroupId || ''}
        onChange={(event) => selectGroup(event.target.value)}
      >
        {integrationGroups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.label}
          </option>
        ))}
      </select>
    </div>
  );

  const header = title ? <UtilityPageHeader title={title} compact={headerCompact} controls={mobileSectionPicker} /> : null;

  return (
    <FixedPageShell
      header={header}
      headerClassName={!header ? 'hidden' : ''}
      bodyInnerClassName="space-y-6 p-4 sm:p-6"
      onBodyScroll={handleBodyScroll}
      headerTestId="admin-integrations-page-header"
      bodyTestId="admin-integrations-page-body"
    >
      {meta.decryptHealth?.hasWarnings && (
        <div className="rounded-xl border border-edge bg-raised/70 px-4 py-4">
          <p className="text-sm font-semibold text-ink">Integration key decryption warning</p>
          <p className="text-xs text-dim mt-1">{meta.decryptHealth.remediation || 'Re-enter and save the affected key, or clear it.'}</p>
          <ul className="mt-2 space-y-1">
            {(meta.decryptHealth.warnings || []).map((w, idx) => (
              <li key={`${w.provider || 'integration'}-${idx}`} className="text-xs text-dim font-mono">
                {String(w.provider || 'integration').toUpperCase()}: {w.field || 'secret'} ({w.code || 'warning'})
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-4">
        {!header ? mobileSectionPicker : null}
        <div className="hidden md:block">
          <SectionTabs
            tabs={integrationGroups}
            activeId={activeGroupId}
            onChange={selectGroup}
            ariaLabel="Integration sections"
            idBase="integration-sections"
          />
        </div>

        <IntegrationSectionPanel group={activeGroup} providerId={section} onProviderChange={setSectionWithSync}>
          <div className="space-y-4 min-w-0">
            <div className={['companion', 'mcp'].includes(section) ? 'hidden' : 'flex items-center justify-end gap-3 pb-1'}>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                <IntegrationSourceBadge source={activeSectionSource} cx={cx} />
                <StatusBadge status={activeSectionStatus} cx={cx} />
              </div>
            </div>
            {section === 'companion' && <BrowserCompanionPanel apiCall={apiCall} onToast={onToast} />}
            {section === 'mcp' && <McpIntegrationPanel />}
            {section === 'barcode' && (
              <>
                <LabeledField label="Preset" cx={cx}>
                  <select className="select" value={form.barcodePreset} onChange={(e) => applyBarcodePreset(e.target.value)}>
                    <option value="upcitemdb">UPCItemDB</option>
                    <option value="barcodelookup">BarcodeLookup</option>
                  </select>
                </LabeledField>
                <LabeledField label="API URL" cx={cx}>
                  <input
                    className="input"
                    value={form.barcodeApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, barcodeApiUrl: e.target.value }))}
                  />
                </LabeledField>
                <LabeledField label="API Key" cx={cx}>
                  <StoredCredentialInput
                    className="input font-mono"
                    saved={meta.barcodeApiKeySet}
                    willClear={form.clearBarcodeApiKey}
                    placeholder="Enter new key to update"
                    value={form.barcodeApiKey}
                    onChange={(e) => setForm((f) => ({ ...f, barcodeApiKey: e.target.value }))}
                  />
                </LabeledField>
                <CheckboxControl
                  id="clear-barcode-api-key"
                  checked={form.clearBarcodeApiKey}
                  onChange={(e) => setForm((f) => ({ ...f, clearBarcodeApiKey: e.target.checked }))}
                >
                  Clear saved key
                </CheckboxControl>
              </>
            )}

            {section === 'logs' && (
              <>
                <InlineFeatureFlagState
                  loading={featureFlagsLoading}
                  error={featureFlagsError}
                  readOnly={featureFlagsReadOnly}
                  feature={sectionFeature}
                />
                {sectionFeature && (
                  <IntegrationFeatureToggle
                    feature={sectionFeature}
                    disabled={featureFlagsReadOnly}
                    saving={savingFeatureKey === sectionFeature.key}
                    onToggle={toggleIntegrationFeature}
                  />
                )}
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-4 py-1">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-ink">Debug Mode</p>
                      <p className="mt-1 text-sm text-dim">Write extra backend logs while you diagnose export behavior.</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={form.logExportDebug ? true : false}
                      aria-label={`${form.logExportDebug ? 'Disable' : 'Enable'} debug mode`}
                      disabled={Boolean(logExportControl?.readOnly)}
                      onClick={() => setForm((f) => ({ ...f, logExportDebug: !f.logExportDebug }))}
                      className={[
                        'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-150',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/30 focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
                        form.logExportDebug ? 'border-gold/30 bg-gold/15' : 'border-edge bg-raised/80',
                        logExportControl?.readOnly ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-muted'
                      ].join(' ')}
                    >
                      <span
                        className={[
                          'inline-block h-5 w-5 rounded-full shadow-sm transition-transform duration-150',
                          form.logExportDebug ? 'translate-x-6 bg-gold' : 'translate-x-1 bg-dim'
                        ].join(' ')}
                      />
                    </button>
                  </div>
                  <div className="border-t border-edge pt-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-sm font-medium text-ink">Settings</p>
                      <p className="text-sm text-dim">{logControlSourceLabel}</p>
                    </div>
                    {logExportControl?.readOnly && (
                      <p className="text-sm text-warn">
                        External log endpoint settings are read-only in this environment (`LOG_EXPORT_SETTINGS_READ_ONLY=true`).
                      </p>
                    )}
                    <div className="grid gap-3 md:grid-cols-3">
                      <LabeledField label="Backend / Transport" cx={cx}>
                        <select
                          className="select"
                          name="log_export_backend"
                          autoComplete="off"
                          value={form.logExportBackend}
                          disabled={Boolean(logExportControl?.readOnly)}
                          onChange={(e) => setForm((f) => ({ ...f, logExportBackend: e.target.value }))}
                        >
                          {LOG_EXPORT_BACKEND_OPTIONS.map((option) => (
                            <option key={option.value || 'runtime-default'} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </LabeledField>
                      <LabeledField label="Collector Host" cx={cx}>
                        <input
                          className="input font-mono"
                          name="log_export_host"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="graylog"
                          value={form.logExportHost}
                          disabled={Boolean(logExportControl?.readOnly) || !form.logExportBackend}
                          onChange={(e) => setForm((f) => ({ ...f, logExportHost: e.target.value }))}
                        />
                      </LabeledField>
                      <LabeledField label="Collector Port" cx={cx}>
                        <input
                          className="input font-mono"
                          name="log_export_port"
                          autoComplete="off"
                          inputMode="numeric"
                          placeholder="12201"
                          value={form.logExportPort}
                          disabled={Boolean(logExportControl?.readOnly) || !form.logExportBackend}
                          onChange={(e) => setForm((f) => ({ ...f, logExportPort: e.target.value.replace(/[^\d]/g, '') }))}
                        />
                      </LabeledField>
                    </div>
                    <div className="grid gap-3 md:grid-cols-2">
                      <LabeledField label="Service Label" cx={cx}>
                        <input
                          className="input font-mono"
                          name="log_export_service"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="backend"
                          value={form.logExportService}
                          disabled={Boolean(logExportControl?.readOnly)}
                          onChange={(e) => setForm((f) => ({ ...f, logExportService: e.target.value }))}
                        />
                      </LabeledField>
                      <LabeledField label="Host Label" cx={cx}>
                        <input
                          className="input font-mono"
                          name="log_export_host_label"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="collectz-backend"
                          value={form.logExportHostLabel}
                          disabled={Boolean(logExportControl?.readOnly)}
                          onChange={(e) => setForm((f) => ({ ...f, logExportHostLabel: e.target.value }))}
                        />
                      </LabeledField>
                    </div>
                  </div>
                  <div className="border-t border-edge pt-4">
                    <DisclosureSection title="Last Validation" summary={logValidationSummary}>
                      {logLastValidation ? (
                        <>
                          <RuntimeKeyValueList
                            rows={[
                              {
                                label: 'Status',
                                value:
                                  logLastValidation.status === 'passed'
                                    ? 'Passed'
                                    : logLastValidation.status === 'warning'
                                      ? 'Warning'
                                      : 'Failed'
                              },
                              {
                                label: 'Validated endpoint',
                                value: `${logLastValidation.backend || 'off'} @ ${logLastValidation.host || 'n/a'}:${logLastValidation.port || 'n/a'}`,
                                mono: true
                              },
                              {
                                label: 'Validated at',
                                value: logLastValidation.validatedAt ? new Date(logLastValidation.validatedAt).toLocaleString() : 'Unknown'
                              }
                            ]}
                          />
                          <p className="text-sm text-dim">{logLastValidation.detail}</p>
                        </>
                      ) : (
                        <p className="text-sm text-dim">No validation has been recorded yet for this external log endpoint.</p>
                      )}
                    </DisclosureSection>
                  </div>
                  {logsRuntime && (
                    <div className="border-t border-edge pt-4">
                      <DisclosureSection title="Runtime Checks" summary={logsRuntimeSummary}>
                        <RuntimeKeyValueList
                          rows={[
                            {
                              label: 'State',
                              value:
                                logsRuntime.effectiveState === 'ready'
                                  ? 'Ready'
                                  : logsRuntime.effectiveState === 'attention'
                                    ? 'Needs attention'
                                    : 'Disabled'
                            },
                            {
                              label: 'Config source',
                              value:
                                logsRuntime.configSource === 'stored'
                                  ? 'Saved in Platform'
                                  : logsRuntime.configSource === 'env_override'
                                    ? 'Locked by runtime env'
                                    : 'Using runtime env defaults'
                            },
                            { label: 'Backend', value: logsRuntime.backend, mono: true },
                            { label: 'Collector', value: `${logsRuntime.host}:${logsRuntime.port}`, mono: true },
                            { label: 'Service', value: logsRuntime.service, mono: true },
                            { label: 'Host label', value: logsRuntime.hostLabel, mono: true },
                            { label: 'Debug mode', value: logsRuntime.debugEnabled ? 'On' : 'Off' }
                          ]}
                        />
                        {(logsRuntime.checks || []).length > 0 ? (
                          <ul className="divide-y divide-edge/60 rounded-md border border-edge/60 px-4">
                            {(logsRuntime.checks || []).map((check) => (
                              <RuntimeCheckRow key={`${check.level}-${check.title}`} check={check} />
                            ))}
                          </ul>
                        ) : (
                          <p className="text-sm text-dim">No active runtime warnings right now.</p>
                        )}
                      </DisclosureSection>
                    </div>
                  )}
                </div>
              </>
            )}

            {section === 'metrics' && (
              <>
                <InlineFeatureFlagState
                  loading={featureFlagsLoading}
                  error={featureFlagsError}
                  readOnly={featureFlagsReadOnly}
                  feature={sectionFeature}
                />
                {sectionFeature && (
                  <IntegrationFeatureToggle
                    feature={sectionFeature}
                    disabled={featureFlagsReadOnly}
                    saving={savingFeatureKey === sectionFeature.key}
                    onToggle={toggleIntegrationFeature}
                  />
                )}
                <div className="border-t border-edge pt-4 space-y-2">
                  <p className="text-sm font-medium text-ink">Available settings</p>
                  <ul className="space-y-2 text-sm text-dim">
                    <li>Enable or disable admin-facing Prometheus-style metrics export here.</li>
                    <li>
                      Metrics still require `DEBUG&gt;=1` at runtime, and `METRICS_SCRAPE_TOKEN` remains the optional infrastructure
                      credential for trusted scrapers.
                    </li>
                    <li>
                      This page now owns whether metrics export is active. Environment feature-flag overrides no longer supersede this
                      setting.
                    </li>
                  </ul>
                </div>
                {metricsRuntime && (
                  <div className="border-t border-edge pt-4 space-y-3">
                    <div>
                      <h3 className="text-sm font-medium text-ink">Runtime checks</h3>
                      <p className="mt-1 text-sm text-ghost">This reads from the running backend container, not just saved settings.</p>
                    </div>
                    <RuntimeKeyValueList
                      rows={[
                        {
                          label: 'State',
                          value:
                            metricsRuntime.effectiveState === 'ready'
                              ? 'Ready'
                              : metricsRuntime.effectiveState === 'attention'
                                ? 'Needs attention'
                                : 'Disabled'
                        },
                        { label: 'Endpoint', value: metricsRuntime.endpointPath, mono: true },
                        { label: 'DEBUG level', value: String(metricsRuntime.debugLevel), mono: true },
                        { label: 'Scrape token', value: metricsRuntime.scrapeTokenConfigured ? 'Configured' : 'Not configured' },
                        { label: 'Trust proxy', value: String(metricsRuntime.trustProxy ?? 'unknown'), mono: true }
                      ]}
                    />
                    <ul className="divide-y divide-edge/60 rounded-md border border-edge/60 px-4">
                      {(metricsRuntime.checks || []).map((check) => (
                        <RuntimeCheckRow key={`${check.level}-${check.title}`} check={check} />
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}

            {section === 'tmdb' && (
              <>
                <LabeledField label="API URL" cx={cx}>
                  <input
                    className="input"
                    value={form.tmdbApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, tmdbApiUrl: e.target.value }))}
                  />
                </LabeledField>
                <LabeledField label="API Key" cx={cx}>
                  <StoredCredentialInput
                    className="input font-mono"
                    saved={meta.tmdbApiKeySet}
                    willClear={form.clearTmdbApiKey}
                    placeholder="Enter new key to update"
                    value={form.tmdbApiKey}
                    onChange={(e) => setForm((f) => ({ ...f, tmdbApiKey: e.target.value }))}
                  />
                </LabeledField>
                <CheckboxControl
                  id="clear-tmdb-api-key"
                  checked={form.clearTmdbApiKey}
                  onChange={(e) => setForm((f) => ({ ...f, clearTmdbApiKey: e.target.checked }))}
                >
                  Clear saved key
                </CheckboxControl>
              </>
            )}

            {section === 'plex' && (
              <>
                <SectionTabs
                  tabs={PLEX_PANELS}
                  activeId={plexPanel}
                  onChange={setPlexPanel}
                  ariaLabel="Plex settings sections"
                  idBase="plex-settings-sections"
                />

                <SectionTabPanel activeId={plexPanel} tabKey="setup" idBase="plex-settings-sections" className="min-w-0 space-y-4">
                  <div className="grid gap-3 md:grid-cols-2">
                    <LabeledField label="Plex API URL" cx={cx}>
                      <input
                        className="input"
                        placeholder="https://plex-host:32400"
                        value={form.plexApiUrl}
                        onChange={(e) => setForm((f) => ({ ...f, plexApiUrl: e.target.value }))}
                      />
                    </LabeledField>
                    <LabeledField label="Library Section IDs" cx={cx}>
                      <input
                        className="input font-mono"
                        placeholder="1,2,5"
                        value={form.plexLibrarySections}
                        onChange={(e) => setForm((f) => ({ ...f, plexLibrarySections: e.target.value }))}
                      />
                    </LabeledField>
                  </div>
                  <div className="text-xs text-ghost">
                    Import will use section IDs:{' '}
                    <span className="font-mono text-dim">{plexSectionIds.length ? plexSectionIds.join(',') : '(none selected)'}</span>
                  </div>
                  {plexAvailableSections.length > 0 && (
                    <PlainSettingsSection title="Detected Plex libraries">
                      <div className="space-y-1.5">
                        {plexAvailableSections.map((sec) => (
                          <CheckboxControl
                            key={sec.id}
                            id={`plex-section-${sec.id}`}
                            checked={plexSectionIds.includes(String(sec.id))}
                            labelClassName="flex w-full"
                            onChange={() => togglePlexSection(String(sec.id))}
                          >
                            <span className="font-medium text-ink">{sec.title || `Section ${sec.id}`}</span>
                            <span className="text-ghost">({sec.type || 'unknown'})</span>
                            <span className="ml-auto font-mono text-xs text-ghost">#{sec.id}</span>
                          </CheckboxControl>
                        ))}
                      </div>
                    </PlainSettingsSection>
                  )}
                  <PlainSettingsSection title="Credentials">
                    <LabeledField label="Plex API Key" cx={cx}>
                      <StoredCredentialInput
                        className="input font-mono"
                        saved={meta.plexApiKeySet}
                        willClear={form.clearPlexApiKey}
                        placeholder="Enter new key to update"
                        value={form.plexApiKey}
                        onChange={(e) => setForm((f) => ({ ...f, plexApiKey: e.target.value }))}
                      />
                    </LabeledField>
                    <CheckboxControl
                      id="clear-plex-api-key"
                      checked={form.clearPlexApiKey}
                      onChange={(e) => setForm((f) => ({ ...f, clearPlexApiKey: e.target.checked }))}
                    >
                      Clear saved key
                    </CheckboxControl>
                  </PlainSettingsSection>
                </SectionTabPanel>

                <SectionTabPanel activeId={plexPanel} tabKey="sync" idBase="plex-settings-sections" className="min-w-0 space-y-4">
                  {allowImports && (
                    <PlainSettingsSection
                      title="Initial import"
                      actions={
                        <button
                          type="button"
                          onClick={runPlexImport}
                          disabled={importingPlex || plexSectionIds.length === 0}
                          className="btn-primary btn-sm"
                        >
                          {importingPlex ? <Spinner size={14} /> : 'Start import'}
                        </button>
                      }
                    >
                      <div className="space-y-3">
                        <div className="flex flex-wrap gap-2 text-xs">
                          <span className="badge badge-dim">
                            {plexImportPlan.count ? `${plexImportPlan.count} selected` : 'No libraries selected'}
                          </span>
                          {(plexImportPlan.mediaTypes.length ? plexImportPlan.mediaTypes : ['No media types']).map((type) => (
                            <span key={type} className="badge badge-dim">
                              {type}
                            </span>
                          ))}
                        </div>
                        {plexImportPlan.targetSections.length > 0 ? (
                          <div className="grid gap-2 sm:grid-cols-2">
                            {plexImportPlan.targetSections.map((sec) => (
                              <div key={sec.id} className="flex items-center gap-2 text-sm text-dim">
                                <span className="min-w-0 flex-1 truncate text-ink">{sec.title}</span>
                                <span className="font-mono text-xs text-ghost">#{sec.id}</span>
                                <span className="text-xs text-ghost">{sec.mediaType}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-sm text-ghost">Select Plex libraries in Setup before starting an import.</p>
                        )}
                        {plexImportPlan.unmatchedIds.length > 0 && (
                          <p className="text-xs text-ghost">
                            Saved section IDs not currently detected:{' '}
                            <span className="font-mono text-dim">{plexImportPlan.unmatchedIds.join(',')}</span>
                          </p>
                        )}
                      </div>
                    </PlainSettingsSection>
                  )}
                  <PlainSettingsSection title="Automatic sync">
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_10rem]">
                      <CheckboxControl
                        id="plex-reconciliation-sync-enabled"
                        checked={Boolean(form.plexReconciliationSyncEnabled)}
                        onChange={(event) => setForm((f) => ({ ...f, plexReconciliationSyncEnabled: event.target.checked }))}
                      >
                        Run scheduled Plex library sync
                      </CheckboxControl>
                      <LabeledField label="Every (min)" cx={cx}>
                        <input
                          className="input font-mono"
                          inputMode="numeric"
                          min="60"
                          value={form.plexReconciliationSyncIntervalMinutes}
                          onChange={(event) =>
                            setForm((f) => ({
                              ...f,
                              plexReconciliationSyncIntervalMinutes: event.target.value.replace(/[^\d]/g, '').slice(0, 5)
                            }))
                          }
                        />
                      </LabeledField>
                      <LabeledField label="Default Limit" cx={cx}>
                        <input
                          className="input font-mono"
                          inputMode="numeric"
                          placeholder="All"
                          value={form.plexReconciliationSyncLimit}
                          onChange={(event) =>
                            setForm((f) => ({ ...f, plexReconciliationSyncLimit: event.target.value.replace(/[^\d]/g, '').slice(0, 5) }))
                          }
                        />
                      </LabeledField>
                    </div>
                    {plexReconciliationScheduler?.runtime?.source && (
                      <p className="text-xs text-ghost">
                        Source: <span className="font-mono text-dim">{plexReconciliationScheduler.runtime.source}</span>
                      </p>
                    )}
                    {workspaceJobReadbackAvailable ? (
                      <DurableJobStatusPanel
                        apiCall={apiCall}
                        endpointBase={endpointBase}
                        provider="plex"
                        jobType="plex_reconciliation_sync"
                        cadence={plexSyncCadence}
                        onToast={onToast}
                        Spinner={Spinner}
                        title="Plex reconciliation activity"
                      />
                    ) : null}
                  </PlainSettingsSection>
                  <PlainSettingsSection title="Explicit writeback">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <CheckboxControl
                        id="plex-rating-writeback-enabled"
                        checked={Boolean(form.plexRatingWritebackEnabled)}
                        onChange={(event) => setForm((f) => ({ ...f, plexRatingWritebackEnabled: event.target.checked }))}
                      >
                        Allow rating writeback to Plex
                      </CheckboxControl>
                      <CheckboxControl
                        id="plex-watch-state-writeback-enabled"
                        checked={Boolean(form.plexWatchStateWritebackEnabled)}
                        onChange={(event) => setForm((f) => ({ ...f, plexWatchStateWritebackEnabled: event.target.checked }))}
                      >
                        Allow watched-state writeback to Plex
                      </CheckboxControl>
                    </div>
                  </PlainSettingsSection>
                  <PlainSettingsSection
                    title="Plex readback refresh"
                    actions={
                      <button
                        type="button"
                        onClick={runPlexReadbackRefresh}
                        disabled={testLoading === 'plex-readback-refresh'}
                        className="btn-secondary btn-sm"
                      >
                        {testLoading === 'plex-readback-refresh' ? <Spinner size={14} /> : 'Refresh readback'}
                      </button>
                    }
                  >
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_10rem]">
                      <CheckboxControl
                        id="plex-readback-refresh-enabled"
                        checked={Boolean(form.plexReadbackRefreshEnabled)}
                        onChange={(event) => setForm((f) => ({ ...f, plexReadbackRefreshEnabled: event.target.checked }))}
                      >
                        Run scheduled readback refresh
                      </CheckboxControl>
                      <LabeledField label="Every (min)" cx={cx}>
                        <input
                          className="input font-mono"
                          inputMode="numeric"
                          min="15"
                          value={form.plexReadbackRefreshIntervalMinutes}
                          onChange={(event) =>
                            setForm((f) => ({
                              ...f,
                              plexReadbackRefreshIntervalMinutes: event.target.value.replace(/[^\d]/g, '').slice(0, 5)
                            }))
                          }
                        />
                      </LabeledField>
                      <LabeledField label="Max items" cx={cx}>
                        <input
                          className="input font-mono"
                          inputMode="numeric"
                          min="1"
                          value={form.plexReadbackRefreshMaxItems}
                          onChange={(event) =>
                            setForm((f) => ({ ...f, plexReadbackRefreshMaxItems: event.target.value.replace(/[^\d]/g, '').slice(0, 3) }))
                          }
                        />
                      </LabeledField>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs text-ghost">
                      <span>
                        Automatic:{' '}
                        <span className="font-mono text-dim">
                          {plexReadbackRefreshScheduler?.runtime?.enabled
                            ? `on/${plexReadbackRefreshScheduler.runtime.intervalMinutes}m`
                            : 'off'}
                        </span>
                      </span>
                      {plexReadbackRefreshScheduler?.runtime?.source && (
                        <span>
                          Source: <span className="font-mono text-dim">{plexReadbackRefreshScheduler.runtime.source}</span>
                        </span>
                      )}
                      {plexReadbackRefreshScheduler?.state?.lastFinishedAt && (
                        <span>Last auto: {new Date(plexReadbackRefreshScheduler.state.lastFinishedAt).toLocaleString()}</span>
                      )}
                      {plexReadbackRefreshScheduler?.state?.lastReadEntries ? (
                        <span>Watched rows: {Number(plexReadbackRefreshScheduler.state.lastReadEntries || 0)}</span>
                      ) : null}
                      {plexReadbackRefreshScheduler?.state?.lastRatingReadEntries ? (
                        <span>Rating rows: {Number(plexReadbackRefreshScheduler.state.lastRatingReadEntries || 0)}</span>
                      ) : null}
                      {plexReadbackRefreshResult ? (
                        <span>
                          Last manual: watched{' '}
                          {Number(plexReadbackRefreshResult.mediaMetadataUpdated || 0) +
                            Number(plexReadbackRefreshResult.seasonsCreated || 0) +
                            Number(plexReadbackRefreshResult.seasonsUpdated || 0)}
                          , ratings {Number(plexReadbackRefreshResult.ratingsUpdated || 0)}
                        </span>
                      ) : null}
                    </div>
                  </PlainSettingsSection>
                  <PlainSettingsSection
                    title="Plex library sync"
                    detail="Manual and scheduled sync create safe missing rows, update strong matches, and leave ambiguous rows in conflict review. Plex writeback stays manual."
                    actions={
                      <>
                        <button
                          type="button"
                          onClick={runPlexReconciliationPreview}
                          disabled={
                            testLoading === 'plex-reconciliation-preview' ||
                            testLoading === 'plex-reconciliation-job' ||
                            testLoading === 'plex-reconciliation-sync'
                          }
                          className="btn-secondary btn-sm"
                        >
                          {testLoading === 'plex-reconciliation-preview' ? <Spinner size={14} /> : 'Check now'}
                        </button>
                        <button
                          type="button"
                          onClick={runPlexReconciliationSyncJob}
                          disabled={
                            testLoading === 'plex-reconciliation-preview' ||
                            testLoading === 'plex-reconciliation-job' ||
                            testLoading === 'plex-reconciliation-sync'
                          }
                          className="btn-primary btn-sm"
                        >
                          {testLoading === 'plex-reconciliation-sync' ? <Spinner size={14} /> : 'Sync Plex Library'}
                        </button>
                        <button
                          type="button"
                          onClick={runPlexReconciliationPreviewJob}
                          disabled={
                            testLoading === 'plex-reconciliation-preview' ||
                            testLoading === 'plex-reconciliation-job' ||
                            testLoading === 'plex-reconciliation-sync'
                          }
                          className="btn-secondary btn-sm"
                        >
                          {testLoading === 'plex-reconciliation-job' ? <Spinner size={14} /> : 'Queue check'}
                        </button>
                      </>
                    }
                  >
                    <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
                      <LabeledField label="Scan Limit" cx={cx}>
                        <input
                          className="input font-mono"
                          inputMode="numeric"
                          placeholder="All"
                          value={plexReconciliationLimit}
                          onChange={(event) => setPlexReconciliationLimit(event.target.value.replace(/[^\d]/g, '').slice(0, 5))}
                        />
                      </LabeledField>
                      <div className="flex flex-wrap items-end gap-2 pb-1 text-xs text-ghost">
                        <span>
                          Sections:{' '}
                          <span className="font-mono text-dim">{plexSectionIds.length ? plexSectionIds.join(',') : 'saved defaults'}</span>
                        </span>
                        <span>
                          Automatic:{' '}
                          <span className="font-mono text-dim">
                            {plexReconciliationScheduler?.runtime?.enabled
                              ? `on/${plexReconciliationScheduler.runtime.intervalMinutes}m`
                              : 'off'}
                          </span>
                        </span>
                        {plexReconciliationScheduler?.state?.lastFinishedAt && (
                          <span>Last auto: {new Date(plexReconciliationScheduler.state.lastFinishedAt).toLocaleString()}</span>
                        )}
                        {plexReconciliationJob?.id && (
                          <span>
                            Job #{plexReconciliationJob.id}: {plexReconciliationJob.status}
                          </span>
                        )}
                      </div>
                    </div>
                    <PlexReconciliationReadback result={plexReconciliationResult} />
                    <PlexConflictReviewQueue
                      reviews={plexConflictReviews}
                      totalCount={plexConflictReviewTotalCount}
                      matchFilters={plexConflictReviewMatchFilters}
                      loading={testLoading}
                      statusFilter={plexConflictStatusFilter}
                      matchFilter={plexConflictMatchFilter}
                      onStatusFilterChange={(next) => {
                        setPlexConflictStatusFilter(next);
                        setPlexConflictMatchFilter('all');
                      }}
                      onMatchFilterChange={setPlexConflictMatchFilter}
                      onResolve={resolvePlexConflictReview}
                    />
                  </PlainSettingsSection>
                </SectionTabPanel>

                <SectionTabPanel activeId={plexPanel} tabKey="webhook" idBase="plex-settings-sections" className="min-w-0 space-y-4">
                  <PlainSettingsSection
                    title="Webhook receiver"
                    detail={
                      plexWebhookReceiver.enabled
                        ? `Enabled${plexWebhookReceiver.lastReceivedAt ? ` · last received ${new Date(plexWebhookReceiver.lastReceivedAt).toLocaleString()}` : ''}`
                        : 'No active receiver URL'
                    }
                    actions={
                      <>
                        <button
                          type="button"
                          onClick={generatePlexWebhookReceiverToken}
                          disabled={testLoading === 'plex-webhook-receiver-token'}
                          className="btn-secondary btn-sm"
                        >
                          {testLoading === 'plex-webhook-receiver-token' ? (
                            <Spinner size={14} />
                          ) : plexWebhookReceiver.enabled ? (
                            'Regenerate'
                          ) : (
                            'Generate'
                          )}
                        </button>
                        {plexWebhookReceiver.enabled && (
                          <button
                            type="button"
                            onClick={revokePlexWebhookReceiverToken}
                            disabled={testLoading === 'plex-webhook-receiver-token'}
                            className="btn-secondary btn-sm"
                          >
                            Revoke
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={validatePlexWebhookReceiver}
                          disabled={testLoading === 'plex-webhook-receiver-validate'}
                          className="btn-secondary btn-sm"
                        >
                          {testLoading === 'plex-webhook-receiver-validate' ? <Spinner size={14} /> : 'Check setup'}
                        </button>
                      </>
                    }
                  >
                    <div className="grid gap-2 text-xs text-ghost sm:grid-cols-2">
                      <span>
                        Mode:{' '}
                        {plexWebhookReceiver.processingMode === 'contract_only'
                          ? 'Contract only'
                          : plexWebhookReceiver.processingMode || 'Read-only'}
                      </span>
                      <span>Last event: {plexWebhookReceiver.lastEvent || 'None yet'}</span>
                      <span>Last delivery: {plexWebhookReceiver.delivery?.status || 'None yet'}</span>
                      <span>
                        Delivery time:{' '}
                        {plexWebhookReceiver.delivery?.lastAttemptAt
                          ? new Date(plexWebhookReceiver.delivery.lastAttemptAt).toLocaleString()
                          : 'Never'}
                      </span>
                      <span>Validation: {plexWebhookReceiver.validation?.status || 'Not checked'}</span>
                      <span>
                        Checked:{' '}
                        {plexWebhookReceiver.validation?.validatedAt
                          ? new Date(plexWebhookReceiver.validation.validatedAt).toLocaleString()
                          : 'Never'}
                      </span>
                      {plexWebhookReceiver.enabled && (
                        <>
                          <span>Token fingerprint: {plexWebhookReceiver.tokenFingerprint || 'Unavailable'}</span>
                          <span>
                            Rotated:{' '}
                            {plexWebhookReceiver.lastRotatedAt ? new Date(plexWebhookReceiver.lastRotatedAt).toLocaleString() : 'Never'}
                          </span>
                        </>
                      )}
                    </div>
                    {plexWebhookReceiverLink ? (
                      <input
                        className="input font-mono text-xs"
                        readOnly
                        value={plexWebhookReceiverLink}
                        onFocus={(event) => event.target.select()}
                      />
                    ) : plexWebhookReceiver.enabled && (plexWebhookReceiver.receiverUrlMasked || plexWebhookReceiver.receiverPathMasked) ? (
                      <StoredCredentialInput aria-label="Saved Plex webhook receiver" saved value="" readOnly />
                    ) : (
                      <input
                        className="input font-mono text-xs"
                        readOnly
                        value={plexWebhookReceiver.receiverUrlTemplate || plexWebhookReceiver.receiverPath || '/api/plex/webhooks/[token]'}
                        onFocus={(event) => event.target.select()}
                      />
                    )}
                    <p className="text-xs text-ghost">
                      {plexWebhookReceiver.enabled && !plexWebhookReceiverLink
                        ? 'Existing receiver shown with a masked token. Regenerate if Plex needs the full URL again.'
                        : 'Accepts Plex multipart webhooks for newly added media, watched state, and ratings. Actionable events are queued and verified against Plex before CollectZ applies them.'}
                    </p>
                    {plexWebhookReceiver.delivery?.status === 'rejected' && plexWebhookReceiver.delivery?.detail && (
                      <p className="text-xs text-danger">Last delivery rejected: {plexWebhookReceiver.delivery.detail}</p>
                    )}
                  </PlainSettingsSection>
                </SectionTabPanel>

                <SectionTabPanel activeId={plexPanel} tabKey="advanced" idBase="plex-settings-sections" className="min-w-0 space-y-4">
                  {plexProviders.length > 0 && (
                    <PlainSettingsSection title="Detected Plex providers">
                      <div className="divide-y divide-edge/60 border-y border-edge/60">
                        {plexProviders.map((provider) => (
                          <div key={`${provider.key || provider.title}-${provider.type || 'provider'}`} className="py-2">
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                              <span className="font-medium text-ink">{provider.title || provider.key || 'Plex provider'}</span>
                              {provider.type && <span className="text-xs text-ghost">{provider.type}</span>}
                              {provider.protocol && <span className="text-xs text-ghost">{provider.protocol}</span>}
                            </div>
                            <div className="mt-1 font-mono text-xs text-ghost">{provider.key || provider.identifier || 'no key'}</div>
                            {Array.isArray(provider.featureKeys) && provider.featureKeys.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {provider.featureKeys.map((feature) => (
                                  <span key={feature} className="rounded border border-edge/70 px-1.5 py-0.5 text-[11px] text-dim">
                                    {feature}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </PlainSettingsSection>
                  )}
                  {plexNowPlayingChecked && (
                    <PlainSettingsSection title="Active Plex sessions">
                      {plexNowPlayingSessions.length === 0 ? (
                        <p className="text-sm text-dim">No active Plex sessions.</p>
                      ) : (
                        <div className="divide-y divide-edge/60 border-y border-edge/60">
                          {plexNowPlayingSessions.map((session) => {
                            const key = session.sessionKey || session.ratingKey || `${session.title}-${session.player?.title || 'player'}`;
                            const progress = Number.isFinite(Number(session.progressPercent)) ? Number(session.progressPercent) : null;
                            const playerBits = [session.player?.state, session.player?.platform, session.player?.title].filter(Boolean);
                            return (
                              <div key={key} className="py-2">
                                <div className="flex flex-wrap items-center gap-2 text-sm">
                                  <span className="font-medium text-ink">{session.title || 'Unknown title'}</span>
                                  {session.type && <span className="text-xs text-ghost">{session.type}</span>}
                                  {progress !== null && <span className="text-xs text-ghost">{progress}%</span>}
                                </div>
                                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ghost">
                                  {session.grandparentTitle && <span>{session.grandparentTitle}</span>}
                                  {session.user?.title && <span>{session.user.title}</span>}
                                  {playerBits.length > 0 && <span>{playerBits.join(' · ')}</span>}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </PlainSettingsSection>
                  )}
                  <PlainSettingsSection
                    title="Now Playing display link"
                    detail={
                      plexDisplayToken.enabled
                        ? `Enabled${plexDisplayToken.lastUsedAt ? ` · last used ${new Date(plexDisplayToken.lastUsedAt).toLocaleString()}` : ''}`
                        : 'No active display link'
                    }
                    actions={
                      <>
                        <button
                          type="button"
                          onClick={generatePlexDisplayToken}
                          disabled={testLoading === 'plex-display-token'}
                          className="btn-secondary btn-sm"
                        >
                          {testLoading === 'plex-display-token' ? (
                            <Spinner size={14} />
                          ) : plexDisplayToken.enabled ? (
                            'Regenerate'
                          ) : (
                            'Generate'
                          )}
                        </button>
                        {plexDisplayToken.enabled && (
                          <button
                            type="button"
                            onClick={revokePlexDisplayToken}
                            disabled={testLoading === 'plex-display-token'}
                            className="btn-secondary btn-sm"
                          >
                            Revoke
                          </button>
                        )}
                      </>
                    }
                  >
                    {plexDisplayLink && (
                      <input
                        className="input font-mono text-xs"
                        readOnly
                        value={plexDisplayLink}
                        onFocus={(event) => event.target.select()}
                      />
                    )}
                  </PlainSettingsSection>
                  <PlainSettingsSection
                    title="Now Playing display preferences"
                    detail="Controls what the admin view and display link show on the passive Plex screen."
                    actions={
                      <button
                        type="button"
                        onClick={savePlexDisplayPreferences}
                        disabled={savingPlexDisplayPreferences}
                        className="btn-secondary btn-sm"
                      >
                        {savingPlexDisplayPreferences ? <Spinner size={14} /> : 'Save display'}
                      </button>
                    }
                  >
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {[
                        ['showPoster', 'Poster'],
                        ['showBackdrop', 'Backdrop'],
                        ['showContext', 'Series / context'],
                        ['showPlayer', 'Player'],
                        ['showProgress', 'Progress'],
                        ['showUpdatedAt', 'Refresh time'],
                        ['showPausedSessions', 'Paused sessions'],
                        ['showSessionList', 'Other sessions']
                      ].map(([key, label]) => (
                        <CheckboxControl
                          key={key}
                          id={`plex-display-${key}`}
                          checked={Boolean(plexDisplayPreferences[key])}
                          onChange={(event) => updatePlexDisplayPreference(key, event.target.checked)}
                        >
                          {label}
                        </CheckboxControl>
                      ))}
                    </div>
                    <LabeledField label="Text Scale" cx={cx}>
                      <select
                        className="select"
                        value={plexDisplayPreferences.textScale || 'standard'}
                        onChange={(event) => updatePlexDisplayPreference('textScale', event.target.value)}
                      >
                        <option value="compact">Compact</option>
                        <option value="standard">Standard</option>
                        <option value="large">Large</option>
                      </select>
                    </LabeledField>
                    <LabeledField label="Display Layout" cx={cx}>
                      <select
                        className="select"
                        value={plexDisplayPreferences.layoutMode || 'standard'}
                        onChange={(event) => updatePlexDisplayPreference('layoutMode', event.target.value)}
                      >
                        <option value="standard">Standard</option>
                        <option value="poster_only">Vertical poster only</option>
                      </select>
                    </LabeledField>
                  </PlainSettingsSection>
                </SectionTabPanel>
              </>
            )}

            {section === 'books' && (
              <>
                <LabeledField label="Google Books API URL" cx={cx}>
                  <input
                    className="input"
                    value={form.booksApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, booksApiUrl: e.target.value }))}
                  />
                </LabeledField>
                <LabeledField label="Google Books API Key" cx={cx}>
                  <StoredCredentialInput
                    className="input font-mono"
                    saved={meta.booksApiKeySet}
                    willClear={form.clearBooksApiKey}
                    placeholder="Enter new key to update"
                    value={form.booksApiKey}
                    onChange={(e) => setForm((f) => ({ ...f, booksApiKey: e.target.value }))}
                  />
                </LabeledField>
                <CheckboxControl
                  id="clear-books-api-key"
                  checked={form.clearBooksApiKey}
                  onChange={(e) => setForm((f) => ({ ...f, clearBooksApiKey: e.target.checked }))}
                >
                  Clear saved key
                </CheckboxControl>
              </>
            )}

            {section === 'audio' && (
              <>
                <LabeledField label="Audio API URL" cx={cx}>
                  <input
                    className="input"
                    value={form.audioApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, audioApiUrl: e.target.value }))}
                  />
                </LabeledField>
                <LabeledField label="Discogs Token" cx={cx}>
                  <StoredCredentialInput
                    className="input font-mono"
                    saved={meta.audioApiKeySet}
                    willClear={form.clearAudioApiKey}
                    placeholder="Enter new key to update"
                    value={form.audioApiKey}
                    onChange={(e) => setForm((f) => ({ ...f, audioApiKey: e.target.value }))}
                  />
                </LabeledField>
                <CheckboxControl
                  id="clear-audio-api-key"
                  checked={form.clearAudioApiKey}
                  onChange={(e) => setForm((f) => ({ ...f, clearAudioApiKey: e.target.checked }))}
                >
                  Clear saved key
                </CheckboxControl>
              </>
            )}

            {section === 'games' && (
              <>
                <LabeledField label="Games API URL" cx={cx}>
                  <input
                    className="input"
                    value={form.gamesApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, gamesApiUrl: e.target.value }))}
                  />
                </LabeledField>
                <LabeledField label="Games Client ID (IGDB)" cx={cx}>
                  <StoredCredentialInput
                    saved={meta.gamesClientIdSet}
                    willClear={form.clearGamesClientId}
                    onClearChange={(checked) => setForm((current) => ({ ...current, clearGamesClientId: checked }))}
                    className="input"
                    value={form.gamesClientId}
                    onChange={(e) => setForm((f) => ({ ...f, gamesClientId: e.target.value }))}
                  />
                </LabeledField>
                <div className="grid gap-3 md:grid-cols-2">
                  <LabeledField label="Games Client Secret (IGDB)" cx={cx}>
                    <StoredCredentialInput
                      className="input font-mono"
                      saved={meta.gamesClientSecretSet}
                      willClear={form.clearGamesClientSecret}
                      placeholder="Enter client secret to update"
                      value={form.gamesClientSecret}
                      onChange={(e) => setForm((f) => ({ ...f, gamesClientSecret: e.target.value }))}
                    />
                  </LabeledField>
                  <LabeledField label="Games API Key" cx={cx}>
                    <StoredCredentialInput
                      className="input font-mono"
                      saved={meta.gamesApiKeySet}
                      willClear={form.clearGamesApiKey}
                      placeholder="Enter new key to update"
                      value={form.gamesApiKey}
                      onChange={(e) => setForm((f) => ({ ...f, gamesApiKey: e.target.value }))}
                    />
                  </LabeledField>
                </div>
              </>
            )}

            {section === 'vision' && (
              <>
                <div className="flex items-start justify-between gap-4 py-1">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">Enable workspace OCR</p>
                    <p className="mt-1 text-sm text-dim">
                      OCR runs only with this workspace&apos;s provider settings. Credentials are never inherited from the installation or
                      another workspace.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(form.visionEnabled)}
                    aria-label={`${form.visionEnabled ? 'Disable' : 'Enable'} workspace OCR`}
                    onClick={() => setForm((f) => ({ ...f, visionEnabled: !f.visionEnabled }))}
                    className={[
                      'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-150',
                      form.visionEnabled ? 'border-gold/30 bg-gold/15' : 'border-edge bg-raised/80'
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'inline-block h-5 w-5 rounded-full shadow-sm transition-transform duration-150',
                        form.visionEnabled ? 'translate-x-6 bg-gold' : 'translate-x-1 bg-dim'
                      ].join(' ')}
                    />
                  </button>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <LabeledField label="Provider preset" cx={cx}>
                    <select
                      className="select"
                      value={form.visionPreset}
                      onChange={(e) => setForm((f) => ({ ...f, visionPreset: e.target.value, visionProvider: e.target.value }))}
                    >
                      <option value="ocrspace">OCR.Space</option>
                    </select>
                  </LabeledField>
                  <LabeledField label="API key header" cx={cx}>
                    <input
                      className="input font-mono"
                      value={form.visionApiKeyHeader}
                      onChange={(e) => setForm((f) => ({ ...f, visionApiKeyHeader: e.target.value }))}
                    />
                  </LabeledField>
                </div>
                <LabeledField label="OCR API URL" cx={cx}>
                  <input
                    className="input"
                    value={form.visionApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, visionApiUrl: e.target.value }))}
                  />
                </LabeledField>
                <LabeledField label="OCR API Key" cx={cx}>
                  <StoredCredentialInput
                    className="input font-mono"
                    saved={meta.visionApiKeySet}
                    willClear={form.clearVisionApiKey}
                    placeholder="Enter new key to update"
                    value={form.visionApiKey}
                    onChange={(e) => setForm((f) => ({ ...f, visionApiKey: e.target.value }))}
                  />
                </LabeledField>
                <CheckboxControl
                  id="clear-vision-api-key"
                  checked={form.clearVisionApiKey}
                  onChange={(e) => setForm((f) => ({ ...f, clearVisionApiKey: e.target.checked }))}
                >
                  Clear saved key
                </CheckboxControl>
              </>
            )}

            {section === 'pricecharting' && (
              <>
                <div className="flex items-start justify-between gap-4 py-1">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">Enable PriceCharting</p>
                    <p className="mt-1 text-sm text-dim">
                      Optional workspace-owned valuation. Requests stay queued, serialized, and identifier-first.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(form.priceChartingEnabled)}
                    aria-label={`${form.priceChartingEnabled ? 'Disable' : 'Enable'} PriceCharting`}
                    onClick={() => setForm((f) => ({ ...f, priceChartingEnabled: !f.priceChartingEnabled }))}
                    className={[
                      'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-150',
                      form.priceChartingEnabled ? 'border-gold/30 bg-gold/15' : 'border-edge bg-raised/80'
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'inline-block h-5 w-5 rounded-full shadow-sm transition-transform duration-150',
                        form.priceChartingEnabled ? 'translate-x-6 bg-gold' : 'translate-x-1 bg-dim'
                      ].join(' ')}
                    />
                  </button>
                </div>
                <LabeledField label="PriceCharting API URL" cx={cx}>
                  <input
                    className="input"
                    value={form.priceChartingApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, priceChartingApiUrl: e.target.value }))}
                  />
                </LabeledField>
                <div className="grid gap-3 md:grid-cols-2">
                  <LabeledField label="API Key" cx={cx}>
                    <StoredCredentialInput
                      className="input font-mono"
                      saved={meta.priceChartingApiKeySet}
                      willClear={form.clearPriceChartingApiKey}
                      placeholder="Enter new key to update"
                      value={form.priceChartingApiKey}
                      onChange={(e) => setForm((f) => ({ ...f, priceChartingApiKey: e.target.value }))}
                    />
                  </LabeledField>
                  <LabeledField label="Rate Limit Interval (ms)" cx={cx}>
                    <input
                      className="input font-mono"
                      inputMode="numeric"
                      value={form.priceChartingRateLimitMs}
                      onChange={(e) => setForm((f) => ({ ...f, priceChartingRateLimitMs: e.target.value.replace(/[^\d]/g, '') }))}
                    />
                  </LabeledField>
                </div>
                <CheckboxControl
                  id="clear-pricecharting-api-key"
                  checked={form.clearPriceChartingApiKey}
                  onChange={(e) => setForm((f) => ({ ...f, clearPriceChartingApiKey: e.target.checked }))}
                >
                  Clear saved key
                </CheckboxControl>
                <div className="rounded-xl border border-edge bg-raised/60 px-4 py-3 text-sm text-dim">
                  Automated tests stay on fixtures in this milestone. The live provider should only be smoke-tested manually after the
                  queued execution slice is in place.
                </div>
              </>
            )}

            {section === 'ebay' && (
              <>
                <div className="flex items-start justify-between gap-4 py-1">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">Enable eBay Browse</p>
                    <p className="mt-1 text-sm text-dim">
                      Use eBay Browse as a live-market fallback signal once valuation execution is enabled.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(form.eBayBrowseEnabled)}
                    aria-label={`${form.eBayBrowseEnabled ? 'Disable' : 'Enable'} eBay Browse`}
                    onClick={() => setForm((f) => ({ ...f, eBayBrowseEnabled: !f.eBayBrowseEnabled }))}
                    className={[
                      'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-150',
                      form.eBayBrowseEnabled ? 'border-gold/30 bg-gold/15' : 'border-edge bg-raised/80'
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'inline-block h-5 w-5 rounded-full shadow-sm transition-transform duration-150',
                        form.eBayBrowseEnabled ? 'translate-x-6 bg-gold' : 'translate-x-1 bg-dim'
                      ].join(' ')}
                    />
                  </button>
                </div>
                <LabeledField label="eBay Browse API URL" cx={cx}>
                  <input
                    className="input"
                    value={form.eBayBrowseApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, eBayBrowseApiUrl: e.target.value }))}
                  />
                </LabeledField>
                <div className="grid gap-3 md:grid-cols-2">
                  <LabeledField label="Client ID" cx={cx}>
                    <StoredCredentialInput
                      saved={meta.eBayBrowseClientIdSet}
                      willClear={form.clearEBayBrowseClientId}
                      onClearChange={(checked) => setForm((current) => ({ ...current, clearEBayBrowseClientId: checked }))}
                      className="input"
                      value={form.eBayBrowseClientId}
                      onChange={(e) => setForm((f) => ({ ...f, eBayBrowseClientId: e.target.value }))}
                    />
                  </LabeledField>
                  <LabeledField label="Marketplace ID" cx={cx}>
                    <input
                      className="input font-mono"
                      value={form.eBayBrowseMarketplaceId}
                      onChange={(e) => setForm((f) => ({ ...f, eBayBrowseMarketplaceId: e.target.value }))}
                    />
                  </LabeledField>
                </div>
                <LabeledField label="Client Secret" cx={cx}>
                  <StoredCredentialInput
                    className="input font-mono"
                    saved={meta.eBayBrowseClientSecretSet}
                    willClear={form.clearEBayBrowseClientSecret}
                    placeholder="Enter new client secret to update"
                    value={form.eBayBrowseClientSecret}
                    onChange={(e) => setForm((f) => ({ ...f, eBayBrowseClientSecret: e.target.value }))}
                  />
                </LabeledField>
                <CheckboxControl
                  id="clear-ebay-browse-client-secret"
                  checked={form.clearEBayBrowseClientSecret}
                  onChange={(e) => setForm((f) => ({ ...f, clearEBayBrowseClientSecret: e.target.checked }))}
                >
                  Clear saved client secret
                </CheckboxControl>
              </>
            )}

            {section === 'comics' && (
              <>
                <LabeledField label="Preset" cx={cx}>
                  <select className="select" value={form.comicsPreset} onChange={(e) => applyComicsPreset(e.target.value)}>
                    <option value="metron">Metron (Basic Auth)</option>
                    <option value="gcd">GCD</option>
                    <option value="comicvine">ComicVine</option>
                  </select>
                </LabeledField>
                <LabeledField label={form.comicsPreset === 'metron' ? 'Metron API URL' : 'Comics API URL'} cx={cx}>
                  <input
                    className="input"
                    value={form.comicsApiUrl}
                    onChange={(e) => setForm((f) => ({ ...f, comicsApiUrl: e.target.value }))}
                  />
                </LabeledField>
                {form.comicsPreset === 'metron' ? (
                  <div className="grid grid-cols-2 gap-3">
                    <LabeledField label="Metron Username" cx={cx}>
                      <StoredCredentialInput
                        saved={meta.comicsUsernameSet}
                        willClear={form.clearComicsUsername}
                        onClearChange={(checked) => setForm((current) => ({ ...current, clearComicsUsername: checked }))}
                        className="input"
                        value={form.comicsUsername}
                        onChange={(e) => setForm((f) => ({ ...f, comicsUsername: e.target.value }))}
                      />
                    </LabeledField>
                    <LabeledField label="Metron Password" cx={cx}>
                      <StoredCredentialInput
                        className="input font-mono"
                        saved={meta.comicsApiKeySet}
                        willClear={form.clearComicsApiKey}
                        placeholder="Enter Metron password"
                        value={form.comicsApiKey}
                        onChange={(e) => setForm((f) => ({ ...f, comicsApiKey: e.target.value }))}
                      />
                    </LabeledField>
                  </div>
                ) : (
                  <>
                    <LabeledField label="Username (optional)" cx={cx}>
                      <StoredCredentialInput
                        saved={meta.comicsUsernameSet}
                        willClear={form.clearComicsUsername}
                        onClearChange={(checked) => setForm((current) => ({ ...current, clearComicsUsername: checked }))}
                        className="input"
                        value={form.comicsUsername}
                        onChange={(e) => setForm((f) => ({ ...f, comicsUsername: e.target.value }))}
                      />
                    </LabeledField>
                    <LabeledField label="Comics API Key" cx={cx}>
                      <StoredCredentialInput
                        className="input font-mono"
                        saved={meta.comicsApiKeySet}
                        willClear={form.clearComicsApiKey}
                        placeholder="Enter new key to update"
                        value={form.comicsApiKey}
                        onChange={(e) => setForm((f) => ({ ...f, comicsApiKey: e.target.value }))}
                      />
                    </LabeledField>
                  </>
                )}
                <CheckboxControl
                  id="clear-comics-api-key"
                  checked={form.clearComicsApiKey}
                  onChange={(e) => setForm((f) => ({ ...f, clearComicsApiKey: e.target.checked }))}
                >
                  {form.comicsPreset === 'metron' ? 'Clear saved password' : 'Clear saved key'}
                </CheckboxControl>
              </>
            )}

            {section === 'cwa' && (
              <>
                <LabeledField label="OPDS Feed URL" cx={cx}>
                  <input
                    className="input"
                    placeholder="https://cwa-host/opds/books"
                    value={form.cwaOpdsUrl}
                    onChange={(e) => setForm((f) => ({ ...f, cwaOpdsUrl: e.target.value }))}
                  />
                </LabeledField>
                <p className="text-xs text-ghost">
                  Deep links use the OPDS feed host automatically, so there is no separate base URL to maintain here.
                </p>
                <div className="grid gap-3 md:grid-cols-2">
                  <LabeledField label="Username" cx={cx}>
                    <StoredCredentialInput
                      saved={meta.cwaUsernameSet}
                      willClear={form.clearCwaUsername}
                      onClearChange={(checked) => setForm((current) => ({ ...current, clearCwaUsername: checked }))}
                      className="input"
                      value={form.cwaUsername}
                      onChange={(e) => setForm((f) => ({ ...f, cwaUsername: e.target.value }))}
                    />
                  </LabeledField>
                  <LabeledField label="Password" cx={cx}>
                    <StoredCredentialInput
                      className="input font-mono"
                      saved={meta.cwaPasswordSet}
                      willClear={form.clearCwaPassword}
                      placeholder="Enter password to update"
                      value={form.cwaPassword}
                      onChange={(e) => setForm((f) => ({ ...f, cwaPassword: e.target.value }))}
                    />
                  </LabeledField>
                </div>
                <CheckboxControl
                  id="clear-cwa-password"
                  checked={form.clearCwaPassword}
                  onChange={(e) => setForm((f) => ({ ...f, clearCwaPassword: e.target.checked }))}
                >
                  Clear saved password
                </CheckboxControl>
              </>
            )}

            {section === 'bookorbit' && (
              <BookOrbitConnectionsPanel
                apiCall={apiCall}
                endpointBase={endpointBase}
                activeLibraryId={activeLibraryId}
                onQueueJob={onQueueJob}
                allowImports={allowImports}
                onToast={onToast}
                Spinner={Spinner}
              />
            )}

            {section === 'kavita' && (
              <>
                <LabeledField label="Kavita URL" cx={cx}>
                  <input
                    className="input"
                    placeholder="https://kavita.example"
                    value={form.kavitaBaseUrl}
                    onChange={(e) => setForm((f) => ({ ...f, kavitaBaseUrl: e.target.value }))}
                  />
                </LabeledField>
                <div className="grid gap-3 md:grid-cols-2">
                  <LabeledField label="API Key" cx={cx}>
                    <StoredCredentialInput
                      className="input font-mono"
                      saved={meta.kavitaApiKeySet}
                      willClear={form.clearKavitaApiKey}
                      placeholder="Enter API key to update"
                      value={form.kavitaApiKey}
                      onChange={(e) => setForm((f) => ({ ...f, kavitaApiKey: e.target.value }))}
                    />
                  </LabeledField>
                  <LabeledField label="Timeout (ms)" cx={cx}>
                    <input
                      className="input"
                      inputMode="numeric"
                      value={form.kavitaTimeoutMs}
                      onChange={(e) => setForm((f) => ({ ...f, kavitaTimeoutMs: e.target.value }))}
                    />
                  </LabeledField>
                </div>
                <CheckboxControl
                  id="clear-kavita-api-key"
                  checked={form.clearKavitaApiKey}
                  onChange={(e) => setForm((f) => ({ ...f, clearKavitaApiKey: e.target.checked }))}
                >
                  Clear saved API key
                </CheckboxControl>
                <CheckboxControl
                  id="kavita-chapter-fanout"
                  checked={kavitaChapterFanout}
                  onChange={(e) => setKavitaChapterFanout(e.target.checked)}
                >
                  Import comic chapters as issue rows
                </CheckboxControl>
                {form.kavitaBaseUrl && (
                  <a className="btn-secondary btn-sm inline-flex w-fit" href={form.kavitaBaseUrl} target="_blank" rel="noreferrer">
                    Open Kavita
                  </a>
                )}
              </>
            )}

            {!['bookorbit', 'companion', 'mcp', 'metrics'].includes(section) && (
              <div className="flex gap-3 pt-2 border-t border-edge">
                {section !== 'logs' && (
                  <button onClick={() => test(section)} disabled={testLoading === section} className="btn-secondary btn-sm">
                    {testLoading === section ? <Spinner size={14} /> : 'Test'}
                  </button>
                )}
                {section === 'logs' && (
                  <button onClick={() => test(section)} disabled={testLoading === section} className="btn-secondary btn-sm">
                    {testLoading === section ? <Spinner size={14} /> : 'Validate'}
                  </button>
                )}
                <button
                  onClick={() => saveSection(section)}
                  disabled={saving || (section === 'logs' && Boolean(logExportControl?.readOnly))}
                  className="btn-primary btn-sm"
                >
                  {saving ? <Spinner size={14} /> : `Save ${providerLabel}`}
                </button>
                {section === 'plex' && (
                  <button onClick={testPlexProviders} disabled={testLoading === 'plex-providers'} className="btn-secondary btn-sm">
                    {testLoading === 'plex-providers' ? <Spinner size={14} /> : 'Probe Providers'}
                  </button>
                )}
                {section === 'plex' && (
                  <button onClick={testPlexNowPlaying} disabled={testLoading === 'plex-now-playing'} className="btn-secondary btn-sm">
                    {testLoading === 'plex-now-playing' ? <Spinner size={14} /> : 'Active Sessions'}
                  </button>
                )}
                {allowImports && section === 'comics' && form.comicsProvider === 'metron' && (
                  <button type="button" className="btn-secondary btn-sm" onClick={runMetronSync} disabled={testLoading === 'metron-sync'}>
                    {testLoading === 'metron-sync' ? <Spinner size={14} /> : 'Sync now'}
                  </button>
                )}
                {allowImports && section === 'kavita' && (
                  <button onClick={runKavitaImport} disabled={importingKavita} className="btn-secondary btn-sm">
                    {importingKavita ? <Spinner size={14} /> : 'Sync now'}
                  </button>
                )}
              </div>
            )}
            {allowImports && (section === 'kavita' || (section === 'comics' && form.comicsProvider === 'metron')) && (
              <DurableJobStatusPanel
                apiCall={apiCall}
                endpointBase={endpointBase}
                provider={section === 'kavita' ? 'kavita' : 'metron'}
                jobType={section === 'kavita' ? 'media_import' : 'import'}
                onToast={onToast}
                Spinner={Spinner}
                title={section === 'kavita' ? 'Kavita sync activity' : 'Metron sync activity'}
              />
            )}
            {allowImports && ['bookorbit', 'plex', 'kavita', 'comics'].includes(section) && (
              <a href="/library/import/activity" className="text-sm text-accent hover:underline">
                View import activity
              </a>
            )}
            {testMsg && (
              <p aria-live="polite" className="text-xs text-dim font-mono bg-raised/70 rounded-lg px-3 py-2">
                {testMsg}
              </p>
            )}
          </div>
        </IntegrationSectionPanel>
      </div>
    </FixedPageShell>
  );
}
