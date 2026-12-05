import { useState } from "react";
import PageHead from "../../components/PageHead.jsx";
import Status from "../../components/Status.jsx";
import { usePeg } from "../../state/PegboardContext.jsx";
import { voiceProfile } from "../../data/mock.js";

export default function Settings() {
  const { ui, patchUi } = usePeg();
  const [voiceStatus, setVoiceStatus] = useState({ text: "", warn: false });
  const [draft, setDraft] = useState(voiceProfile);
  const [saved, setSaved] = useState(voiceProfile);
  const dirty = draft !== saved;
  const [mailStatus, setMailStatus] = useState({ text: "", warn: false });

  return (
    <>
      <PageHead title="Settings" sub="Your voice profile and email notifications." />
      <div className="settings">
        <section className="section" aria-labelledby="vp-h">
          <h2 id="vp-h">Voice profile</h2>
          <p className="lead">The tone and delivery notes that scripts and voice direction read from.</p>
          <div className="field">
            <label htmlFor="vp">Profile</label>
            <textarea id="vp" rows={11} value={draft}
                      onChange={e => { setDraft(e.target.value); if (voiceStatus.text) setVoiceStatus({ text: "", warn: false }); }}></textarea>
          </div>
          <div>
            <button type="button" className={`btn btn-primary${dirty ? " has-dot" : ""}`}
                    onClick={() => { setSaved(draft); setVoiceStatus({ text: "Saved. This is a preview, so nothing was written to disk.", warn: false }); }}>
              Save profile
              {dirty && <><span className="dot" aria-hidden="true"></span><span className="sr-only"> (unsaved changes)</span></>}
            </button>
          </div>
          <Status id="voice-status" text={voiceStatus.text} warn={voiceStatus.warn} />
        </section>
        <section className="section" aria-labelledby="em-h">
          <h2 id="em-h">Email notifications</h2>
          <p className="lead">An email arrives when new prompts are ready to fulfil.</p>
          <p className="state-line" id="mail-state"><i></i><span>Not connected. Nothing will be sent in this prototype.</span></p>
          <label className="check">
            <input type="checkbox" id="notify" checked={ui.settings.notify}
                   onChange={e => {
                     patchUi("settings", { notify: e.target.checked });
                     setMailStatus({
                       text: e.target.checked ? "Notifications on. They will start once email is connected." : "Notifications off.",
                       warn: false
                     });
                   }} />
            <span><strong>Email me when new prompts are ready</strong><br /><span className="lead">Applies once SMTP is connected.</span></span>
          </label>
          <div className="row2">
            <div className="field"><label htmlFor="smtp">SMTP host</label><input type="text" id="smtp" placeholder="smtp.example.com" autoComplete="off" /></div>
            <div className="field"><label htmlFor="port">Port</label><input type="number" id="port" defaultValue={587} /></div>
          </div>
          <div className="field"><label htmlFor="sendto">Send to</label><input type="email" id="sendto" placeholder="you@example.com" autoComplete="off" /></div>
          <div>
            <button type="button" className="btn"
                    onClick={() => setMailStatus({ text: "Test email simulated. Nothing was sent.", warn: true })}>
              Send test email
            </button>
          </div>
          <Status id="mail-status" text={mailStatus.text} warn={mailStatus.warn} />
        </section>
      </div>
    </>
  );
}
