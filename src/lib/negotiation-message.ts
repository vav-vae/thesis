// Messages are appended in order. Individual deletions retain their position.
export function visibleConversation<T extends { messages?: unknown[]; clearedThrough?: Record<string, number> }>(
  chat: T, uid: string,
): T | null {
  const count = chat.clearedThrough?.[uid];
  if (count === undefined || !Number.isSafeInteger(count) || count < 0) return chat;
  if (!chat.messages || chat.messages.length <= count) return null;
  return { ...chat, messages: chat.messages.slice(count) };
}

type ChatMessage = {
  id: string;
  senderId: string;
  text: string;
  offerAmount?: number;
  deleted?: boolean;
};

export function canDeleteMessage(message: ChatMessage, uid: string) {
  return Boolean(uid && message.id && message.senderId === uid && !message.deleted && message.offerAmount == null);
}

// Keep the message ID and position stable for read receipts and concurrent replies.
export function deleteMessageText<T extends ChatMessage>(messages: T[], id: string, uid: string) {
  const index = messages.findIndex(message => message.id === id);
  if (index < 0 || messages.findLastIndex(message => message.id === id) !== index ||
      !canDeleteMessage(messages[index], uid)) throw new Error("Message unavailable");
  return messages.map((message, i) => i === index ? { ...message, text: "", deleted: true } : message);
}
