import { useEffect, useState } from 'react';

const ENDPOINT = '/media/comicvine-identity-review';

const REASONS = {
  linked_elsewhere: 'Linked to another CollectZ record',
  different_issue: 'The sources report different issue IDs',
  retired_identity: 'This issue has a retired link'
};

export default function ComicVineIdentityReview({ apiCall, onOpen }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    apiCall('get', ENDPOINT)
      .then((result) => {
        if (active) setItems(result.items);
      })
      .catch((failure) => {
        if (active) setError(failure?.response?.data?.error || 'Could not load Comic Vine identities.');
      });
    return () => {
      active = false;
    };
  }, [apiCall]);

  async function confirm(item) {
    setSaving(true);
    setError('');
    setStatus('');
    try {
      await apiCall('post', `${ENDPOINT}/confirm`, { mediaId: item.mediaId, issueId: item.issueId });
      const result = await apiCall('get', ENDPOINT);
      setItems(result.items);
      setStatus(`Linked Comic Vine #${item.issueId} to CollectZ #${item.mediaId}.`);
    } catch (failure) {
      setError(failure?.response?.data?.error || 'Could not confirm the issue link.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Comic Vine identities" className="space-y-3">
      {error ? (
        <p role="alert" className="text-sm text-err">
          {error}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="text-sm text-ink">
          {status}
        </p>
      ) : null}
      {!items && !error ? (
        <p role="status" className="text-sm text-dim">
          Loading Comic Vine identities…
        </p>
      ) : null}
      {items?.length === 0 ? <p className="text-sm text-dim">No Comic Vine identities to review.</p> : null}
      {items?.length > 0 ? (
        <ul className="divide-y divide-edge border-y border-edge">
          {items.map((item) => (
            <li key={`${item.mediaId}:${item.issueId}`} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div className="min-w-0 space-y-1 text-sm text-dim">
                <button
                  type="button"
                  className="text-ink underline decoration-edge hover:decoration-current"
                  onClick={() => onOpen(item.mediaId)}
                >
                  {item.title} · CollectZ #{item.mediaId}
                </button>
                <p className={item.status === 'conflict' ? 'text-warn' : 'text-dim'}>
                  Comic Vine #{item.issueId} · {REASONS[item.reason] || 'Link available for review'}
                </p>
                {item.issueTitle ? <p>{item.issueTitle}</p> : null}
                {item.bookOrbit.map((source) => (
                  <p key={source.bookOrbitId}>
                    BookOrbit #{source.bookOrbitId} reports Comic Vine #{source.issueId}
                  </p>
                ))}
                {item.directIssueIds.length > 0 ? <p>Direct Comic Vine IDs on this record · {item.directIssueIds.join(', ')}</p> : null}
                {item.linkedRecords.map((record) => (
                  <p key={record.id}>
                    Linked record{' '}
                    <button type="button" className="text-accent hover:underline" onClick={() => onOpen(record.id)}>
                      {record.title} · CollectZ #{record.id}
                    </button>
                  </p>
                ))}
                {item.linkedOutsideLibrary ? <p>Also linked outside this library.</p> : null}
              </div>
              {item.status === 'unlinked' ? (
                <button type="button" className="btn-secondary btn-sm" disabled={saving} onClick={() => confirm(item)}>
                  Confirm link
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
