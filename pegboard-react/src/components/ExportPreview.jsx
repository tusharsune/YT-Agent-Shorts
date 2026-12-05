import { useState } from "react";

/* What a Batch export would contain, shown instead of a bare "ready" message. Nothing is saved. */
export default function ExportPreview({ preview, onClose }) {
  const [copied, setCopied] = useState(false);

  const copyAll = () => {
    const finish = () => { setCopied(true); setTimeout(() => setCopied(false), 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(preview.text).then(finish, finish);
    else finish();
  };

  return (
    <section className="preview" aria-label="Batch export preview">
      <div className="preview-head">
        <strong>{preview.name}</strong>
        <span className="grow">{`${preview.count} prompts. Preview only, no file was saved.`}</span>
        <button type="button" className="btn btn-small" onClick={copyAll}>{copied ? "Copied" : "Copy all"}</button>
        <button type="button" className="link-btn" onClick={onClose}>Close</button>
      </div>
      <pre tabIndex={0} aria-label="Export contents">{preview.text}</pre>
    </section>
  );
}
