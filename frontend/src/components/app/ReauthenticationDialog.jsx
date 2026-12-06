import { useEffect, useRef, useState } from 'react';

export default function ReauthenticationDialog({ open, reason, onSubmit, onCancel }) {
  const [password, setPassword] = useState('');
  const passwordRef = useRef(null);
  const dialogRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const dialog = dialogRef.current;
    dialog.showModal();
    passwordRef.current?.focus();
    return () => dialog.close();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => {
        event.preventDefault();
        setPassword('');
        onCancel();
      }}
      aria-modal="true"
      aria-labelledby="reauthentication-dialog-title"
      aria-describedby="reauthentication-dialog-reason"
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-edge bg-panel p-6 text-ink shadow-2xl backdrop:bg-black/70"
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
    </dialog>
  );
}
