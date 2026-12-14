import { useEffect, useMemo, useState } from 'react';
import { CheckboxControl, DetailDrawerShell, MEDIA_TYPES, SectionTabPanel, SectionTabs, mediaTypeLabel } from './app/AppPrimitives';
import { getOwnedFormatOptions, normalizeOwnedFormatValue, normalizeOwnedFormats, sortOwnedFormats } from './app/mediaFormats';

const PAGE_SIZE = 25;
const BOOK_FILE_FORMATS = [
  { value: 'epub', label: 'EPUB' },
  { value: 'pdf', label: 'PDF' }
];
const PROPOSED_FIELD_GROUPS = [
  {
    id: 'record',
    label: 'Record',
    fields: [
      ['title', 'Title'],
      ['original_title', 'Original title'],
      ['media_type', 'Media type'],
      ['release_date', 'Release date'],
      ['year', 'Year'],
      ['format', 'Format'],
      ['owned_formats', 'Owned formats'],
      ['creator', 'Creator']
    ]
  },
  {
    id: 'metadata',
    label: 'Metadata',
    fields: [
      ['genre', 'Genre'],
      ['director', 'Director'],
      ['cast', 'Cast'],
      ['rating', 'Rating'],
      ['user_rating', 'Your rating'],
      ['runtime', 'Runtime'],
      ['overview', 'Overview']
    ]
  },
  {
    id: 'edition',
    label: 'Edition',
    fields: [
      ['edition', 'Edition'],
      ['publisher', 'Publisher'],
      ['series', 'Series'],
      ['series_index', 'Series index'],
      ['issue_number', 'Issue number'],
      ['volume', 'Volume'],
      ['writer', 'Writer'],
      ['artist', 'Artist'],
      ['platform', 'Platform'],
      ['developer', 'Developer'],
      ['region', 'Region']
    ]
  },
  {
    id: 'identifiers',
    label: 'Identifiers',
    fields: [
      ['isbn', 'ISBN'],
      ['upc', 'UPC'],
      ['asin', 'ASIN']
    ]
  }
];
const IDENTIFIER_FIELDS = ['isbn', 'upc', 'asin'];
const MAPPING_FIELD_GROUPS = [
  ['Record', ['title', 'original_title', 'media_type', 'release_date', 'year', 'format', 'owned_formats', 'creator', 'edition']],
  ['Metadata', ['genre', 'director', 'cast', 'rating', 'user_rating', 'runtime', 'overview', 'external_url', 'image_url']],
  ['Identifiers', ['isbn', 'upc', 'asin']],
  [
    'Edition details',
    ['publisher', 'series', 'series_index', 'issue_number', 'volume', 'writer', 'artist', 'platform', 'developer', 'region']
  ],
  ['Ownership', ['location', 'signed_by', 'signed_role', 'signed_on', 'signed_at', 'notes']]
];
const DETAIL_FIELDS = new Set([
  'publisher',
  'series',
  'series_index',
  'issue_number',
  'volume',
  'writer',
  'artist',
  'platform',
  'developer',
  'region'
]);
const ROW_REVIEW_TABS = [
  { id: 'proposed', label: 'Proposed' },
  { id: 'suggestions', label: 'Suggestions' },
  { id: 'source', label: 'Source' },
  { id: 'all-fields', label: 'All Fields' }
];
const PROPOSED_SECTION_TABS = PROPOSED_FIELD_GROUPS.map(({ id, label }) => ({ id, label }));

function formatEvidenceTime(value) {
  if (!value) return 'Not available';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Not available';
  return parsed.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function Panel({ title, action, children, className = '' }) {
  return (
    <section className={`min-w-0 rounded-lg border border-edge bg-panel ${className}`}>
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-edge px-3 py-2">
        <h4 className="min-w-0 truncate text-sm font-semibold text-ink">{title}</h4>
        {action}
      </div>
      <div className="min-w-0 p-3">{children}</div>
    </section>
  );
}

function Metric({ label, value, tone = 'text-ink' }) {
  return (
    <div className="min-w-0 rounded-lg border border-edge bg-panel px-3 py-2.5">
      <p className="truncate text-[11px] leading-tight text-ghost sm:text-xs">{label}</p>
      <p className={`mt-1 text-xl font-semibold leading-tight tabular-nums ${tone}`}>{value}</p>
    </div>
  );
}

function rowIsReady(row) {
  return Boolean(
    row?.included && row?.status === 'valid' && row?.selectedCandidateKey && !row?.matchStale && row?.applyStatus !== 'applied'
  );
}

function rowReviewLabel(row) {
  if (row.matchStale) return 'Matching is stale';
  return row.errors?.[0]?.message || row.warnings?.[0]?.message || row.match?.suggestedOutcome || 'Needs review';
}

function fieldLabel(value) {
  return String(value || '')
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function displaySourceValue(value) {
  if (value === null || value === undefined || value === '') return 'Not supplied';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function proposedFieldValue(proposed, field) {
  if (IDENTIFIER_FIELDS.includes(field)) return proposed?.identifiers?.[field] ?? '';
  if (DETAIL_FIELDS.has(field)) return proposed?.details?.[field] ?? '';
  if (field === 'owned_formats')
    return Array.isArray(proposed?.owned_formats) ? proposed.owned_formats.join(' | ') : (proposed?.owned_formats ?? '');
  return proposed?.[field] ?? '';
}

function getBookFileFormat(mediaType, value) {
  if (mediaType !== 'book') return '';
  const format = String(value ?? '')
    .trim()
    .toLowerCase();
  return BOOK_FILE_FORMATS.find((option) => option.value === format)?.value || '';
}

function updateProposedField(current, field, value) {
  const proposed = current.proposed || {};
  const mediaType = proposed.media_type || 'movie';
  if (field === 'media_type') {
    const ownedFormats = sortOwnedFormats(value, normalizeOwnedFormats(value, proposed.owned_formats, proposed.format));
    const format = getBookFileFormat(value, proposed.format) || normalizeOwnedFormatValue(value, proposed.format) || ownedFormats[0] || '';
    return { ...current, proposed: { ...proposed, media_type: value, format, owned_formats: ownedFormats } };
  }
  if (field === 'format') {
    const fileFormat = getBookFileFormat(mediaType, value);
    const format = fileFormat || normalizeOwnedFormatValue(mediaType, value) || '';
    const ownershipFormat = fileFormat ? 'digital' : format;
    const ownedFormats = ownershipFormat
      ? sortOwnedFormats(mediaType, [...normalizeOwnedFormats(mediaType, proposed.owned_formats), ownershipFormat])
      : sortOwnedFormats(mediaType, proposed.owned_formats);
    return { ...current, proposed: { ...proposed, format, owned_formats: ownedFormats } };
  }
  if (field === 'owned_formats') {
    const ownedFormats = sortOwnedFormats(mediaType, value);
    const fileFormat = getBookFileFormat(mediaType, proposed.format);
    const currentFormat = normalizeOwnedFormatValue(mediaType, proposed.format);
    const matchingFormat = fileFormat && ownedFormats.includes('digital') ? fileFormat : '';
    const format = matchingFormat || (ownedFormats.includes(currentFormat) ? currentFormat : ownedFormats[0]) || '';
    return { ...current, proposed: { ...proposed, format, owned_formats: ownedFormats } };
  }
  if (IDENTIFIER_FIELDS.includes(field)) {
    return { ...current, proposed: { ...proposed, identifiers: { ...proposed.identifiers, [field]: value } } };
  }
  if (DETAIL_FIELDS.has(field)) {
    return { ...current, proposed: { ...proposed, details: { ...proposed.details, [field]: value } } };
  }
  return { ...current, proposed: { ...proposed, [field]: value } };
}

function ProposedOwnedFormatPicker({ mediaType, value, onChange }) {
  const options = getOwnedFormatOptions(mediaType);
  const selected = new Set(sortOwnedFormats(mediaType, value));

  return (
    <div role="group" aria-label="Proposed Owned formats" className="flex flex-wrap gap-2 rounded-lg border border-edge bg-surface p-2">
      {options.map((option) => {
        const active = selected.has(option.value);
        return (
          <button
            key={option.value}
            type="button"
            className={`inline-flex h-8 items-center rounded-md border px-2.5 text-xs font-medium transition-colors ${
              active ? 'border-brand bg-brand/10 text-ink' : 'border-edge bg-panel text-dim hover:border-muted hover:text-ink'
            }`}
            aria-pressed={active}
            onClick={() => {
              const next = active ? [...selected].filter((entry) => entry !== option.value) : [...selected, option.value];
              onChange(sortOwnedFormats(mediaType, next));
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function ProposedField({ field, label, proposed, onChange }) {
  const mediaType = proposed?.media_type || 'movie';
  const isWide = ['overview', 'cast'].includes(field);
  const value = proposedFieldValue(proposed, field);

  if (field === 'owned_formats') {
    const fileFormat = getBookFileFormat(mediaType, proposed?.format);
    const ownedFormats = fileFormat ? [...normalizeOwnedFormats(mediaType, proposed?.owned_formats), 'digital'] : proposed?.owned_formats;
    return (
      <div className="text-xs text-dim">
        <span className="mb-1 block text-ghost">{label}</span>
        <ProposedOwnedFormatPicker mediaType={mediaType} value={ownedFormats} onChange={(next) => onChange(field, next)} />
      </div>
    );
  }

  return (
    <label className={`text-xs text-dim ${isWide ? 'sm:col-span-2' : ''}`}>
      <span className="mb-1 block text-ghost">{label}</span>
      {field === 'media_type' ? (
        <select
          className="input w-full"
          aria-label={`Proposed ${label}`}
          value={value}
          onChange={(event) => onChange(field, event.target.value)}
        >
          <option value="">Choose a media type</option>
          {MEDIA_TYPES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field === 'format' ? (
        <select
          className="input w-full"
          aria-label={`Proposed ${label}`}
          value={getBookFileFormat(mediaType, value) || normalizeOwnedFormatValue(mediaType, value) || ''}
          onChange={(event) => onChange(field, event.target.value)}
        >
          <option value="">Choose a format</option>
          {[...getOwnedFormatOptions(mediaType), ...(mediaType === 'book' ? BOOK_FILE_FORMATS : [])].map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : isWide ? (
        <textarea
          className="input min-h-20 w-full py-2"
          aria-label={`Proposed ${label}`}
          value={value}
          onChange={(event) => onChange(field, event.target.value)}
        />
      ) : (
        <input
          className="input w-full"
          aria-label={`Proposed ${label}`}
          value={value}
          onChange={(event) => onChange(field, event.target.value)}
        />
      )}
    </label>
  );
}

function RowReviewDrawer({ batch, busy, row, onChange, onClose, onPreviewEnrichment, onSave }) {
  const [activeReviewTab, setActiveReviewTab] = useState('proposed');
  const [activeProposedSection, setActiveProposedSection] = useState('record');
  const [enrichmentPreview, setEnrichmentPreview] = useState(null);
  const [enrichmentError, setEnrichmentError] = useState('');
  const [acceptedSuggestionFields, setAcceptedSuggestionFields] = useState(() => new Set());
  const [targetMode, setTargetMode] = useState(() =>
    row?.selectedCandidateKey === 'create:new' ? 'new' : row?.selectedCandidateKey ? 'existing' : null
  );

  if (!row || batch.status !== 'ready' || row.applyStatus === 'applied') return null;
  const matchLoading = busy === `staged-row-load:${row.id}`;
  const matchReady = Boolean(row.match?.evaluatedAt);
  const matchCandidates = row.match?.candidates || [];
  const mediaType = row.proposed?.media_type;
  const proposedFileFormat = getBookFileFormat(mediaType, row.proposed?.format);
  const blockedTargets = new Set();
  for (const candidate of matchCandidates) {
    for (const edition of candidate.editions || []) {
      const existingFileFormat = getBookFileFormat(mediaType, edition.format);
      if ((proposedFileFormat || existingFileFormat) && proposedFileFormat !== existingFileFormat) {
        blockedTargets.add(edition.candidateKey);
        for (const copy of edition.ownedCopies || []) blockedTargets.add(copy.candidateKey);
      }
    }
  }
  const reviewTabsId = `staged-row-review-${row.id}`;
  const enrichmentLoading = busy === `staged-row-enrichment:${row.id}`;

  const changeProposedField = (field, value) => {
    setEnrichmentPreview(null);
    setEnrichmentError('');
    setAcceptedSuggestionFields(new Set());
    onChange((current) => updateProposedField(current, field, value));
  };

  const previewEnrichment = async () => {
    setEnrichmentError('');
    try {
      const preview = await onPreviewEnrichment(row);
      setEnrichmentPreview(preview || null);
      setAcceptedSuggestionFields(new Set());
    } catch (error) {
      setEnrichmentPreview(null);
      setEnrichmentError(error?.response?.data?.error || 'Suggestions could not be loaded.');
    }
  };

  const acceptSuggestion = (suggestion) => {
    onChange((current) => updateProposedField(current, suggestion.field, suggestion.suggestedValue));
    setAcceptedSuggestionFields((current) => new Set([...current, suggestion.field]));
  };

  const acceptAllSuggestions = () => {
    const suggestions = enrichmentPreview?.suggestions || [];
    onChange((current) =>
      suggestions.reduce((next, suggestion) => updateProposedField(next, suggestion.field, suggestion.suggestedValue), current)
    );
    setAcceptedSuggestionFields(new Set(suggestions.map((suggestion) => suggestion.field)));
  };

  const selectTargetMode = (mode) => {
    setTargetMode(mode);
    onChange((current) => ({
      ...current,
      selectedCandidateKey:
        mode === 'new' ? 'create:new' : current.selectedCandidateKey === 'create:new' ? null : current.selectedCandidateKey
    }));
  };

  return (
    <DetailDrawerShell onClose={onClose} panelClassName="max-w-2xl" testId="staged-row-review-drawer">
      <div className="flex min-h-0 flex-1 flex-col">
        <header className="flex items-start justify-between gap-3 border-b border-edge px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <p className="text-xs font-medium text-ghost">Row {row.rowNumber}</p>
            <h4 className="mt-1 truncate text-lg font-semibold text-ink">Review proposed record</h4>
          </div>
          <button type="button" className="btn-ghost h-10 w-10 px-0 text-xl" aria-label="Close row review" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 scroll-area sm:p-5">
          <CheckboxControl
            id={`include-staged-row-drawer-${row.id}`}
            checked={row.included}
            disabled={row.status !== 'valid'}
            labelClassName="rounded-lg border border-edge bg-raised/25 px-3"
            onChange={(event) => onChange((current) => ({ ...current, included: event.target.checked }))}
          >
            Include row {row.rowNumber}
          </CheckboxControl>

          <div>
            <SectionTabs
              tabs={ROW_REVIEW_TABS}
              activeId={activeReviewTab}
              onChange={setActiveReviewTab}
              ariaLabel="Import row evidence"
              idBase={reviewTabsId}
              listClassName="gap-5"
            />

            <SectionTabPanel activeId={activeReviewTab} tabKey="proposed" idBase={reviewTabsId} className="pt-4">
              <SectionTabs
                tabs={PROPOSED_SECTION_TABS}
                activeId={activeProposedSection}
                onChange={setActiveProposedSection}
                ariaLabel="Proposed record sections"
                idBase={`${reviewTabsId}-proposed`}
                listClassName="gap-4"
                buttonClassName="text-sm"
              />
              {PROPOSED_FIELD_GROUPS.map((group) => (
                <SectionTabPanel
                  key={group.id}
                  activeId={activeProposedSection}
                  tabKey={group.id}
                  idBase={`${reviewTabsId}-proposed`}
                  className="pt-4"
                >
                  <div className={`grid gap-3 sm:grid-cols-2 ${group.id === 'identifiers' ? 'sm:grid-cols-3' : ''}`}>
                    {group.fields.map(([field, label]) => (
                      <ProposedField key={field} field={field} label={label} proposed={row.proposed} onChange={changeProposedField} />
                    ))}
                  </div>
                </SectionTabPanel>
              ))}
            </SectionTabPanel>

            <SectionTabPanel activeId={activeReviewTab} tabKey="suggestions" idBase={reviewTabsId} className="pt-4">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink">Provider suggestions</p>
                    {enrichmentPreview ? (
                      <p className="mt-0.5 text-xs text-ghost">
                        {enrichmentPreview.provider?.label || 'Provider'} · {enrichmentPreview.confidence || 'review'} confidence
                      </p>
                    ) : null}
                  </div>
                  <button type="button" className="btn-secondary btn-sm" disabled={Boolean(busy)} onClick={previewEnrichment}>
                    {enrichmentLoading ? 'Checking…' : enrichmentPreview ? 'Check again' : 'Find suggestions'}
                  </button>
                </div>

                {enrichmentError ? (
                  <p className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2.5 text-xs text-danger">{enrichmentError}</p>
                ) : null}

                {enrichmentPreview?.status === 'provider_error' ? (
                  <p className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2.5 text-xs text-warn">
                    {enrichmentPreview.provider?.label || 'The provider'} could not complete this lookup. No staged values changed.
                  </p>
                ) : null}

                {enrichmentPreview && enrichmentPreview.status !== 'provider_error' && !enrichmentPreview.suggestions?.length ? (
                  <p className="rounded-lg border border-edge bg-raised/20 px-3 py-2.5 text-xs text-ghost">
                    No additional metadata was found for this proposal.
                  </p>
                ) : null}

                {enrichmentPreview?.suggestions?.length ? (
                  <>
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-edge bg-raised/20 px-3 py-2.5">
                      <p className="text-xs text-dim">
                        {enrichmentPreview.suggestions.length} field{enrichmentPreview.suggestions.length === 1 ? '' : 's'} available
                      </p>
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        disabled={acceptedSuggestionFields.size === enrichmentPreview.suggestions.length}
                        onClick={acceptAllSuggestions}
                      >
                        Accept all
                      </button>
                    </div>
                    <div className="divide-y divide-edge/60 rounded-lg border border-edge bg-raised/20">
                      {enrichmentPreview.suggestions.map((suggestion) => {
                        const accepted = acceptedSuggestionFields.has(suggestion.field);
                        return (
                          <div key={suggestion.field} className="grid gap-2 px-3 py-3 sm:grid-cols-[8rem_1fr_auto] sm:items-center">
                            <div>
                              <p className="text-xs font-medium text-ink">{suggestion.label}</p>
                              <p className="mt-0.5 text-[11px] text-ghost">{suggestion.providerLabel}</p>
                            </div>
                            <div className="min-w-0 text-xs">
                              <p className="break-words text-ink">{displaySourceValue(suggestion.suggestedValue)}</p>
                              {suggestion.currentValue !== null ? (
                                <p className="mt-0.5 break-words text-ghost">Current: {displaySourceValue(suggestion.currentValue)}</p>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              className={accepted ? 'btn-ghost btn-sm text-ok' : 'btn-secondary btn-sm'}
                              disabled={accepted}
                              onClick={() => acceptSuggestion(suggestion)}
                            >
                              {accepted ? 'Accepted' : 'Accept'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ghost">
                      <span>{String(enrichmentPreview.lookupPath || 'none').replaceAll('_', ' ')}</span>
                      {enrichmentPreview.sourceUrl ? (
                        <a href={enrichmentPreview.sourceUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                          Open provider source
                        </a>
                      ) : null}
                    </div>
                    {acceptedSuggestionFields.size ? (
                      <p className="rounded-lg border border-ok/30 bg-ok/10 px-3 py-2.5 text-xs text-ok">
                        Accepted values are in the proposal. Save the row review to keep them.
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            </SectionTabPanel>

            <SectionTabPanel activeId={activeReviewTab} tabKey="source" idBase={reviewTabsId} className="pt-4">
              <div className="divide-y divide-edge/60 rounded-lg border border-edge bg-raised/20">
                {(row.normalization?.fields || []).map((entry) => (
                  <div key={entry.field} className="grid gap-1 px-3 py-2.5 text-xs sm:grid-cols-[8rem_1fr]">
                    <span className="font-medium text-dim">{fieldLabel(entry.field)}</span>
                    <div className="min-w-0">
                      <p className="break-words text-ink">
                        {entry.sourceField ? `${entry.sourceField}: ${displaySourceValue(entry.sourceValue)}` : entry.method}
                        {' → '}
                        {displaySourceValue(entry.normalizedValue)}
                      </p>
                      <p className="mt-0.5 text-ghost">{entry.method}</p>
                    </div>
                  </div>
                ))}
              </div>
            </SectionTabPanel>

            <SectionTabPanel activeId={activeReviewTab} tabKey="all-fields" idBase={reviewTabsId} className="pt-4">
              <div className="rounded-lg border border-edge bg-raised/20 px-3 py-3 text-xs">
                <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[10rem_1fr]">
                  {Object.entries(row.source || {}).map(([name, value]) => (
                    <div key={name} className="contents">
                      <dt className="break-words text-ghost">{name}</dt>
                      <dd className="break-words text-ink">{displaySourceValue(value)}</dd>
                    </div>
                  ))}
                </dl>
                {!Object.keys(row.source || {}).length ? <p className="text-ghost">No source fields were retained.</p> : null}
              </div>
            </SectionTabPanel>
          </div>

          <fieldset disabled={row.matchStale || matchLoading || !matchReady} className="border-t border-edge/70 pt-5">
            <legend className="text-sm font-semibold text-ink">Target</legend>
            {row.matchStale ? <p className="mt-1 text-xs text-warn">Refresh matching before choosing a target.</p> : null}
            {matchLoading ? <p className="mt-1 text-xs text-ghost">Loading current library matches…</p> : null}
            {!matchLoading && !matchReady ? (
              <p className="mt-1 text-xs text-warn">Current library matches could not be loaded. Close and reopen this row to retry.</p>
            ) : null}
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <label
                className={`flex min-h-12 items-center gap-3 rounded-lg border px-3 text-sm transition-colors ${
                  targetMode === 'new' ? 'border-gold bg-gold/10 text-ink' : 'border-edge text-dim'
                }`}
              >
                <input
                  type="radio"
                  name={`target-mode-${row.id}`}
                  aria-label="New record"
                  checked={targetMode === 'new'}
                  onChange={() => selectTargetMode('new')}
                />
                <span className="font-medium">New record</span>
              </label>
              <label
                className={`flex min-h-12 items-center gap-3 rounded-lg border px-3 text-sm transition-colors ${
                  targetMode === 'existing' ? 'border-gold bg-gold/10 text-ink' : 'border-edge text-dim'
                } ${matchCandidates.length ? '' : 'cursor-not-allowed opacity-60'}`}
              >
                <input
                  type="radio"
                  name={`target-mode-${row.id}`}
                  aria-label="Merge with existing"
                  checked={targetMode === 'existing'}
                  disabled={!matchCandidates.length}
                  onChange={() => selectTargetMode('existing')}
                />
                <span className="font-medium">Merge with existing</span>
              </label>
            </div>

            {!matchLoading && matchReady && !matchCandidates.length ? (
              <p className="mt-3 rounded-lg border border-edge bg-raised/20 px-3 py-2.5 text-xs text-ghost">No current library matches.</p>
            ) : null}

            {targetMode === 'existing' ? (
              <div className="mt-3 space-y-3" role="radiogroup" aria-label="Existing record candidates">
                {matchCandidates.map((candidate) => (
                  <div key={candidate.candidateKey} className="rounded-lg border border-edge bg-raised/25 p-3">
                    <label className="flex min-h-9 items-center gap-2 text-sm text-ink">
                      <input
                        type="radio"
                        name={`candidate-${row.id}`}
                        checked={row.selectedCandidateKey === candidate.candidateKey}
                        onChange={() => onChange((current) => ({ ...current, selectedCandidateKey: candidate.candidateKey }))}
                      />
                      Merge with {candidate.title} {candidate.year ? `(${candidate.year})` : ''}
                    </label>
                    <p className="ml-5 mt-1 text-xs text-ghost">
                      {candidate.nativeWork ? 'Native Work' : 'Compatibility record'} · {candidate.confidence} confidence ·{' '}
                      {(candidate.reasons || []).map((reason) => reason.label).join(', ')}
                    </p>
                    {(candidate.editions || []).map((edition) => (
                      <div key={edition.candidateKey} className="ml-5 mt-2">
                        <label className="flex min-h-8 items-center gap-2 text-xs text-dim">
                          <input
                            type="radio"
                            name={`candidate-${row.id}`}
                            disabled={blockedTargets.has(edition.candidateKey)}
                            checked={row.selectedCandidateKey === edition.candidateKey}
                            onChange={() => onChange((current) => ({ ...current, selectedCandidateKey: edition.candidateKey }))}
                          />
                          Existing Edition: {edition.name || edition.format || edition.providerItemId} · {edition.ownedCopies?.length || 0}{' '}
                          owned copies
                        </label>
                        {blockedTargets.has(edition.candidateKey) ? (
                          <p className="ml-5 text-xs text-warn">
                            {edition.format
                              ? `This Edition is recorded as ${edition.format}.`
                              : 'This Edition has no recorded file format.'}{' '}
                            Choose the Work to add a separate Edition.
                          </p>
                        ) : null}
                        {(edition.ownedCopies || []).map((copy, index) => (
                          <label key={copy.candidateKey} className="ml-5 mt-1 flex min-h-8 items-center gap-2 text-xs text-ghost">
                            <input
                              type="radio"
                              name={`candidate-${row.id}`}
                              disabled={blockedTargets.has(copy.candidateKey)}
                              checked={row.selectedCandidateKey === copy.candidateKey}
                              onChange={() => onChange((current) => ({ ...current, selectedCandidateKey: copy.candidateKey }))}
                            />
                            Owned Copy {index + 1}: {copy.name || copy.condition || copy.candidateKey}
                            {copy.sourceEditionId ? (
                              <span>· Original Edition: {copy.sourceEditionName || copy.sourceEditionFormat || 'Unnamed Edition'}</span>
                            ) : null}
                          </label>
                        ))}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
          </fieldset>
        </div>

        <footer className="border-t border-edge bg-abyss px-4 py-3 sm:px-5">
          <div className="flex justify-end">
            <button
              type="button"
              className="btn-primary"
              disabled={Boolean(busy)}
              onClick={() =>
                onSave(row, {
                  proposed: row.proposed,
                  included: row.included,
                  selectedCandidateKey: blockedTargets.has(row.selectedCandidateKey) ? null : row.selectedCandidateKey
                })
              }
            >
              {busy === `staged-row:${row.id}` ? 'Saving…' : 'Save row review'}
            </button>
          </div>
        </footer>
      </div>
    </DetailDrawerShell>
  );
}

export default function StagedImportReviewWorkspace({
  batch,
  busy,
  mappingDraft,
  rowDraft,
  rowReviewOpen,
  setMappingDraft,
  setRowDraft,
  onCloseRow,
  onOpenRow,
  onSaveMapping,
  onRefreshMatches,
  onSaveRow,
  onPreviewEnrichment,
  onApply,
  onCancel,
  onLoadRows
}) {
  const [mappingOpen, setMappingOpen] = useState(false);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const rows = useMemo(() => (Array.isArray(batch.rows) ? batch.rows : []), [batch.rows]);
  const readyCount = rows.filter(rowIsReady).length;
  const failedCount = rows.filter((row) => row.applyStatus === 'failed').length;
  const appliedCount = Number(batch.appliedRowCount || rows.filter((row) => row.applyStatus === 'applied').length);

  const pageCount = Math.max(1, Number(batch.rowPage?.pageCount || 1));
  const safePage = Math.min(Number(batch.rowPage?.page || page), pageCount);
  const filteredRowCount = Number(batch.rowPage?.totalRows ?? rows.length);
  const visibleRows = rows;
  const mappedSourceFields = new Set(
    Object.values(batch.mapping || {}).filter((value) => value && !String(value).startsWith('$inferred:'))
  );
  const preservedSourceFieldCount = (batch.headers || []).filter((header) => !mappedSourceFields.has(header)).length;

  useEffect(() => {
    const timeout = setTimeout(
      () => {
        onLoadRows?.(batch.id, { page, pageSize: PAGE_SIZE, filter, query: query.trim() });
      },
      query.trim() ? 250 : 0
    );
    return () => clearTimeout(timeout);
  }, [batch.id, filter, onLoadRows, page, query]);

  return (
    <>
      <section aria-labelledby="staged-preview-heading" className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-ghost">Staged file</p>
            <h3 id="staged-preview-heading" className="mt-1 truncate text-lg font-semibold text-ink">
              {batch.filename}
            </h3>
            <p className="mt-1 text-xs text-dim">
              {batch.preset} · {batch.encoding} · {batch.headers?.length || 0} columns · expires {formatEvidenceTime(batch.expiresAt)}
            </p>
          </div>
          {batch.status === 'ready' ? (
            <div className="flex flex-wrap items-center gap-2">
              {failedCount > 0 ? (
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={Boolean(busy)}
                  onClick={() => onApply({ failedOnly: true })}
                >
                  {busy === 'staging-retry' ? 'Retrying…' : `Retry failed (${failedCount})`}
                </button>
              ) : null}
              <button type="button" className="btn-primary btn-sm" disabled={Boolean(busy) || readyCount === 0} onClick={() => onApply()}>
                {busy === 'staging-apply' ? 'Applying…' : `Apply ready (${readyCount})`}
              </button>
              <button type="button" className="btn-secondary btn-sm" disabled={Boolean(busy)} onClick={() => onCancel(batch.id)}>
                {busy === 'cancel-staging' ? 'Cancelling…' : 'Cancel staging'}
              </button>
            </div>
          ) : (
            <span className="rounded-full border border-edge px-2 py-1 text-xs capitalize text-dim">{batch.status}</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" role="region" aria-label="Staged import summary">
          <Metric label="Rows" value={batch.rowCount} />
          <Metric label="Valid" value={batch.validRowCount} tone="text-ok" />
          <Metric label="Need attention" value={batch.invalidRowCount} tone={batch.invalidRowCount ? 'text-warn' : 'text-ink'} />
          <Metric label="Included" value={batch.includedRowCount || 0} />
          <Metric
            label="Ready in batch"
            value={batch.readyRowCount ?? readyCount}
            tone={(batch.readyRowCount ?? readyCount) ? 'text-accent' : 'text-ink'}
          />
          <Metric label="Applied" value={appliedCount} />
        </div>

        {batch.status === 'ready' ? (
          <Panel
            title="Column mapping"
            action={
              <button
                type="button"
                className="btn-ghost btn-sm"
                aria-expanded={mappingOpen}
                onClick={() => setMappingOpen((current) => !current)}
              >
                {mappingOpen ? 'Hide mapping' : 'Review mapping'}
              </button>
            }
          >
            {batch.appliedRowCount > 0 || !mappingOpen ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                {batch.appliedRowCount > 0 ? (
                  <p className="text-xs text-ghost">Mapping is locked because this batch already has applied rows.</p>
                ) : null}
                {!mappingOpen ? (
                  <span className="text-xs text-dim">
                    {mappedSourceFields.size} mapped · {preservedSourceFieldCount} preserved source-only · revision {batch.mappingRevision}
                  </span>
                ) : null}
              </div>
            ) : null}
            {mappingOpen ? (
              <div className="mt-4 border-t border-edge/70 pt-4">
                <div className="space-y-5">
                  {MAPPING_FIELD_GROUPS.map(([groupLabel, fields]) => (
                    <section key={groupLabel}>
                      <h5 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ghost">{groupLabel}</h5>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {fields.map((field) => (
                          <label key={field} className="text-xs text-dim">
                            <span className="mb-1 block capitalize text-ghost">{field.replaceAll('_', ' ')}</span>
                            <select
                              className="input w-full"
                              value={mappingDraft[field] || ''}
                              disabled={batch.appliedRowCount > 0}
                              onChange={(event) => setMappingDraft((current) => ({ ...current, [field]: event.target.value || null }))}
                            >
                              <option value="">Not mapped</option>
                              {field === 'media_type' && batch.preset === 'calibre' ? (
                                <option value="$inferred:calibre">Infer for Calibre</option>
                              ) : null}
                              {field === 'platform' && batch.preset === 'delicious' ? (
                                <option value="$inferred:delicious-platform">Infer from Delicious title</option>
                              ) : null}
                              {(batch.headers || []).map((headerName) => (
                                <option key={headerName} value={headerName}>
                                  {headerName}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                    </section>
                  ))}
                </div>
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <button type="button" className="btn-secondary btn-sm" onClick={onRefreshMatches} disabled={Boolean(busy)}>
                    {busy === 'staging-matches' ? 'Refreshing…' : 'Refresh matching'}
                  </button>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    onClick={onSaveMapping}
                    disabled={Boolean(busy) || batch.appliedRowCount > 0}
                  >
                    {busy === 'staging-mapping' ? 'Saving…' : `Save mapping r${batch.mappingRevision}`}
                  </button>
                </div>
              </div>
            ) : null}
          </Panel>
        ) : null}

        <Panel title="Rows" className="overflow-hidden">
          {batch.rowCount || rows.length ? (
            <div className="space-y-3">
              <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex min-w-0 gap-1 overflow-x-auto" role="group" aria-label="Filter staged rows">
                  {[
                    ['all', 'All'],
                    ['attention', 'Attention'],
                    ['ready', 'Ready'],
                    ['included', 'Included'],
                    ['failed', 'Failed'],
                    ['applied', 'Applied']
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={filter === value ? 'btn-secondary btn-sm bg-raised text-ink' : 'btn-ghost btn-sm'}
                      aria-pressed={filter === value}
                      onClick={() => {
                        setFilter(value);
                        setPage(1);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <label className="min-w-0 lg:w-64">
                  <span className="sr-only">Search staged rows</span>
                  <input
                    type="search"
                    className="input w-full"
                    placeholder="Search rows"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setPage(1);
                    }}
                  />
                </label>
              </div>

              <div className="hidden overflow-x-auto md:block" aria-label="Staged rows">
                <table className="w-full min-w-[48rem] text-left text-xs">
                  <thead className="border-b border-edge text-ghost">
                    <tr>
                      <th className="py-2 pr-3">Include</th>
                      <th className="py-2 pr-3">Row</th>
                      <th className="py-2 pr-3">Title</th>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2 pr-3">Year</th>
                      <th className="py-2 pr-3">Identifiers</th>
                      <th className="py-2 pr-3">Apply status</th>
                      <th className="py-2">Review plan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-edge/60">
                    {visibleRows.map((row) => {
                      const identifiers = Object.values(row.proposed?.identifiers || {}).filter(Boolean);
                      return (
                        <tr key={row.id} className="transition-colors hover:bg-raised/25">
                          <td className="py-2 pr-3">
                            <CheckboxControl
                              id={`include-staged-row-${row.id}`}
                              checked={row.included}
                              disabled={row.status !== 'valid' || row.applyStatus === 'applied' || Boolean(busy)}
                              labelClassName="min-h-10"
                              onChange={(event) => onSaveRow(row, { included: event.target.checked })}
                            >
                              <span className="sr-only">Include row {row.rowNumber} from list</span>
                            </CheckboxControl>
                          </td>
                          <td className="py-2 pr-3 tabular-nums text-ghost">{row.rowNumber}</td>
                          <td className="py-2 pr-3 font-medium text-ink">
                            <button
                              type="button"
                              className="min-h-10 text-left underline decoration-edge underline-offset-4 hover:decoration-accent"
                              onClick={() => onOpenRow(row)}
                            >
                              {row.proposed?.title || 'Missing title'}
                            </button>
                          </td>
                          <td className="py-2 pr-3 text-dim">
                            {row.proposed?.media_type ? mediaTypeLabel(row.proposed.media_type) : 'Unknown'}
                          </td>
                          <td className="py-2 pr-3 tabular-nums text-dim">{row.proposed?.year || '—'}</td>
                          <td className="py-2 pr-3 text-dim">{identifiers.join(', ') || 'None found'}</td>
                          <td className={`py-2 pr-3 ${row.applyStatus === 'failed' ? 'text-warn' : 'text-dim'}`}>
                            {row.applyStatus === 'applied'
                              ? `Applied${row.appliedMediaId ? ` · record ${row.appliedMediaId}` : ''}`
                              : row.applyStatus === 'failed'
                                ? row.lastApplyErrorMessage || 'Needs attention'
                                : 'Pending'}
                          </td>
                          <td className={`py-2 ${row.status === 'valid' && !row.matchStale ? 'text-dim' : 'text-warn'}`}>
                            {rowReviewLabel(row)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="divide-y divide-edge/60 border-y border-edge/70 md:hidden" aria-label="Staged rows">
                {visibleRows.map((row) => {
                  const identifiers = Object.values(row.proposed?.identifiers || {}).filter(Boolean);
                  return (
                    <div key={row.id} className="py-3">
                      <div className="flex items-start justify-between gap-3">
                        <button type="button" className="min-w-0 text-left" onClick={() => onOpenRow(row)}>
                          <span className="block truncate text-sm font-medium text-ink">{row.proposed?.title || 'Missing title'}</span>
                          <span className="mt-1 block text-xs text-ghost">
                            Row {row.rowNumber} · {row.proposed?.media_type ? mediaTypeLabel(row.proposed.media_type) : 'Unknown'} ·{' '}
                            {row.proposed?.year || 'No year'}
                          </span>
                        </button>
                        <CheckboxControl
                          id={`include-staged-row-mobile-${row.id}`}
                          checked={row.included}
                          disabled={row.status !== 'valid' || row.applyStatus === 'applied' || Boolean(busy)}
                          labelClassName="shrink-0"
                          onChange={(event) => onSaveRow(row, { included: event.target.checked })}
                        >
                          <span className="sr-only">Include row {row.rowNumber} on mobile</span>
                        </CheckboxControl>
                      </div>
                      <p className={`mt-2 text-xs ${row.status === 'valid' && !row.matchStale ? 'text-dim' : 'text-warn'}`}>
                        {rowReviewLabel(row)}
                      </p>
                      {identifiers.length ? <p className="mt-1 truncate text-xs text-ghost">{identifiers.join(', ')}</p> : null}
                    </div>
                  );
                })}
              </div>

              {visibleRows.length === 0 ? <p className="py-6 text-center text-sm text-ghost">No rows match this view.</p> : null}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-edge/70 pt-3 text-xs text-ghost">
                <span className="tabular-nums">
                  {filteredRowCount ? (safePage - 1) * PAGE_SIZE + 1 : 0}–{Math.min(safePage * PAGE_SIZE, filteredRowCount)} of{' '}
                  {filteredRowCount}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={safePage === 1}
                    onClick={() => setPage(Math.max(1, safePage - 1))}
                  >
                    Previous
                  </button>
                  <span className="tabular-nums">
                    Page {safePage} of {pageCount}
                  </span>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={safePage === pageCount}
                    onClick={() => setPage(Math.min(pageCount, safePage + 1))}
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-ghost">Row details are no longer retained for this batch.</p>
          )}
        </Panel>

        {(batch.applyRuns || []).length ? (
          <Panel title="Apply history">
            <p className="text-xs text-ghost">Cancelling staging does not remove these outcomes or undo library records.</p>
            <div className="mt-3 divide-y divide-edge/60 border-y border-edge/60">
              {batch.applyRuns.map((run) => (
                <div key={run.id} className="py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-ink">{formatEvidenceTime(run.completedAt || run.startedAt)}</span>
                    <span className={`tabular-nums ${run.failedCount ? 'text-warn' : 'text-dim'}`}>
                      {run.createdCount} created · {run.updatedCount} updated · {run.linkedCount} linked · {run.unchangedCount} unchanged ·{' '}
                      {run.failedCount} failed
                    </span>
                  </div>
                  <ul className="mt-2 space-y-1 text-xs text-dim">
                    {(run.outcomes || []).map((outcome) => (
                      <li key={outcome.id} className="flex flex-wrap justify-between gap-2">
                        <span>
                          Row {outcome.rowNumber} · {outcome.outcome}
                          {outcome.errorMessage ? ` · ${outcome.errorMessage}` : ''}
                        </span>
                        {outcome.mediaId ? <span className="text-ghost">Library record {outcome.mediaId}</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Panel>
        ) : null}

        {readyCount === 0 && batch.status === 'ready' ? (
          <p className="text-xs text-ghost">Open a valid row, choose its planned target, and include it to make it ready for Apply.</p>
        ) : null}
        {(batch.readyRowCount || 0) > readyCount ? (
          <p className="text-xs text-ghost">
            Apply processes ready rows on the current page. Other reviewed rows remain available on their pages.
          </p>
        ) : null}
      </section>

      {rowReviewOpen ? (
        <RowReviewDrawer
          key={`${rowDraft.id}:${rowDraft.rowRevision}`}
          batch={batch}
          busy={busy}
          row={rowDraft}
          onChange={setRowDraft}
          onClose={onCloseRow}
          onPreviewEnrichment={onPreviewEnrichment}
          onSave={onSaveRow}
        />
      ) : null}
    </>
  );
}
