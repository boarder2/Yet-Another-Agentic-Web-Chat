'use client';

import CronPicker from '@/components/workflows/CronPicker';
import ModelPicker from '@/components/models/ModelPicker';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import Textarea from '@/components/ui/Textarea';
import { refsToSelection, selectionToRefs } from '@/lib/models/presets';
import type { MonitorDraft } from '@/lib/monitors/display';

/** Title, prompt, cadence, timezone, and models — shared by create and edit. */
export default function MonitorFields({
  draft,
  onChange,
  autoFocusTitle = false,
}: {
  draft: MonitorDraft;
  onChange: (patch: Partial<MonitorDraft>) => void;
  autoFocusTitle?: boolean;
}) {
  return (
    <>
      <Field label="Title">
        <Input
          value={draft.title}
          onChange={(e) => onChange({ title: e.target.value })}
          placeholder="Starship launch"
          maxLength={200}
          autoFocus={autoFocusTitle}
          required
        />
      </Field>
      <Field
        label="Prompt"
        hint="What to watch for and when an update is worth posting."
      >
        <Textarea
          value={draft.prompt}
          onChange={(e) => onChange({ prompt: e.target.value })}
          placeholder="Tell me when the next Starship launch date is announced or changes."
          rows={5}
          required
        />
      </Field>
      <Field grouped label="Cadence">
        <CronPicker
          value={draft.cron}
          onChange={(cron) => onChange({ cron })}
        />
      </Field>
      <Field label="Timezone" hint="IANA name, e.g. Europe/Berlin.">
        <Input
          value={draft.timezone}
          onChange={(e) => onChange({ timezone: e.target.value })}
          required
        />
      </Field>
      <Field grouped label="Models">
        <ModelPicker
          value={refsToSelection(draft.chatModel, draft.systemModel)}
          onChange={(next) => onChange(selectionToRefs(next, draft))}
          fields={{ system: true }}
          showStoredEffortState
        />
      </Field>
    </>
  );
}
