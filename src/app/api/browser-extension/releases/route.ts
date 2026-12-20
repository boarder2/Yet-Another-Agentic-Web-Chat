import { NextResponse } from 'next/server';
import { latestReleaseVersion } from '@/lib/browserExtension/releases';

export async function GET() {
  return NextResponse.json({ version: await latestReleaseVersion() });
}
