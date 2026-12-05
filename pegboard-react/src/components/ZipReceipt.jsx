/* After a zip upload: which file landed on which prompt, and anything that did not match. */
export default function ZipReceipt({ receipt, onDismiss }) {
  const { zip, matched, unmatched } = receipt;
  return (
    <section className="receipt" aria-label="Zip upload receipt">
      <div className="receipt-head">
        <strong>
          {`Matched ${matched.length} ${matched.length === 1 ? "file" : "files"} from ${zip}`}
          {unmatched.length ? `, ${unmatched.length} not matched` : ""}
        </strong>
        <button type="button" className="link-btn" onClick={onDismiss}>Dismiss</button>
      </div>
      {matched.map(m => (
        <div className="rrow" key={m.id}>
          <span className="file">{m.file}</span>
          <span className="where">{`Scene ${m.scene}, ${m.type}, Ep ${m.ep}`}</span>
        </div>
      ))}
      {unmatched.map(u => (
        <div className="rrow miss" key={u.name}>
          <span className="file">{u.name}</span>
          <span className="where">{`${u.reason}. Upload it on its row instead.`}</span>
        </div>
      ))}
    </section>
  );
}
