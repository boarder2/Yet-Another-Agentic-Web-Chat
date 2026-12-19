import {
  CAPTURE_MAX_BYTES,
  createPageCapture,
  isCapturableUrl,
} from '@/lib/browserExtension/captures';
import { parseCapturePayload } from '@/lib/browserExtension/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const tooLarge = () =>
  Response.json(
    { error: 'This page is too large to attach (10 MiB limit).' },
    { status: 413 },
  );

export const POST = async (req: Request) => {
  if (Number(req.headers.get('content-length')) > CAPTURE_MAX_BYTES) {
    return tooLarge();
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > CAPTURE_MAX_BYTES) return tooLarge();

  let payload;
  try {
    payload = parseCapturePayload(JSON.parse(raw));
  } catch {
    payload = null;
  }
  if (!payload) {
    return Response.json({ error: 'Invalid page capture' }, { status: 400 });
  }
  if (!isCapturableUrl(payload.url)) {
    return Response.json(
      { error: 'Only http(s) pages can be captured' },
      { status: 400 },
    );
  }

  try {
    const { id, url, title, markdown, truncated } = createPageCapture(payload);
    return Response.json({ id, url, title, chars: markdown.length, truncated });
  } catch (err) {
    console.error('[page-captures] extraction failed:', err);
    return Response.json(
      { error: 'Could not extract this page' },
      { status: 500 },
    );
  }
};
