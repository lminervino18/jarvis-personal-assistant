/** The device's own speech synthesis: only the development test voice, never JARVIS's. */
export interface SystemVoice {
  /** Says `text`; `onEnd` runs once it finished or was cut. */
  speak(text: string, onEnd: () => void): void;
  cancel(): void;
}

/** Plain words for the system voice: no Markdown or code, links read as «el enlace». */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "el enlace")
    .replace(/[*_#>`|~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The browser's `speechSynthesis` in Spanish, when it has one. */
export function browserVoice(): SystemVoice | undefined {
  const synth = typeof window === "undefined" ? undefined : window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === "undefined") return undefined;
  return {
    speak(text, onEnd) {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "es-AR";
      utterance.onend = onEnd;
      utterance.onerror = onEnd;
      synth.speak(utterance);
    },
    cancel: () => synth.cancel(),
  };
}
