'use client';

import SettingToggleRow from '@/components/ui/SettingToggleRow';
import { Code2, Layers3, Quote, Type } from 'lucide-react';
import SettingsSection from '../components/SettingsSection';

export default function AutomationSection({
  automaticSuggestions,
  onToggle,
  autoTitleEnabled,
  onToggleAutoTitle,
  citationPassagesEnabled,
  onToggleCitationPassages,
  codeExecutionAutoRun,
  codeExecutionAvailable,
  codeExecutionSaving,
  onToggleCodeExecutionAutoRun,
}: {
  automaticSuggestions: boolean;
  onToggle: (checked: boolean) => void;
  autoTitleEnabled: boolean;
  onToggleAutoTitle: (checked: boolean) => void;
  citationPassagesEnabled: boolean;
  onToggleCitationPassages: (checked: boolean) => void;
  codeExecutionAutoRun: boolean;
  codeExecutionAvailable: boolean;
  codeExecutionSaving: boolean;
  onToggleCodeExecutionAutoRun: (checked: boolean) => void;
}) {
  return (
    <SettingsSection title="Automation">
      <div className="flex flex-col space-y-4">
        <SettingToggleRow
          icon={Layers3}
          className="p-3 rounded-surface bg-surface transition-colors duration-150 hover:bg-surface-2"
          label="Automatic Suggestions"
          description="Automatically show related suggestions after responses"
          checked={automaticSuggestions}
          onChange={onToggle}
        />
        <SettingToggleRow
          icon={Code2}
          className="p-3 rounded-surface bg-surface transition-colors duration-150 hover:bg-surface-2"
          label="Auto-run generated code"
          description={
            codeExecutionAvailable
              ? 'Run generated JavaScript without approving each request. Applies instance-wide.'
              : 'Unavailable because code execution is not enabled by the operator. Your saved preference is retained.'
          }
          checked={codeExecutionAutoRun}
          onChange={onToggleCodeExecutionAutoRun}
          disabled={!codeExecutionAvailable || codeExecutionSaving}
        />
        <SettingToggleRow
          icon={Type}
          className="p-3 rounded-surface bg-surface transition-colors duration-150 hover:bg-surface-2"
          label="Auto-generate chat titles"
          description="Automatically summarize new chats into a title. When off, a chat keeps its first message as its title."
          checked={autoTitleEnabled}
          onChange={onToggleAutoTitle}
        />
        <SettingToggleRow
          icon={Quote}
          className="p-3 rounded-surface bg-surface transition-colors duration-150 hover:bg-surface-2"
          label="Quote sources on citations"
          description="Show the closest matching passage when you point at a citation, and mark the citations that have one. When off, citations show the source's preview instead. Applies instance-wide."
          checked={citationPassagesEnabled}
          onChange={onToggleCitationPassages}
        />
      </div>
    </SettingsSection>
  );
}
