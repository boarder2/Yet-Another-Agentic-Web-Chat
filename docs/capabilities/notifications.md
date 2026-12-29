# Notifications

YAAWC notifies you about finished runs, scheduled runs, monitor updates, and pending approvals — in an in-app notification center and, while notifications are enabled, as browser desktop notifications. The feature is off by default; **Settings → Notifications** is its one switch. The bell sits in the desktop sidebar beside Help and Settings, and in the mobile bottom bar.

## Turning notifications on and off

Notifications are off by default, and the setting syncs across devices like other settings.

- **While off, YAAWC records nothing** — no notification-center entries and no desktop notifications. Anything already collected before you turned it off stays in the center until you read or clear it.
- **Enabling starts collecting from that point** — nothing is backfilled for the time it was off. Enabling also asks the browser for permission if you have not decided yet.

## What notifies

While notifications are enabled, these events are recorded:

- **Finished runs** — a chat run that completes or fails. A run you stop yourself does not notify, and neither does a run you were watching (a subscriber was connected when it completed); a steered conversation that continues into a follow-up turn notifies once, at its terminal turn.
- **Scheduled runs** — a scheduled task that finishes or fails; the notification opens its run chat.
- **Monitor updates** — a check that posts an update to a monitor's main chat. Silent, skipped, and failed checks notify nothing.
- **Pending approvals** — a run paused for your answer: a question, code execution, a workspace or skill edit, a schedule or monitor change, an MCP call, or a page read. Answering, rejecting, stopping, or losing the approval (for example to a server restart) removes its notification from the inbox, so the center never offers an approval that is no longer waiting.

Opening a chat on any surface — including the browser-extension sidebar — clears its finished-run and monitor-update notifications: the act of opening is the act of reading, whether or not a run is live. When one arrives for a chat already on screen with no run streaming, the chat reloads to show the result and the notification clears; what you have typed, attached, or selected in the composer stays. A pending approval that the open chat is not showing appears the same way. A chat in a hidden tab does not count as watched, so a run that finishes there still notifies. The extension sidebar's chat for an inactive browser tab does count, because it stays connected to answer page reads: a run that finishes there does not notify.

Clicking a notification marks it read and opens the relevant chat; monitor notifications open the monitor's main chat.

## Desktop notifications

A desktop notification appears only when notifications are enabled, the browser granted permission, the notification is unread, and you are not already looking at YAAWC:

- None appears while any YAAWC tab or window in the browser is focused, and one held back this way is not shown later; it stays in the center.
- A visible window showing the chat counts as watching it, even when that window is not focused, so that chat's notifications do not appear.
- Tabs that cannot reach each other — in a browser without cross-tab messaging, or where the extension sidebar's storage is kept separate — each judge only by themselves.

How they behave:

- A page load never bursts past notifications: only notifications that arrive after the load are shown.
- Each notification is shown at most once per browser; how far it has got is remembered on that device only.
- Clicking a desktop notification focuses YAAWC, marks the notification read, and opens the relevant chat — the same as clicking its row in the center.
- Notifications for the same chat replace each other instead of stacking, leaving the newest; those without a chat stand alone. While the YAAWC tab that showed it stays open, a desktop notification closes once its inbox entry is read or removed (by opening the chat, clearing, or deleting the chat).

## Notification center

The bell shows the unread count and the latest notifications, newest first, with a dot on unread ones. The center is a server-side store shared across your devices and displays up to the 50 most recent notifications: read notifications are deleted after 30 days (checked whenever a new notification is recorded), and unread notifications are kept until you mark them read or clear the center. The 50-row cap counts only live rows — settled-approval rows are deleted, not merely hidden. The bell and its unread count leave out the chat open on that page; any of its notifications still in the inbox return when you leave it. Marking one read on a device marks it read everywhere. Deleting a chat removes its notifications from the center. **Mark all read** and **Clear** are in its footer, act on the whole inbox, and work while notifications are off. The bell is always present — in the desktop sidebar and the mobile bottom bar; its unread badge appears only while something is unread.

Notification titles come from chat titles, schedule labels, monitor titles, and approval kinds; private chats get a generic title instead of their own. Bodies are short YAAWC-generated lines — never answer content.
