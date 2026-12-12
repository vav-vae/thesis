// A login URL may be shared or bookmarked. Only a recent notice written by
// the account guard in the current tab can describe an expired session.
const SESSION_NOTICE_KEY = "libot:session-notice";
const SESSION_NOTICE_MAX_AGE_MS = 2 * 60 * 1000;

export type SessionNotice = "session-expired" | "session-unverified";

type NoticeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function rememberSessionNotice(storage: NoticeStorage, notice: SessionNotice, now = Date.now()) {
  storage.setItem(SESSION_NOTICE_KEY, JSON.stringify({ notice, at: now }));
}

export function consumeSessionNotice(storage: NoticeStorage, now = Date.now()): SessionNotice | null {
  const raw = storage.getItem(SESSION_NOTICE_KEY);
  if (!raw) return null;
  storage.removeItem(SESSION_NOTICE_KEY);
  try {
    const value = JSON.parse(raw);
    if (!value || (value.notice !== "session-expired" && value.notice !== "session-unverified")) return null;
    if (typeof value.at !== "number" || now < value.at || now - value.at > SESSION_NOTICE_MAX_AGE_MS) return null;
    return value.notice;
  } catch {
    return null;
  }
}
