/**
 * What a button under a notification does: `input` asks for words and sends them, `say` sends its
 * `words`, `open` opens `path` in the app, and `dismiss` only closes the notification. `input` and
 * `say` ask to unlock the iPhone first, since what they send are the owner's orders.
 */
export interface NotificationButton {
  id: string;
  title: string;
  kind: "input" | "say" | "open" | "dismiss";
  words?: string;
  path?: string;
  placeholder?: string;
  send?: string;
}

/** A set of buttons the server names in a notification (`buttons` in `apps/server/src/push/notification.ts`). */
export interface NotificationButtonSet {
  id: string;
  buttons: NotificationButton[];
}

const REPLY: NotificationButton = { id: "reply", title: "Responder", kind: "input", placeholder: "Escribile a JARVIS", send: "Mandar" };
const IGNORE: NotificationButton = { id: "ignore", title: "Ignorar", kind: "dismiss" };

/**
 * Every set of notification buttons the iPhone app knows. The web hands them to the app when it opens,
 * so a new button only needs a deploy. A set the app does not know yet shows no buttons.
 */
export const NOTIFICATION_BUTTONS: NotificationButtonSet[] = [
  { id: "jarvis.reply", buttons: [REPLY, IGNORE] },
  {
    id: "jarvis.reminder",
    buttons: [{ id: "snooze", title: "Posponer 10 minutos", kind: "say", words: "Posponé este recordatorio 10 minutos." }, REPLY, IGNORE],
  },
];
