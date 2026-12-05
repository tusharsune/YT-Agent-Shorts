export default function Status({ id, text, warn }) {
  return (
    <p className={`status${warn ? " warn" : ""}`} id={id} role="status" aria-live="polite">{text}</p>
  );
}
