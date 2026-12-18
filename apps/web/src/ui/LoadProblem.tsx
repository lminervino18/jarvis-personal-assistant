/** A list that could not load: what happened and a way to try again, the same on every screen. */
export function LoadProblem({ text, onRetry }: { text: string; onRetry(): void }) {
  return (
    <div className="build-empty" role="alert">
      <p>{text}</p>
      <button type="button" className="button" onClick={onRetry}>
        Reintentar
      </button>
    </div>
  );
}
