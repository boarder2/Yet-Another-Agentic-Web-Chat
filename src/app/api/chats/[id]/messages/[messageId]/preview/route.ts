import {
  DELETION_REJECTIONS,
  previewDeletion,
} from '@/lib/chat/messageDeletion';

/** The list a delete of this message would remove, for its confirmation dialog. */
export const GET = async (
  _req: Request,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) => {
  try {
    const { id, messageId } = await params;
    const result = previewDeletion(id, messageId);
    if (!result.ok) {
      const { status, error } = DELETION_REJECTIONS[result.reason];
      return Response.json({ error }, { status });
    }
    return Response.json(result.preview);
  } catch (err) {
    console.error('Error previewing message deletion for:', err);
    return Response.json({ error: 'An error has occurred.' }, { status: 500 });
  }
};
