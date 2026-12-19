import type { BuildChatMessage } from "@jarvis/contracts";

/** The agent's questions the owner has not answered yet: those with options after his last message. */
export function openQuestions(messages: BuildChatMessage[]): BuildChatMessage[] {
  const lastOwner = messages.findLastIndex((message) => message.role === "owner");
  return messages.slice(lastOwner + 1).filter((message) => message.role === "assistant" && (message.options?.length ?? 0) > 0);
}

/** Whether a tap on an option already answers: a single question that takes one option. */
export function answersOnTap(questions: BuildChatMessage[]): boolean {
  return questions.length === 1 && questions[0]?.multiple !== true;
}

/** The question itself, without the notes under it. */
export function questionTitle(text: string): string {
  return text.split("\n\n")[0]!.trim();
}

/** What the owner's picks say, as his answer: the options of one question, or one line per question. */
export function answerText(questions: BuildChatMessage[], picks: Record<number, string[]>): string {
  const chosen = (question: BuildChatMessage) => (question.options ?? []).filter((option) => picks[question.id]?.includes(option)).join(", ");
  if (questions.length === 1) return chosen(questions[0]!);
  return questions.map((question) => `${questionTitle(question.text)} → ${chosen(question)}`).join("\n");
}

/** The next picks after tapping `option`: it replaces the pick of a single-choice question and toggles on a multiple one. */
export function togglePick(picks: Record<number, string[]>, question: BuildChatMessage, option: string): Record<number, string[]> {
  const current = picks[question.id] ?? [];
  if (!question.multiple) return { ...picks, [question.id]: [option] };
  return { ...picks, [question.id]: current.includes(option) ? current.filter((item) => item !== option) : [...current, option] };
}

interface Props {
  question: BuildChatMessage;
  picks: string[];
  /** The answer went out: the options stay visible but can no longer be tapped. */
  sent: boolean;
  online: boolean;
  onPick(option: string): void;
}

/** A question's answers to tap; several can be picked when the question takes more than one. */
export function QuestionOptions({ question, picks, sent, online, onPick }: Props) {
  const multiple = question.multiple === true;
  return (
    <div className="build-options" role="group" aria-label={multiple ? "Respuestas: podés elegir varias" : "Respuestas"} data-sent={sent}>
      {multiple && !sent && <p className="build-options-hint">Podés elegir varias.</p>}
      {question.options?.map((option) => (
        <button
          key={option}
          type="button"
          className="tone-pill build-option"
          aria-pressed={picks.includes(option)}
          disabled={!online || sent}
          onClick={() => onPick(option)}
        >
          {multiple && <span className="build-option-check" aria-hidden="true" />}
          {option}
        </button>
      ))}
    </div>
  );
}
