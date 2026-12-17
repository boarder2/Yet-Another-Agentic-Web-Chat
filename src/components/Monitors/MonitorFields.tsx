'use client';

import CronPicker from '@/components/workflows/CronPicker';
import ModelPicker from '@/components/models/ModelPicker';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import Textarea from '@/components/ui/Textarea';
import SettingToggleRow from '@/components/ui/SettingToggleRow';
import { refsToSelection, selectionToRefs } from '@/lib/models/presets';
import type { MonitorDraft } from '@/lib/monitors/display';
import { ONE_OFF_CHECKS_PER_DAY } from '@/lib/monitors/oneOff';

/** Title, prompt, cadence, timezone, one-off checks, and models — shared by create and edit. */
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
      <SettingToggleRow
        label="Agent-scheduled one-off checks"
        description={`Lets the monitor add checks at specific times beyond the cadence, such as right after each game. Up to ${ONE_OFF_CHECKS_PER_DAY} a day, each a full model run.`}
        checked={draft.oneOffChecks}
        onChange={(oneOffChecks) => onChange({ oneOffChecks })}
      />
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
