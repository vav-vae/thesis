const crypto = require("node:crypto");
const TARGETS = new Set(["/broker/calendar", "/buyer/calendar", "/buyer/negotiations", "/broker/negotiations", "/broker/profile"]);
const TYPES = new Set(["viewing-request", "viewing-approved", "viewing-declined", "viewing-rescheduled", "negotiation-started", "negotiation-update", "broker-verification"]);
const eventId = (type, source, recipient, version) => crypto.createHash("sha256").update(`${type}:${source}:${recipient}:${version}`).digest("hex");
function scheduleEvent(before, after) { if (!after) return null; const old = before && before.status; const status = after.status || "pending"; const type = !before ? "viewing-request" : status !== old ? ({ confirmed: "viewing-approved", rejected: "viewing-declined", cancelled: "viewing-declined", rescheduled: "viewing-rescheduled" }[status] || null) : null; if (!type) return null; const recipientId = type === "viewing-request" ? after.brokerId : after.buyerId; return recipientId && { type, recipientId, target: type === "viewing-request" ? "/broker/calendar" : "/buyer/calendar" }; }
function negotiationEvent(before, after, id) {
  const messages = after?.messages;
  const previousCount = before?.messages?.length ?? 0;
  if (!Array.isArray(messages) || messages.length <= previousCount) return null;
  const sender = messages.at(-1)?.senderId;
  const { buyerId, brokerId } = after;
  if (!buyerId || !brokerId || buyerId === brokerId) return null;
  const role = sender === buyerId ? "broker" : sender === brokerId ? "buyer" : null;
  if (!role || after.archivedBy?.includes(after[role + "Id"])) return null;
  const suffix = id ? "?chat=" + encodeURIComponent(id) : "";
  return { type: previousCount ? "negotiation-update" : "negotiation-started",
    recipientId: after[role + "Id"], target: "/" + role + "/negotiations" + suffix };
}
function verificationEvent(before, after, userId) { return after && before && after.role === "broker" && before.verificationStatus !== after.verificationStatus && ["verified", "rejected"].includes(after.verificationStatus) ? { type: "broker-verification", recipientId: userId, target: "/broker/profile" } : null; }
const validEvent = (event) => Boolean(event && TYPES.has(event.type) && (TARGETS.has(event.target) || (event.type.startsWith("negotiation-") && /^\/(buyer|broker)\/negotiations\?chat=[A-Za-z0-9_.!~*'()%-]+$/.test(event.target))));
module.exports = { eventId, scheduleEvent, negotiationEvent, verificationEvent, validEvent };
