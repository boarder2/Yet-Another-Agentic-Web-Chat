'use client';

import { useState } from 'react';
import SettingsSection from '../components/SettingsSection';
import { Field } from '@/components/ui/Field';
import Select from '@/components/ui/Select';
import InputComponent from '../components/InputComponent';
import { useLocalStorageString } from '@/lib/hooks/useLocalStorage';

const MODES = [
  { value: 'days', label: 'Keep for N days' },
  { value: 'count', label: 'Keep N most recent' },
  { value: 'disabled', label: 'Disabled (keep everything)' },
];

const PREDEFINED_DURATIONS = [
  { label: '5 minutes', value: 5 },
  { label: '15 minutes', value: 15 },
  { label: '30 minutes', value: 30 },
  { label: '1 hour', value: 60 },
  { label: '8 hours', value: 480 },
  { label: '24 hours', value: 1440 },
  { label: '3 days', value: 4320 },
  { label: '7 days', value: 10080 },
  { label: 'Custom', value: -1 },
];
const PREDEFINED_DURATION_VALUES = PREDEFINED_DURATIONS.filter(
  (d) => d.value !== -1,
).map((d) => d.value);

function RetentionPanel({
  label,
  valueLabel,
  mode,
  setMode,
  value,
  setValue,
}: {
  label: string;
  valueLabel: string;
  mode: string;
  setMode: (v: string) => void;
  value: string;
  setValue: (v: string) => void;
}) {
  return (
    <Field grouped label={label}>
      <Select
        aria-label={`${label} retention mode`}
        value={mode}
        onChange={(e) => setMode(e.target.value)}
        options={MODES}
      />
      {mode !== 'disabled' && (
        <InputComponent
          type="number"
          aria-label={`${label} value`}
          min={1}
          value={value}
          placeholder={valueLabel}
          onChange={(e) => setValue(e.target.value)}
          onSave={(next) => setValue(String(Math.max(1, parseInt(next) || 1)))}
        />
      )}
    </Field>
  );
}

export default function RetentionSection() {
  // Retention policies are DB-backed (app_settings, synced from localStorage).
  const [chatsMode, setChatsMode] = useLocalStorageString(
    'retentionChatsMode',
    'disabled',
  );
  const [chatsValue, setChatsValue] = useLocalStorageString(
    'retentionChatsValue',
    '365',
  );
  const [schedMode, setSchedMode] = useLocalStorageString(
    'retentionScheduledRunsMode',
    'disabled',
  );
  const [schedValue, setSchedValue] = useLocalStorageString(
    'retentionScheduledRunsValue',
    '10',
  );
  const [monitorCheckDays, setMonitorCheckDays] = useLocalStorageString(
    'retentionMonitorChecksDays',
    '7',
  );
  const [privateDurationRaw, setPrivateDurationRaw] = useLocalStorageString(
    'privateSessionDurationMinutes',
    '1440',
  );
  const privateSessionDurationMinutes =
    parseInt(privateDurationRaw, 10) || 1440;
  // Sticky UI override so picking "Custom" stays selected even if the typed
  // value happens to match a predefined option.
  const [customOverride, setCustomOverride] = useState(false);
  const isCustomPrivateDuration =
    customOverride ||
    !PREDEFINED_DURATION_VALUES.includes(privateSessionDurationMinutes);

  return (
    <SettingsSection title="Retention">
      <p className="text-xs text-fg-muted">
        Automatically purge old chats, scheduled task runs, and monitor check
        transcripts. Pinned chats and monitors&apos; own chats are never purged.
      </p>
      <RetentionPanel
        label="Regular Chats"
        valueLabel="Days or count"
        mode={chatsMode}
        setMode={setChatsMode}
        value={chatsValue}
        setValue={setChatsValue}
      />
      <RetentionPanel
        label="Scheduled Task Runs (global default)"
        valueLabel="Days or count"
        mode={schedMode}
        setMode={setSchedMode}
        value={schedValue}
        setValue={setSchedValue}
      />
      <Field
        label="Monitor Check Transcripts (days)"
        hint="Each check's transcript is deleted after this many days. A monitor's own chat and the updates posted there are kept."
      >
        <InputComponent
          type="number"
          min={1}
          value={monitorCheckDays}
          onChange={(e) => setMonitorCheckDays(e.target.value)}
          onSave={(next) =>
            setMonitorCheckDays(String(Math.max(1, parseInt(next) || 7)))
          }
        />
      </Field>
      <Field
        grouped
        label="Private Session Duration"
        hint="Private sessions are automatically deleted after the configured duration."
      >
        <Select
          aria-label="Private session duration preset"
          value={
            isCustomPrivateDuration
              ? '-1'
              : String(privateSessionDurationMinutes)
          }
          onChange={(e) => {
            const val = parseInt(e.target.value);
            if (val === -1) {
              setCustomOverride(true);
            } else {
              setCustomOverride(false);
              setPrivateDurationRaw(String(val));
            }
          }}
          options={PREDEFINED_DURATIONS.map((d) => ({
            value: String(d.value),
            label: d.label,
          }))}
        />
        {isCustomPrivateDuration && (
          <InputComponent
            type="number"
            aria-label="Custom duration (minutes)"
            min={1}
            value={privateDurationRaw}
            placeholder="Duration in minutes"
            onChange={(e) => setPrivateDurationRaw(e.target.value)}
            onSave={(value) =>
              setPrivateDurationRaw(
                String(Math.max(1, parseInt(value) || 1440)),
              )
            }
          />
        )}
      </Field>
    </SettingsSection>
  );
}
