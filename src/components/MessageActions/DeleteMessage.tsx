import { Trash } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import ConfirmModal from '@/components/ui/ConfirmModal';
import { IconButton } from '@/components/ui/IconButton';
import {
  useDeleteMessageFrom,
  useMessageDeletionPreview,
} from '@/lib/hooks/api/useMessageDeletion';
import type { DeletionPreview } from '@/lib/chat/messageDeletion';

type Item = DeletionPreview['items'][number];

/** A message snippet stands alone; generated history is named, so it is qualified. */
const KIND_LABEL: Record<Item['kind'], string | null> = {
  message: null,
  artifact: 'Artifact',
  image: 'Generated image',
};

const DeleteMessage = ({
  chatId,
  messageId,
  disabled = false,
  onDeleted,
}: {
  chatId: string;
  messageId: string;
  disabled?: boolean;
  /** Called with the ids of the artifacts the delete destroyed. */
  onDeleted: (deletedArtifactIds: string[]) => void;
}) => {
  const [open, setOpen] = useState(false);
  const preview = useMessageDeletionPreview(chatId, messageId, open);
  const remove = useDeleteMessageFrom();
  const close = () => !remove.isPending && setOpen(false);

  return (
    <>
      <IconButton
        icon={Trash}
        label="Delete message"
        tone="danger"
        disabled={disabled}
        onClick={() => setOpen(true)}
      />
      <ConfirmModal
        open={open}
        onClose={close}
        title="Delete message"
        loading={remove.isPending}
        body={
          <>
            <p>Removes this message and everything after it:</p>
            {preview.isLoading && <p>Checking what will be removed…</p>}
            {preview.isError && (
              <p className="text-danger">
                {preview.error instanceof Error
                  ? preview.error.message
                  : String(preview.error)}
              </p>
            )}
            {preview.data && (
              <>
                <ul className="list-disc space-y-1 pl-5">
                  {preview.data.items.map((item) => {
                    const kind = KIND_LABEL[item.kind];
                    return (
                      <li key={`${item.kind}-${item.id}`}>
                        {kind ? `${kind}: ${item.label}` : item.label}
                      </li>
                    );
                  })}
                </ul>
                {preview.data.more > 0 && <p>…and {preview.data.more} more.</p>}
              </>
            )}
            <p>This cannot be undone.</p>
          </>
        }
        onConfirm={() =>
          remove.mutate(
            { chatId, messageId },
            {
              onSuccess: (result) => {
                setOpen(false);
                onDeleted(result.artifactIds);
              },
              onError: (error) => toast.error(error.message),
            },
          )
        }
      />
    </>
  );
};

export default DeleteMessage;
