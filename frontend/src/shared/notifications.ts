export const DESKTOP_NOTIFICATIONS_KEY = "ui.desktop_notifications";

export function isDesktopNotificationsEnabled(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(DESKTOP_NOTIFICATIONS_KEY) === "true";
  } catch {
    return false;
  }
}

export function setDesktopNotificationsEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DESKTOP_NOTIFICATIONS_KEY, enabled ? "true" : "false");
    }
  } catch {
    /* ignore storage quota failures */
  }
}

export async function requestDesktopNotificationPermission(): Promise<
  "granted" | "denied" | "default" | "unsupported"
> {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "granted" || Notification.permission === "denied") {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission ?? "default";
  }
}

export interface SessionAttentionNotificationParams {
  title: string;
  body: string;
  sessionId: string;
  onSelect: (sessionId: string) => void;
}

export function notifySessionAttention({
  title,
  body,
  sessionId,
  onSelect,
}: SessionAttentionNotificationParams): void {
  if (!isDesktopNotificationsEnabled()) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  if (typeof document !== "undefined" && !document.hidden) return;
  try {
    const notice = new Notification(title, { body, tag: `session-${sessionId}` });
    notice.onclick = () => {
      if (typeof window !== "undefined") window.focus();
      onSelect(sessionId);
      notice.close();
    };
  } catch {
    /* ignore browser notification failures */
  }
}
