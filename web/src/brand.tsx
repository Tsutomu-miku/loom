export function LoomBrand({ title = "Loom" }: { title?: string }) {
  return (
    <span className="loom-brand">
      <img className="loom-mark" src="/brand/loom-mark.svg" alt="" />
      {title === "Loom" ? (
        <span className="loom-wordmark" role="img" aria-label="Loom" />
      ) : (
        <span className="loom-brand-title">{title}</span>
      )}
    </span>
  );
}
