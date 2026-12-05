import { deleteFrom, DELETION_REJECTIONS } from '@/lib/chat/messageDeletion';

export const DELETE = async (
  _req: Request,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) => {
  try {
    const { id, messageId } = await params;
    const result = deleteFrom(id, messageId);
    if (!result.ok) {
      const { status, error } = DELETION_REJECTIONS[result.reason];
      return Response.json({ error }, { status });
    }
    return Response.json({ artifactIds: result.preview.artifactIds });
  } catch (err) {
    console.error('Error deleting messages from:', err);
    return Response.json({ error: 'An error has occurred.' }, { status: 500 });
  }
};
