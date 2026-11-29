'use client';

import NewChatWindow from '@/components/NewChatWindow';
import { useWideWidth } from '@/components/Layout';
import { cn } from '@/lib/utils';
import { workspaceTabTitle } from '@/lib/tabTitle';
import { useWorkspace } from '@/lib/hooks/api/useWorkspaces';
import { useParams } from 'next/navigation';

export default function Page() {
  const params = useParams<{ id: string }>();
  const wide = useWideWidth();
  // The workspace layout's own title, so a blank chat hands the tab back to the
  // workspace rather than to the app default.
  const { data: workspace } = useWorkspace(params.id);

  return (
    <div className={cn(!wide && 'max-w-5xl lg:mx-auto mx-4')}>
      <NewChatWindow
        rootPath={`/workspaces/${params.id}/c/new`}
        workspaceId={params.id}
        tabTitle={
          workspace?.name ? workspaceTabTitle(workspace.name) : undefined
        }
      />
    </div>
  );
}
