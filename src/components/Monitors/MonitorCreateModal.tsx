'use client';

import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import Select from '@/components/ui/Select';
import SettingToggleRow from '@/components/ui/SettingToggleRow';
import MonitorFields from './MonitorFields';
import { useCreateMonitor } from '@/lib/hooks/api/useMonitors';
import { useWorkspacesList } from '@/lib/hooks/api/useWorkspaces';
import { captureCurrentSelection, selectionToRefs } from '@/lib/models/presets';
import type { MonitorDraft } from '@/lib/monitors/display';

const FORM_ID = 'new-monitor-form';

/** The new-monitor draft: a daily cadence in the browser's zone, with the composer's models. */
function initialDraft(): MonitorDraft {
  return {
    title: '',
    prompt: '',
    cron: '0 9 * * *',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    oneOffChecks: false,
    ...selectionToRefs(captureCurrentSelection(), {
      chatModel: null,
      systemModel: null,
    }),
  };
}

export default function MonitorCreateModal({
  onClose,
}: {
  onClose: () => void;
}) {
  const create = useCreateMonitor();
  const { data: workspaces = [] } = useWorkspacesList();
  const [draft, setDraft] = useState(initialDraft);
  const [workspaceId, setWorkspaceId] = useState('');
  const [runFirstCheck, setRunFirstCheck] = useState(true);
  const [error, setError] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const { chatModel, ...rest } = draft;
    if (!chatModel) return setError('Choose a chat model.');
    setError('');
    create.mutate(
      {
        ...rest,
        title: rest.title.trim(),
        chatModel,
        workspaceId: workspaceId || null,
        runFirstCheck,
      },
      { onSuccess: onClose, onError: (err) => setError(err.message) },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="New monitor"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={FORM_ID}
            variant="primary"
            disabled={!draft.title.trim() || !draft.prompt.trim()}
            loading={create.isPending}
          >
            Create
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        onSubmit={handleSubmit}
        className="flex flex-col gap-4"
      >
        <MonitorFields
          draft={draft}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          autoFocusTitle
        />
        <Field
          label="Workspace"
          hint="Checks use the workspace's instructions, files, and tools."
        >
          <Select
            value={workspaceId}
            onChange={(e) => setWorkspaceId(e.target.value)}
          >
            <option value="">No workspace</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </Select>
        </Field>
        <SettingToggleRow
          label="Run the first check now"
          description="Establishes a baseline and posts the current state."
          checked={runFirstCheck}
          onChange={setRunFirstCheck}
        />
        {error && <p className="text-xs text-danger">{error}</p>}
      </form>
    </Modal>
  );
}
