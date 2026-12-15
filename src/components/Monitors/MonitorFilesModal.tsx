'use client';

import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { IconButton } from '@/components/ui/IconButton';
import FilesTab from '@/components/Workspaces/FilesTab';
import FileViewer from '@/components/Workspaces/FileViewer';
import type { FileScope } from '@/lib/workspaces/types';

/** The monitor's storage: its main chat's files, browsed and edited in place. */
export default function MonitorFilesModal({
  chatId,
  onClose,
}: {
  chatId: string;
  onClose: () => void;
}) {
  const scope: FileScope = { kind: 'chat', id: chatId };
  const [openFile, setOpenFile] = useState<{
    id: string;
    edit: boolean;
  } | null>(null);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Monitor storage"
      headerAccessory={
        openFile && (
          <IconButton
            icon={ArrowLeft}
            label="Back to files"
            onClick={() => setOpenFile(null)}
          />
        )
      }
    >
      {openFile ? (
        <FileViewer
          key={openFile.id}
          scope={scope}
          fileId={openFile.id}
          startEditing={openFile.edit}
        />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-fg-muted">
            The monitor keeps its notes here between checks. Edits apply to the
            next check.
          </p>
          <FilesTab
            scope={scope}
            onOpenFile={(id, edit) => setOpenFile({ id, edit: !!edit })}
          />
        </div>
      )}
    </Modal>
  );
}
