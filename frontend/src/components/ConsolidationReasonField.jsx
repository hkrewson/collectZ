export function ConsolidationReasonField({ value, onChange, disabled }) {
  return (
    <label className="block max-w-lg space-y-1 text-sm">
      <span>Decision reason (optional)</span>
      <textarea
        className="input w-full"
        rows={2}
        maxLength={1000}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function ConsolidationEventDetails({ reviewerName, reason }) {
  if (!reviewerName && !reason) return null;
  return (
    <div className="space-y-1 break-words">
      {reviewerName && <p className="text-dim">{reviewerName}</p>}
      {reason && <p>{reason}</p>}
    </div>
  );
}
