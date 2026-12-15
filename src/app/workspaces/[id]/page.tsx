'use client';

import {
  FolderOpen,
  MessageSquare,
  FileText,
  Brain,
  Settings,
  BookOpen,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import FilesTab from '@/components/Workspaces/FilesTab';
import ChatsTab from '@/components/Workspaces/ChatsTab';
import InstructionsTab from '@/components/Workspaces/InstructionsTab';
import SettingsTab from '@/components/Workspaces/SettingsTab';
import WorkspaceMemoryTab from '@/components/Workspaces/WorkspaceMemoryTab';
import { Tabs } from '@/components/ui/Tabs';
import { ListEmptyState, ListLoading } from '@/components/ui/List';
import { useWorkspace } from '@/lib/hooks/api/useWorkspaces';

type TabId = 'chats' | 'files' | 'instructions' | 'memory' | 'settings';

const TABS: { id: TabId; label: string; icon: LucideIcon }[] = [
  { id: 'chats', label: 'Chats', icon: MessageSquare },
  { id: 'files', label: 'Files', icon: FileText },
  { id: 'instructions', label: 'Instructions', icon: BookOpen },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const WorkspaceDetailPage = () => {
  const params = useParams();
  const id = params.id as string;

  const { data: workspace, isLoading: loading } = useWorkspace(id);
  const [activeTab, setActiveTab] = useState<TabId>('chats');

  if (loading) {
    return <ListLoading layout="page" size={24} />;
  }

  if (!workspace) {
    return (
      <ListEmptyState
        layout="page"
        icon={FolderOpen}
        title="Workspace not found"
        action={
          <Link
            href="/workspaces"
            className="border border-transparent text-accent text-sm hover:underline focus-border-neutral"
          >
            Back to workspaces
          </Link>
        }
      />
    );
  }

  return (
    <div className="flex flex-col flex-1">
      {/* Mobile: full tab layout for all sections */}
      <div className="lg:hidden flex flex-col flex-1">
        <div className="border-b border-surface-2 bg-surface">
          <div className="max-w-screen-lg mx-auto px-4 sm:px-8">
            <Tabs
              className="overflow-x-auto py-2"
              activeKey={activeTab}
              items={TABS.map((tab) => ({
                key: tab.id,
                label: tab.label,
                icon: tab.icon,
                onClick: () => setActiveTab(tab.id),
              }))}
            />
          </div>
        </div>
        <div className="max-w-screen-lg mx-auto px-4 sm:px-8 py-6 w-full flex-1 overflow-auto">
          {activeTab === 'chats' && <ChatsTab workspaceId={id} />}
          {activeTab === 'files' && (
            <FilesTab scope={{ kind: 'workspace', id }} />
          )}
          {activeTab === 'instructions' && <InstructionsTab workspaceId={id} />}
          {activeTab === 'memory' && <WorkspaceMemoryTab workspaceId={id} />}
          {activeTab === 'settings' && <SettingsTab workspace={workspace} />}
        </div>
      </div>

      {/* Desktop: chat browser in main area (sidebar is provided by WorkspaceShell layout) */}
      <div className="hidden lg:block px-8 py-6">
        <ChatsTab workspaceId={id} />
      </div>
    </div>
  );
};

export default WorkspaceDetailPage;
