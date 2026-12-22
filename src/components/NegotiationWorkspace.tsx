"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { onAuthStateChanged } from "firebase/auth";
import { arrayUnion, collection, doc, getDoc, onSnapshot, query, runTransaction, Timestamp, updateDoc, where } from "firebase/firestore";
import { Trash2 } from "lucide-react";
import { canDeleteMessage, deleteMessageText, visibleConversation } from "@/lib/negotiation-message";
import { Archive, ArrowDown, CalendarDays, Check, ChevronLeft, ClipboardCheck, MessageCircle, Home, Mail, MapPin, Phone, Search, Send, UserRound, X } from "lucide-react";
import { auth, db } from "@/lib/firebase";
import { isRemoteImageUrl } from "@/lib/cloudinary";
import PushNotificationSettings from "./PushNotificationSettings";
import ReportButton from "@/components/ReportButton";
import styles from "./NegotiationWorkspace.module.css";

type Draft = { message: string; offer: string; showOffer: boolean };
const emptyDraft: Draft = { message: "", offer: "", showOffer: false };

type Role = "buyer" | "broker";
type Status = "active" | "accepted" | "rejected";
type Message = { id: string; senderId: string; senderRole: Role; text: string; offerAmount?: number; createdAt?: Timestamp; deleted?: boolean };
type ContactDetails = { name?: string; email?: string; phone?: string };
type ViewingDetails = { scheduledFor?: string; location?: string; notes?: string; scheduledBy?: string; updatedAt?: Timestamp };
type DealChecklist = { viewingCompleted?: boolean; documentsPrepared?: boolean; finalAgreementSigned?: boolean };
type Negotiation = {
  id: string;
  propertyId: string;
  propertyTitle?: string;
  listingPrice?: string | number;
  buyerId: string;
  buyerName?: string;
  brokerId: string;
  brokerName?: string;
  status?: Status;
  messages?: Message[];
  updatedAt?: Timestamp;
  agreedPrice?: number;
  buyerContact?: ContactDetails;
  brokerContact?: ContactDetails;
  viewing?: ViewingDetails;
  dealChecklist?: DealChecklist;
  archivedBy?: string[];
  clearedThrough?: Record<string, number>;
};

const money = (value?: string | number) => value === undefined || value === "" ? "Not provided" : `₱${Number(value).toLocaleString("en-PH")}`;

export default function NegotiationWorkspace({ role }: { role: Role }) {
  const [userId, setUserId] = useState("");
  const [items, setItems] = useState<Negotiation[]>([]);
  const [profilePictures, setProfilePictures] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[selectedId] ?? emptyDraft;
  const {message, offer} = draft;
  const updateDraft = (changes: Partial<Draft>) => {
    setDrafts(current => ({ ...current, [selectedId]: { ...(current[selectedId] ?? emptyDraft), ...changes } }));
  };
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const historyRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const [showLatest, setShowLatest] = useState(false);

  useEffect(() => onAuthStateChanged(auth, (user) => {
    setUserId(user?.uid ?? "");
    if (!user) setLoading(false);
  }), []);

  useEffect(() => {
    if (!userId) return;
    const participantQuery = query(
      collection(db, "negotiations"),
      where(role === "buyer" ? "buyerId" : "brokerId", "==", userId),
    );
    let requested = new URLSearchParams(window.location.search).get("chat");
    return onSnapshot(participantQuery, (snapshot) => {
      const records = snapshot.docs
        .map((item) => ({ id: item.id, ...item.data() } as Negotiation))
        .filter((item) => !item.archivedBy?.includes(userId))
        .map(item => visibleConversation(item, userId))
        .filter((item): item is Negotiation => item !== null)
        .sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
      setItems(records);
      if (requested && records.some(item => item.id === requested)) {
        setSelectedId(requested);
        setMobileChatOpen(true);
        requested = null;
      } else setSelectedId((current) => current && records.some((item) => item.id === current) ? current : records[0]?.id ?? "");
      setLoading(false);
    }, (snapshotError) => {
      console.error("Unable to load negotiations:", snapshotError);
      setError("Unable to load negotiations. Check your Firestore permissions.");
      setLoading(false);
    });
  }, [role, userId]);

  useEffect(() => {
    const participantIds = [...new Set(items
      .map((item) => role === "buyer" ? item.brokerId : item.buyerId)
      .filter((id) => id && profilePictures[id] === undefined))];
    if (!participantIds.length) return;

    let cancelled = false;
    void Promise.all(participantIds.map(async (id) => {
      try {
        const snapshot = await getDoc(doc(db, "users", id));
        const profile = snapshot.data();
        const photo = isRemoteImageUrl(profile?.profilePicture)
          ? profile.profilePicture
          : isRemoteImageUrl(profile?.profilePhoto) ? profile.profilePhoto : "";
        return [id, photo] as const;
      } catch (profileError) {
        console.warn("Unable to load negotiation participant photo:", profileError);
        return [id, ""] as const;
      }
    })).then((entries) => {
      if (!cancelled) setProfilePictures((current) => ({ ...current, ...Object.fromEntries(entries) }));
    });

    return () => { cancelled = true; };
  }, [items, profilePictures, role]);

  const selected = useMemo(() => items.find((item) => item.id === selectedId) ?? null, [items, selectedId]);
  useEffect(() => {
    const latest = selected?.messages?.at(-1);
    if (!userId || !selected || !latest || latest.senderId === userId) return;
    const desktop = window.matchMedia("(min-width: 801px)");
    const markRead = () => {
      if (document.hidden || (!desktop.matches && !mobileChatOpen)) return;
      const key = `${role}-notifications-read:${userId}`;
      const id = `chat:${selected.id}:${latest.id ?? selected.messages?.length}`;
      try {
        const ids = JSON.parse(localStorage.getItem(key) ?? "[]");
        if (Array.isArray(ids) && !ids.includes(id)) localStorage.setItem(key, JSON.stringify([...ids, id]));
      } catch {
        // Browsers may block local storage in private sessions.
      }
    };
    markRead();
    document.addEventListener("visibilitychange", markRead);
    desktop.addEventListener("change", markRead);
    return () => {
      document.removeEventListener("visibilitychange", markRead);
      desktop.removeEventListener("change", markRead);
    };
  }, [mobileChatOpen, role, selected, userId]);

  const filteredItems = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter((item) => !term || `${item.propertyTitle ?? ""} ${item.buyerName ?? ""} ${item.brokerName ?? ""}`.toLowerCase().includes(term));
  }, [items, search]);
  const latestOfferMessage = selected?.messages?.filter((item) => item.offerAmount).at(-1);
  const latestOffer = latestOfferMessage?.offerAmount;

  const scrollToLatest = () => {
    const box = historyRef.current;
    if (box) box.scrollTop = box.scrollHeight;
    followRef.current = true;
    setShowLatest(false);
  };

  useEffect(() => {
    const frame = window.requestAnimationFrame(scrollToLatest);
    return () => window.cancelAnimationFrame(frame);
  }, [selectedId, mobileChatOpen]);

  useEffect(() => {
    const box = historyRef.current;
    if (!box) return;
    const observer = new ResizeObserver(() => {
      if (followRef.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(box);
    const frame = window.requestAnimationFrame(() => {
      if (followRef.current) box.scrollTop = box.scrollHeight;
    });
    return () => { observer.disconnect(); window.cancelAnimationFrame(frame); };
  }, [selectedId, selected?.messages?.length]);

  const deleteConversation = async () => {
    if (!selected || !userId || working) return;
    if (!window.confirm("Delete this entire conversation from your inbox? You won’t see this history again. The other person keeps their copy. Offers and agreements remain valid.")) return;
    const ref = doc(db, "negotiations", selected.id);
    const through = (selected.clearedThrough?.[userId] ?? 0) + (selected.messages?.length ?? 0);
    setWorking(true);
    setError("");
    try {
      await runTransaction(db, async transaction => {
        const chat = (await transaction.get(ref)).data() as Negotiation | undefined;
        if (!chat || auth.currentUser?.uid !== userId ||
            (role === "buyer" ? chat.buyerId : chat.brokerId) !== userId) {
          throw new Error("Conversation unavailable");
        }
        // Only clear what was visible at confirmation, even if a reply just arrived.
        transaction.update(ref, {
          clearedThrough: { ...chat.clearedThrough, [userId]: Math.max(through, chat.clearedThrough?.[userId] ?? 0) },
        });
      });
      updateDraft(emptyDraft);
      setMobileChatOpen(false);
    } catch {
      setError("Could not delete this conversation. Check your connection and try again.");
    } finally {
      setWorking(false);
    }
  };

  const deleteMessage = async (message: Message) => {
    if (!selected || working || !canDeleteMessage(message, userId)) return;
    if (!window.confirm("Delete this message for both participants? This cannot be undone.")) return;
    setWorking(true);
    setError("");
    try {
      const ref = doc(db, "negotiations", selected.id);
      await runTransaction(db, async transaction => {
        const chat = (await transaction.get(ref)).data() as Negotiation | undefined;
        if (!chat || auth.currentUser?.uid !== userId ||
            (role === "buyer" ? chat.buyerId : chat.brokerId) !== userId) {
          throw new Error("Conversation unavailable");
        }
        transaction.update(ref, { messages: deleteMessageText(chat.messages ?? [], message.id, userId) });
      });
    } catch {
      setError("Could not delete this message. Check your connection and try again.");
    } finally {
      setWorking(false);
    }
  };

  const sendMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || !userId || working || (!message.trim() && !offer)) return;
    const offerAmount = offer ? Number(offer) : undefined;
    if (offer && (!Number.isFinite(offerAmount) || Number(offerAmount) <= 0)) {
      setError("Enter a valid offer amount.");
      return;
    }
    scrollToLatest();
    setWorking(true);
    setError("");
    try {
      await updateDoc(doc(db, "negotiations", selected.id), {
        messages: arrayUnion({
          id: crypto.randomUUID(),
          senderId: userId,
          senderRole: role,
          text: message.trim() || (role === "buyer" ? "I would like to make an offer." : "Here is my counteroffer."),
          ...(offerAmount ? { offerAmount } : {}),
          createdAt: Timestamp.now(),
        }),
        updatedAt: Timestamp.now(),
      });
      updateDraft(emptyDraft);
    } catch (sendError) {
      console.error("Unable to send negotiation message:", sendError);
      setError("Your message could not be sent.");
    } finally {
      setWorking(false);
    }
  };

  const setStatus = async (status: "accepted" | "rejected") => {
    if (!selected || working || (status === "rejected" && role !== "broker")) return;
    if (role === "buyer" && (status !== "accepted" || latestOfferMessage?.senderRole !== "broker")) return;
    setWorking(true);
    setError("");
    try {
      let contactChanges = {};
      if (status === "accepted") {
        const [buyerSnapshot, brokerSnapshot] = await Promise.all([
          getDoc(doc(db, "users", selected.buyerId)),
          getDoc(doc(db, "users", selected.brokerId)),
        ]);
        const buyer = buyerSnapshot.data();
        const broker = brokerSnapshot.data();
        contactChanges = {
          buyerContact: { name: selected.buyerName || buyer?.name || "Buyer", email: buyer?.email || "", phone: buyer?.phone || "" },
          brokerContact: { name: selected.brokerName || broker?.name || "Broker", email: broker?.email || "", phone: broker?.phone || "" },
          dealChecklist: selected.dealChecklist ?? { viewingCompleted: false, documentsPrepared: false, finalAgreementSigned: false },
        };
      }
      await updateDoc(doc(db, "negotiations", selected.id), {
        status,
        updatedAt: Timestamp.now(),
        ...contactChanges,
        ...(status === "accepted" ? {
          acceptedBy: userId,
          acceptedByRole: role,
          agreedPrice: latestOffer ?? null,
          acceptedAt: Timestamp.now(),
        } : {}),
      });
    } catch (statusError) {
      console.error("Unable to update negotiation:", statusError);
      setError("The negotiation status could not be updated.");
    } finally {
      setWorking(false);
    }
  };

  const contact = (item: Negotiation) => role === "buyer"
    ? { id: item.brokerId, name: item.brokerName || "Property broker" }
    : { id: item.buyerId, name: item.buyerName || "Buyer" };
  const person = selected && contact(selected);
  const active = (selected?.status ?? "active") === "active";
  const offerLabel = role === "buyer" ? "Make an offer" : "Counteroffer";

  return (
    <main className={styles.workspace} aria-label="Negotiations">
      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 bg-red-50 px-4 py-2 text-sm text-red-700">
          {error}
          <button aria-label="Dismiss error" onClick={() => setError("")}><X size={18} /></button>
        </div>
      )}
      <div className={styles.layout} data-open={mobileChatOpen && !!selected}>
        <aside className={styles.inbox} aria-label="Conversations">
          <div className="px-4 pb-3 pt-5">
            <div className="flex items-center justify-between">
              <h1 className="text-2xl font-bold tracking-tight">Chats</h1>
              {userId && <PushNotificationSettings compact />}
            </div>
            <label className={styles.search}>
              <Search size={17} aria-hidden />
              <input type="search" aria-label="Search negotiations" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search chats" />
            </label>
          </div>
          <div className={styles.threads}>
            {loading ? <p className={styles.muted} role="status">Loading chats…</p> : filteredItems.map(item => {
              const last = item.messages?.at(-1);
              const participant = contact(item);
              const time = item.updatedAt?.toDate?.() ?? last?.createdAt?.toDate?.();
              const preview = last?.offerAmount ? money(last.offerAmount) : last?.text;
              return (
                <button key={item.id} className={styles.thread} aria-current={selectedId === item.id}
                  onClick={() => { setSelectedId(item.id); setMobileChatOpen(true); setError(""); }}>
                  <ParticipantAvatar name={participant.name} photo={profilePictures[participant.id]} className="size-12" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <strong className="flex-1 truncate text-[15px]">{participant.name}</strong>
                      {time && <time className={styles.stamp}>{shortDate(time)}</time>}
                    </span>
                    <span className="block truncate text-xs">{item.propertyTitle || "Property"}</span>
                    <span className={styles.preview}>
                      {item.status === "accepted" ? "Agreed · " + money(item.agreedPrice)
                        : item.status === "rejected" ? "Offer declined"
                        : last?.deleted ? "Message deleted"
                        : (last?.senderId === userId ? "You: " : "") + (preview || "No messages yet")}
                    </span>
                  </span>
                </button>
              );
            })}
            {!loading && !filteredItems.length && (
              <div className={styles.muted}>
                <p>{items.length ? "No matching chats" : "No conversations yet"}</p>
                {!items.length && role === "buyer" && <Link className="mt-3 inline-block font-semibold underline" href="/buyer/properties">Browse properties</Link>}
              </div>
            )}
          </div>
        </aside>

        {selected && person ? (
          <section className={styles.chat} aria-label={person.name}>
            <header className={styles.header}>
              <button className={styles.back} aria-label="Back to messages" onClick={() => setMobileChatOpen(false)}><ChevronLeft size={24} /></button>
              <ParticipantAvatar name={person.name} photo={profilePictures[person.id]} className="size-10" />
              <div className="min-w-0 flex-1">
                <h2 className="truncate font-semibold">{person.name}</h2>
                <Link className={styles.property} href={role === "buyer" ? `/buyer/properties/${selected.propertyId}` : "/broker/properties"}>
                  <Home size={13} aria-hidden />
                  <span className="truncate">{selected.propertyTitle || "View property"}</span>
                  {selected.listingPrice != null && selected.listingPrice !== "" && (
                    <span className="shrink-0">· <span className="sr-only">Listing price </span>{money(selected.listingPrice)}</span>
                  )}
                </Link>
              </div>
              <button type="button" className={styles.deleteMessage} aria-label="Delete conversation"
                title="Delete conversation" disabled={working} onClick={() => void deleteConversation()}>
                <Trash2 size={19} />
              </button>
              <ReportButton key={selected.id} reporterRole={role} targetType="user" targetId={person.id} reportedUserId={person.id}
                targetLabel={person.name} propertyId={selected.propertyId} negotiationId={selected.id} iconOnly className={styles.report} />
            </header>

            <div className={styles.history} role="log" aria-label="Messages" ref={historyRef}
              onScroll={event => {
                const box = event.currentTarget;
                followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 70;
                setShowLatest(!followRef.current);
              }}>
              {!selected.messages?.length && <p className={styles.muted}>No messages yet</p>}
              {selected.messages?.map((item, index, messages) => {
                const mine = item.senderId === userId;
                const date = item.createdAt?.toDate?.();
                const previous = messages[index - 1];
                const previousDate = previous?.createdAt?.toDate?.();
                const divider = date && (!previousDate || date.toDateString() !== previousDate.toDateString() || date.getTime() - previousDate.getTime() > 900000);
                const grouped = !divider && previous?.senderId === item.senderId;
                const isOffer = !!item.offerAmount;
                const actionable = active && isOffer && item === latestOfferMessage && (role === "broker" || item.senderRole === "broker");
                return (
                  <div key={item.id}>
                    {divider && <div className={styles.divider}><time>{dateLabel(date)} · {clockTime(date)}</time></div>}
                    <div className={styles.line} data-mine={mine} data-grouped={grouped}>
                      {!mine && <ParticipantAvatar name={person.name} photo={profilePictures[person.id]} className={`size-7 text-xs ${grouped ? "invisible" : ""}`} />}
                      {canDeleteMessage(item, userId) && (
                        <button type="button" className={styles.deleteMessage} aria-label="Delete message for everyone"
                          title="Delete message for everyone" disabled={working} onClick={() => void deleteMessage(item)}>
                          <Trash2 size={16} />
                        </button>
                      )}
                      <div className={styles.bubble} data-offer={isOffer} title={date?.toLocaleString("en-PH")}>
                        <span className="sr-only">{mine ? "You" : person.name}: {date && clockTime(date)}</span>
                        {isOffer && <div className={styles.price}>
                          <span>{item.senderRole === "broker" ? "Counteroffer" : "Offer"}</span>
                          <strong>{money(item.offerAmount)}</strong>
                        </div>}
                        {item.deleted && !isOffer ? <em>Message deleted</em> :
                          (!isOffer || !["I would like to make an offer.", "Here is my counteroffer."].includes(item.text)) && <p>{item.text}</p>}
                        {actionable && (
                          <div className={styles.actions}>
                            <button type="button" disabled={working} onClick={() => void setStatus("accepted")}>Accept</button>
                            {role === "broker" && <button type="button" disabled={working} onClick={() => void setStatus("rejected")}>Decline</button>}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            {showLatest && <button className={styles.latest} aria-label="Jump to latest message" onClick={scrollToLatest}><ArrowDown size={18} /></button>}

            {active ? (
              <form className={styles.composer} onSubmit={sendMessage}>
                {draft.showOffer && (
                  <label className={styles.amount}>
                    {offerLabel}
                    <span>₱</span>
                    <input type="number" inputMode="numeric" min="1" aria-label={role === "buyer" ? "Offer amount in pesos" : "Counteroffer amount in pesos"}
                      autoFocus value={offer} onChange={event => updateDraft({offer: event.target.value})} placeholder="Amount" disabled={working} />
                    <button type="button" aria-label="Remove offer" disabled={working} onClick={() => updateDraft({offer: "", showOffer: false})}><X size={17} /></button>
                  </label>
                )}
                <div className={styles.entry}>
                  <button type="button" className={styles.peso} aria-label={offerLabel} title={offerLabel} aria-expanded={draft.showOffer}
                    disabled={working} onClick={() => updateDraft({showOffer: !draft.showOffer, offer: ""})}>₱</button>
                  <textarea key={selected.id} rows={1} aria-label="Message" value={message} readOnly={working} placeholder="Message"
                    onChange={event => updateDraft({message: event.target.value})}
                    onKeyDown={event => {
                      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) {
                        event.preventDefault();
                        event.currentTarget.form?.requestSubmit();
                      }
                    }} />
                  <button type="submit" aria-label="Send message" disabled={working || (!message.trim() && !offer)} className={styles.send}><Send size={20} /></button>
                </div>
              </form>
            ) : selected.status === "accepted"
              ? <PostAgreementPanel key={selected.id} negotiation={selected} userId={userId} onError={setError} />
              : <p className={styles.muted}>Offer declined</p>}
          </section>
        ) : <div className={styles.empty}><MessageCircle size={48} strokeWidth={1.4} /><span>Negotiations</span></div>}
      </div>
    </main>
  );
}

function clockTime(date: Date) {
  return date.toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" });
}

function dateLabel(date: Date) {
  return date.toDateString() === new Date().toDateString() ? "Today"
    : date.toLocaleDateString("en-PH", {month: "short", day: "numeric", year: "numeric"});
}

function shortDate(date: Date) {
  return dateLabel(date) === "Today" ? clockTime(date) : date.toLocaleDateString("en-PH", {month: "short", day: "numeric"});
}

function ParticipantAvatar({ photo, name, className }: { photo?: string; name: string; className: string }) {
  const safePhoto = isRemoteImageUrl(photo) ? photo : "";
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  return <span aria-hidden="true" style={safePhoto ? {backgroundImage: `url("${safePhoto}")`} : undefined}
    className={`${styles.avatar} ${className}`}>{!safePhoto && initials}</span>;
}

function PostAgreementPanel({ negotiation, userId, onError }: { negotiation: Negotiation; userId: string; onError: (message: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [scheduledFor, setScheduledFor] = useState(negotiation.viewing?.scheduledFor ?? "");
  const [location, setLocation] = useState(negotiation.viewing?.location ?? "");
  const [notes, setNotes] = useState(negotiation.viewing?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const contactBackfillStarted = useRef(false);
  const checklist = negotiation.dealChecklist ?? {};
  const completedSteps = [checklist.viewingCompleted, checklist.documentsPrepared, checklist.finalAgreementSigned].filter(Boolean).length;

  useEffect(() => {
    if (contactBackfillStarted.current || (negotiation.buyerContact && negotiation.brokerContact)) return;
    contactBackfillStarted.current = true;

    const backfillContacts = async () => {
      try {
        const [buyerSnapshot, brokerSnapshot] = await Promise.all([
          getDoc(doc(db, "users", negotiation.buyerId)),
          getDoc(doc(db, "users", negotiation.brokerId)),
        ]);
        const buyer = buyerSnapshot.data();
        const broker = brokerSnapshot.data();
        const changes: Record<string, ContactDetails | Timestamp> = { updatedAt: Timestamp.now() };

        if (!negotiation.buyerContact) {
          changes.buyerContact = {
            name: negotiation.buyerName || buyer?.name || [buyer?.firstName, buyer?.lastName].filter(Boolean).join(" ") || "Buyer",
            email: buyer?.email || (auth.currentUser?.uid === negotiation.buyerId ? auth.currentUser.email ?? "" : ""),
            phone: buyer?.phone || "",
          };
        }
        if (!negotiation.brokerContact) {
          changes.brokerContact = {
            name: negotiation.brokerName || broker?.name || [broker?.firstName, broker?.lastName].filter(Boolean).join(" ") || "Broker",
            email: broker?.email || (auth.currentUser?.uid === negotiation.brokerId ? auth.currentUser.email ?? "" : ""),
            phone: broker?.phone || "",
          };
        }

        await updateDoc(doc(db, "negotiations", negotiation.id), changes);
      } catch (error) {
        console.error("Unable to backfill negotiation contacts:", error);
        contactBackfillStarted.current = false;
        onError("Contact details could not be loaded from the participant profiles.");
      }
    };

    void backfillContacts();
  }, [negotiation.brokerContact, negotiation.brokerId, negotiation.brokerName, negotiation.buyerContact, negotiation.buyerId, negotiation.buyerName, negotiation.id, onError]);

  const saveViewing = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!scheduledFor || !location.trim() || saving) return;
    setSaving(true);
    onError("");
    try {
      await updateDoc(doc(db, "negotiations", negotiation.id), {
        viewing: { scheduledFor, location: location.trim(), notes: notes.trim(), scheduledBy: userId, updatedAt: Timestamp.now() },
        updatedAt: Timestamp.now(),
      });
    } catch (error) {
      console.error("Unable to schedule viewing:", error);
      onError("The viewing schedule could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const toggleStep = async (field: keyof DealChecklist, current: boolean) => {
    if (saving) return;
    setSaving(true);
    onError("");
    try {
      await updateDoc(doc(db, "negotiations", negotiation.id), {
        [`dealChecklist.${field}`]: !current,
        updatedAt: Timestamp.now(),
      });
    } catch (error) {
      console.error("Unable to update transaction checklist:", error);
      onError("The transaction checklist could not be updated.");
    } finally {
      setSaving(false);
    }
  };

  const archiveConversation = async () => {
    if (completedSteps !== 3 || saving) return;
    if (!window.confirm("Remove this completed conversation from your inbox? The other participant will keep their copy.")) return;
    setSaving(true);
    onError("");
    try {
      await updateDoc(doc(db, "negotiations", negotiation.id), {
        archivedBy: arrayUnion(userId),
        updatedAt: Timestamp.now(),
      });
    } catch (error) {
      console.error("Unable to archive conversation:", error);
      onError("The completed conversation could not be archived.");
      setSaving(false);
    }
  };

  return <div className="border-t border-emerald-200 bg-white">
    <button aria-expanded={expanded} onClick={() => setExpanded(current => !current)} className="flex w-full items-center gap-2 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900">
      <Check size={18} /> Agreed · {money(negotiation.agreedPrice)}
      <span className="ml-auto text-xs">{expanded ? "Hide details" : "Next steps"}</span>
    </button>
    {expanded && <div className="max-h-[min(22rem,45dvh)] overflow-y-auto p-4 sm:p-5">
      <div className="grid gap-4 xl:grid-cols-[0.8fr_1.1fr_1fr]">
        <section className="rounded-2xl border border-slate-200 p-4"><div className="flex items-center gap-2"><UserRound size={17} className="text-blue-600" /><h3 className="text-sm font-semibold">Contacts</h3></div><div className="mt-4 space-y-4"><ContactCard label="Buyer" contact={negotiation.buyerContact} /><ContactCard label="Broker" contact={negotiation.brokerContact} /></div></section>

        <section className="rounded-2xl border border-slate-200 p-4"><div className="flex items-center gap-2"><CalendarDays size={17} className="text-blue-600" /><h3 className="text-sm font-semibold">Property viewing</h3></div>{negotiation.viewing?.scheduledFor && <div className="mt-3 rounded-xl bg-blue-50 p-3 text-xs text-blue-800"><p className="font-semibold">Scheduled for {new Date(negotiation.viewing.scheduledFor).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })}</p><p className="mt-1 flex items-center gap-1.5"><MapPin size={13} />{negotiation.viewing.location}</p>{negotiation.viewing.notes && <p className="mt-2 leading-5 text-blue-700">{negotiation.viewing.notes}</p>}</div>}<form onSubmit={saveViewing} className="mt-3 space-y-2"><input required type="datetime-local" value={scheduledFor} onChange={(event) => setScheduledFor(event.target.value)} className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 outline-none focus:border-slate-400" /><input required value={location} onChange={(event) => setLocation(event.target.value)} placeholder="Meeting place or property address" className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 outline-none focus:border-slate-400" /><textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Optional instructions" className="w-full resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-slate-400" /><button disabled={saving} className="w-full rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50">{saving ? "Saving..." : negotiation.viewing ? "Update viewing" : "Schedule viewing"}</button></form></section>

        <section className="rounded-2xl border border-slate-200 p-4"><div className="flex items-center justify-between"><div className="flex items-center gap-2"><ClipboardCheck size={17} className="text-blue-600" /><h3 className="text-sm font-semibold">Next steps</h3></div><span className="text-xs font-semibold text-slate-400">{completedSteps}/3</span></div><div className="mt-4 space-y-2"><ChecklistButton label="Property viewing completed" checked={Boolean(checklist.viewingCompleted)} disabled={saving} onClick={() => void toggleStep("viewingCompleted", Boolean(checklist.viewingCompleted))} /><ChecklistButton label="Requirements prepared" checked={Boolean(checklist.documentsPrepared)} disabled={saving} onClick={() => void toggleStep("documentsPrepared", Boolean(checklist.documentsPrepared))} /><ChecklistButton label="Final agreement signed offline" checked={Boolean(checklist.finalAgreementSigned)} disabled={saving} onClick={() => void toggleStep("finalAgreementSigned", Boolean(checklist.finalAgreementSigned))} /></div>{completedSteps === 3 ? <div className="mt-4 space-y-3"><div className="rounded-xl bg-emerald-50 p-3 text-xs font-semibold text-emerald-700">Handoff complete.</div><button onClick={() => void archiveConversation()} disabled={saving} className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"><Archive size={15} />Archive conversation</button><p className="text-center text-[10px] leading-4 text-slate-400">Only removes it from your inbox.</p></div> : <p className="mt-4 text-[11px] leading-5 text-slate-400">Payments and final signing happen outside LiBot.</p>}</section>
      </div>
    </div>}
  </div>;
}

function ContactCard({ label, contact }: { label: string; contact?: ContactDetails }) {
  return <div><p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</p><p className="mt-1 text-xs font-semibold text-slate-700">{contact?.name || `${label} contact`}</p><div className="mt-1 space-y-1 text-[11px] text-slate-500"><p className="flex items-center gap-1.5"><Mail size={12} />{contact?.email || "Email not provided"}</p><p className="flex items-center gap-1.5"><Phone size={12} />{contact?.phone || "Phone not provided"}</p></div></div>;
}

function ChecklistButton({ label, checked, disabled, onClick }: { label: string; checked: boolean; disabled: boolean; onClick: () => void }) {
  return <button onClick={onClick} disabled={disabled} className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition disabled:opacity-60 ${checked ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}><span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${checked ? "border-emerald-500 bg-emerald-500 text-white" : "border-slate-300"}`}>{checked && <Check size={13} />}</span>{label}</button>;
}
