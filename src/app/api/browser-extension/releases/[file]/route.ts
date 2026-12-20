import { NextRequest, NextResponse } from 'next/server';
import { isReleaseXpi, readReleaseFile } from '@/lib/browserExtension/releases';

// updates.json is what a self-signed build's update_url polls; each .xpi name
// carries its version, so it never changes once published.
const servedAs = (file: string) =>
  file === 'updates.json'
    ? { type: 'application/json', cache: 'no-cache' }
    : isReleaseXpi(file)
      ? {
          type: 'application/x-xpinstall',
          cache: 'public, max-age=31536000, immutable',
        }
      : null;

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  const served = servedAs(file);
  const body = served && (await readReleaseFile(file));
  if (!served || !body) {
    return NextResponse.json({ message: 'Not found' }, { status: 404 });
  }

  return new NextResponse(body, {
    headers: { 'Content-Type': served.type, 'Cache-Control': served.cache },
  });
}
