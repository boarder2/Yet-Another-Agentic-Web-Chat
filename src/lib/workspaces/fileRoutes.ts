import { NextRequest, NextResponse } from 'next/server';
import {
  listFiles,
  createFile,
  getFileByName,
  readFileBytes,
  replaceFile,
  deleteFile,
  getFile,
  ConflictError,
} from './files';
import { hasNulByte } from './paths';
import type { FileScope } from './types';
import { ARTIFACT_CSP_HEADER } from '@/lib/artifacts/csp';

/**
 * Route handlers shared by every file scope's routes. `resolveScope` maps the
 * owner id in the URL to its scope, or null when that owner does not exist.
 */
type ResolveScope = (id: string) => Promise<FileScope | null>;

const MAX_BYTES = 10 * 1024 * 1024; // 10MB

const notFound = () =>
  NextResponse.json({ error: 'Not found' }, { status: 404 });

export function fileCollectionRoutes(resolveScope: ResolveScope) {
  return {
    async GET(
      _req: NextRequest,
      { params }: { params: Promise<{ id: string }> },
    ) {
      const scope = await resolveScope((await params).id);
      if (!scope) return notFound();
      return NextResponse.json({ files: await listFiles(scope) });
    },

    async POST(
      req: NextRequest,
      { params }: { params: Promise<{ id: string }> },
    ) {
      const scope = await resolveScope((await params).id);
      if (!scope) return notFound();

      const ct = req.headers.get('content-type') ?? '';
      let name: string;
      let mime: string | null;
      let bytes: Buffer;

      if (ct.startsWith('multipart/form-data')) {
        const fd = await req.formData();
        const f = fd.get('file');
        if (!(f instanceof File))
          return NextResponse.json({ error: 'file required' }, { status: 400 });
        if (f.size > MAX_BYTES)
          return NextResponse.json(
            { error: 'file too large' },
            { status: 413 },
          );
        name = (fd.get('name') as string | null) ?? f.name;
        mime = f.type || null;
        bytes = Buffer.from(await f.arrayBuffer());
      } else {
        const body = await req.json();
        if (typeof body.name !== 'string' || typeof body.content !== 'string') {
          return NextResponse.json(
            { error: 'name and content required' },
            { status: 400 },
          );
        }
        name = body.name;
        mime = body.mime ?? 'text/plain';
        bytes = Buffer.from(body.content, 'utf8');
        if (bytes.length > MAX_BYTES)
          return NextResponse.json(
            { error: 'content too large' },
            { status: 413 },
          );
      }

      if (await getFileByName(scope, name)) {
        return NextResponse.json(
          { error: 'name already exists' },
          { status: 409 },
        );
      }
      try {
        const row = await createFile({ scope, name, mime, bytes });
        return NextResponse.json({ file: row });
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'create failed';
        return NextResponse.json({ error: msg }, { status: 400 });
      }
    },
  };
}

type ItemContext = { params: Promise<{ id: string; fileId: string }> };

export function fileItemRoutes(resolveScope: ResolveScope) {
  const resolve = async ({ params }: ItemContext) => {
    const { id, fileId } = await params;
    return { scope: await resolveScope(id), fileId };
  };

  return {
    async GET(req: NextRequest, ctx: ItemContext) {
      const { scope, fileId } = await resolve(ctx);
      const result = scope ? await readFileBytes(scope, fileId) : null;
      if (!result) return notFound();
      const wantBytes = req.nextUrl.searchParams.get('raw') === 'true';
      if (wantBytes) {
        // Stored bytes can be agent-written HTML/SVG; the artifact sandbox keeps
        // them off this origin and off the network when opened directly.
        return new NextResponse(result.bytes as unknown as BodyInit, {
          headers: {
            'content-type': result.row.mime ?? 'application/octet-stream',
            'content-disposition': `inline; filename="${encodeURIComponent(result.row.name)}"`,
            'content-security-policy': ARTIFACT_CSP_HEADER,
            'x-content-type-options': 'nosniff',
          },
        });
      }
      const isBinary = hasNulByte(result.bytes);
      return NextResponse.json({
        file: result.row,
        content: isBinary ? null : result.bytes.toString('utf8'),
        isBinary,
      });
    },

    async PUT(req: NextRequest, ctx: ItemContext) {
      const { scope, fileId } = await resolve(ctx);
      const body = await req.json();
      if (typeof body.content !== 'string')
        return NextResponse.json(
          { error: 'content required' },
          { status: 400 },
        );
      if (typeof body.expectedSha !== 'string')
        return NextResponse.json(
          { error: 'expectedSha required' },
          { status: 400 },
        );
      if (!scope || !(await getFile(scope, fileId))) return notFound();
      const bytes = Buffer.from(body.content, 'utf8');
      if (bytes.length > MAX_BYTES)
        return NextResponse.json({ error: 'too large' }, { status: 413 });
      if (hasNulByte(bytes))
        return NextResponse.json(
          { error: 'cannot save binary content' },
          { status: 400 },
        );

      try {
        const row = await replaceFile({
          scope,
          fileId,
          bytes,
          expectedSha: body.expectedSha,
        });
        if (!row) return notFound();
        return NextResponse.json({ file: row });
      } catch (e) {
        if (e instanceof ConflictError) {
          return NextResponse.json(
            {
              error: 'File changed since it was loaded',
              currentSha: e.currentSha,
            },
            { status: 409 },
          );
        }
        throw e;
      }
    },

    async DELETE(_req: NextRequest, ctx: ItemContext) {
      const { scope, fileId } = await resolve(ctx);
      if (!scope || !(await deleteFile(scope, fileId))) return notFound();
      return NextResponse.json({ ok: true });
    },
  };
}
