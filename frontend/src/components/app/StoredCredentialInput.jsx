import { useId } from 'react';

export default function StoredCredentialInput({
  className = 'input font-mono',
  saved = false,
  willClear = false,
  onClearChange,
  placeholder = 'Enter a new value',
  value,
  disabled,
  ...props
}) {
  const statusId = useId();
  const status = willClear
    ? 'Will be cleared on save'
    : value
      ? 'Will be replaced on save'
      : saved
        ? 'Saved value will be kept'
        : 'No value saved';
  return (
    <>
      <input
        {...props}
        className={className}
        type="password"
        autoComplete="new-password"
        disabled={disabled || willClear}
        value={willClear ? '' : value}
        placeholder={willClear ? 'Will be cleared' : saved ? '••••••••' : placeholder}
        aria-describedby={statusId}
      />
      <span id={statusId} className={willClear || value || saved ? 'text-xs text-ghost' : 'sr-only'}>
        {status}
      </span>
      {saved && onClearChange && (
        <label className="flex items-center gap-2 text-xs text-dim">
          <input type="checkbox" checked={willClear} onChange={(event) => onClearChange(event.target.checked)} />
          Clear saved value
        </label>
      )}
    </>
  );
}
