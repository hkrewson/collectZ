ALTER TABLE public.integration_credential_lifecycle_events
  DROP CONSTRAINT IF EXISTS integration_credential_lifecycle_events_event_type_check;
ALTER TABLE public.integration_credential_lifecycle_events
  ADD CONSTRAINT integration_credential_lifecycle_events_event_type_check
  CHECK (event_type IN ('discovered', 'created', 'replaced', 'cleared', 'undecryptable', 'restored', 'rotated'));

ALTER TABLE public.integration_credential_lifecycle_events
  DROP CONSTRAINT IF EXISTS integration_credential_lifecycle_presence_check;
ALTER TABLE public.integration_credential_lifecycle_events
  ADD CONSTRAINT integration_credential_lifecycle_presence_check CHECK (
    (event_type = 'discovered' AND NOT previous_present AND current_present)
    OR (event_type = 'created' AND NOT previous_present AND current_present)
    OR (event_type = 'replaced' AND previous_present AND current_present)
    OR (event_type = 'cleared' AND previous_present AND NOT current_present)
    OR (event_type = 'undecryptable' AND previous_present AND current_present)
    OR (event_type = 'restored' AND NOT previous_present AND current_present)
    OR (event_type = 'rotated' AND previous_present AND current_present)
  );
