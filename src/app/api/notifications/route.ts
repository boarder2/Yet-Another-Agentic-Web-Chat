import { NextResponse } from 'next/server';
import {
  clearNotifications,
  listNotifications,
  markNotificationsRead,
} from '@/lib/notifications/store';
import type { NotificationRecord } from '@/lib/notifications/types';

// Uses better-sqlite3 — Node runtime only (not edge).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function payload(notifications: NotificationRecord[]) {
  return NextResponse.json({
    notifications,
    unreadCount: notifications.filter((n) => !n.read).length,
  });
}

/** The inbox, newest first, with the unread count. */
export async function GET() {
  try {
    return payload(listNotifications());
  } catch (error) {
    console.error('[/api/notifications] list failed:', error);
    return NextResponse.json(
      { error: 'Failed to load notifications' },
      { status: 500 },
    );
  }
}

/** Mark the given ids read; absent or empty `ids` marks everything read. */
export async function POST(req: Request) {
  try {
    const body: unknown = await req.json().catch(() => ({}));
    let rawIds: unknown;
    if (typeof body === 'object' && body !== null && 'ids' in body) {
      rawIds = body.ids;
    }
    const ids = Array.isArray(rawIds)
      ? rawIds.filter((id): id is string => typeof id === 'string')
      : undefined;
    return payload(markNotificationsRead(ids));
  } catch (error) {
    console.error('[/api/notifications] mark-read failed:', error);
    return NextResponse.json(
      { error: 'Failed to mark notifications read' },
      { status: 500 },
    );
  }
}

/** Clear the whole inbox. */
export async function DELETE() {
  try {
    clearNotifications();
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[/api/notifications] clear failed:', error);
    return NextResponse.json(
      { error: 'Failed to clear notifications' },
      { status: 500 },
    );
  }
}
