const TTL_MS = 10 * 60_000;
const KEEP_EXCHANGES = 3;
const MAX_SESSIONS = 50;
const QUESTION_CHARS = 400;
const ANSWER_CHARS = 500;

interface Exchange {
  question: string;
  answer: string;
}

interface Session {
  exchanges: Exchange[];
  touchedAt: number;
}

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);

export class QuickSessions {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly now: () => number = Date.now) {}

  recall(id: string): string {
    this.sweep();
    const session = this.sessions.get(id);
    if (!session || session.exchanges.length === 0) return "";
    return session.exchanges.map((exchange) => `Lorenzo: ${exchange.question}\nJARVIS: ${exchange.answer}`).join("\n");
  }

  remember(id: string, question: string, answer: string): void {
    this.sweep();
    const session = this.sessions.get(id) ?? { exchanges: [], touchedAt: 0 };
    session.exchanges = [...session.exchanges, { question: clip(question, QUESTION_CHARS), answer: clip(answer, ANSWER_CHARS) }].slice(-KEEP_EXCHANGES);
    session.touchedAt = this.now();
    this.sessions.delete(id);
    this.sessions.set(id, session);
    while (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value as string);
  }

  private sweep(): void {
    const limit = this.now() - TTL_MS;
    for (const [id, session] of this.sessions) if (session.touchedAt < limit) this.sessions.delete(id);
  }
}
