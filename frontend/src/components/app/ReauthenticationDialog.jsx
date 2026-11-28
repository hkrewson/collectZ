import { useEffect, useRef, useState } from 'react';

export default function ReauthenticationDialog({ open, reason, onSubmit, onCancel }) {
  const [password, setPassword] = useState('');
  const passwordRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    window.requestAnimationFrame(() => passwordRef.current?.focus());
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setPassword('');
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel, open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 px-4 py-8">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reauthentication-dialog-title"
        aria-describedby="reauthentication-dialog-reason"
        className="w-full max-w-md rounded-2xl border border-edge bg-panel p-6 shadow-2xl"
      >
        <h2 id="reauthentication-dialog-title" className="text-lg font-semibold text-ink">
          Confirm your password
        </h2>
        <p id="reauthentication-dialog-reason" className="mt-2 text-sm text-dim">
          {reason || 'Confirm your password to continue with this sensitive operation.'}
        </p>
        <form
          className="mt-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (password) {
              onSubmit(password);
              setPassword('');
            }
          }}
        >
          <label htmlFor="reauthentication-password" className="text-sm font-medium text-ink">
            Password
          </label>
          <input
            ref={passwordRef}
            id="reauthentication-password"
            className="input mt-2 w-full"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <div className="mt-6 flex justify-end gap-3">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setPassword('');
                onCancel();
              }}
            >
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={!password}>
              Confirm
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
