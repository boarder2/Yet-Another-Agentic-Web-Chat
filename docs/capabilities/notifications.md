# Notifications

YAAWC notifies you about finished runs, scheduled runs, monitor updates, and pending approvals — in an in-app notification center and, while notifications are enabled, as browser desktop notifications. The feature is off by default; **Settings → Notifications** is its one switch. The bell sits in the desktop sidebar beside Help and Settings, and in the mobile bottom bar.

## Turning notifications on and off

Notifications are off by default, and the setting syncs across devices like other settings.

- **While off, YAAWC records nothing** — no notification-center entries and no desktop notifications. Anything already collected before you turned it off stays in the center until you read or clear it.
- **Enabling starts collecting from that point** — nothing is backfilled for the time it was off. Enabling also asks the browser for permission if you have not decided yet.

## What notifies

While notifications are enabled, these events are recorded:

- **Finished runs** — a chat run that completes or fails. A run you stop yourself does not notify.
- **Scheduled runs** — a scheduled task that finishes or fails; the notification opens its run chat.
- **Monitor updates** — a check that posts an update to a monitor's main chat. Silent, skipped, and failed checks notify nothing.
- **Pending approvals** — a run paused for your answer: a question, code execution, a workspace or skill edit, a schedule or monitor change, an MCP call, or a page read. Answering, rejecting, stopping, or losing the approval (for example to a server restart) removes its notification, so the center never offers an approval that is no longer waiting.

Clicking a notification marks it read and opens the relevant chat; monitor notifications open the monitor's main chat.

## Desktop notifications

A desktop notification appears only when notifications are enabled, the browser granted permission, and the YAAWC window is not focused — a focused window already shows the result in the app.

- A page load never bursts past notifications: only notifications that arrive after the load are shown.
- Each notification is shown once per browser; which ones were shown is remembered on that device only.
- Clicking a desktop notification focuses YAAWC, marks the notification read, and opens the relevant chat — the same as clicking its row in the center.

## Notification center

The bell shows the unread count and the latest notifications, newest first, with a dot on unread ones. The center is a server-side store shared across your devices and displays up to the 50 most recent notifications: read notifications are deleted after 30 days (checked whenever a new notification is recorded), and unread notifications are kept until you mark them read or clear the center. Marking one read on a device marks it read everywhere. Deleting a chat removes its notifications from the center. **Mark all read** and **Clear** (empties the center) are in its footer and work while notifications are off. The bell is always present — in the desktop sidebar and the mobile bottom bar; its unread badge appears only while something is unread.

Notification titles come from chat titles, schedule labels, monitor titles, and approval kinds; private chats get a generic title instead of their own. Bodies are short YAAWC-generated lines — never answer content.
