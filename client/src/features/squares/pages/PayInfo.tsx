import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../../auth/AuthProvider";
import { savePaymentHandles, squaresErrorOf } from "../api";
import { SquaresGate } from "../components/parts";

/** Same characters the profile endpoint accepts. */
const HANDLE = /^[@a-zA-Z0-9._+\- ]*$/;

function Form({ id }: { id: number }) {
  const nav = useNavigate();
  const { user, refresh } = useAuth();
  const [venmo, setVenmo] = useState(user?.venmoHandle ?? "");
  const [paypal, setPaypal] = useState(user?.paypalHandle ?? "");
  const [zelle, setZelle] = useState(user?.zelleHandle ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toBoard = () => nav(`/squares/${id}`, { replace: true });

  const clean = (v: string) => v.trim().replace(/^@/, "") || null;
  const bad = [venmo, paypal, zelle].some((v) => !HANDLE.test(v));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await savePaymentHandles({ venmoHandle: clean(venmo), paypalHandle: clean(paypal), zelleHandle: zelle.trim() || null });
      await refresh();
      toBoard();
    } catch (err) {
      setError(squaresErrorOf(err).message);
      setSaving(false);
    }
  }

  return (
    <div className="sq-page">
      <p className="sq-kicker">Optional · 1 step</p>
      <h1 className="sq-title">How should people pay you?</h1>
      <p className="sq-sub">If you win a quarter, the commissioner uses this to send your prize. Fill in any you use. All are optional.</p>
      <div className="sq-card">
        <label className="sq-field">Venmo
          <span className="sq-prefix">@<input value={venmo} maxLength={50} autoComplete="off" onChange={(e) => setVenmo(e.target.value)} /></span>
        </label>
        <label className="sq-field">PayPal
          <span className="sq-prefix">paypal.me/<input value={paypal} maxLength={100} autoComplete="off" onChange={(e) => setPaypal(e.target.value)} /></span>
        </label>
        <label className="sq-field">Zelle
          <input value={zelle} maxLength={100} autoComplete="off" placeholder="Email or phone" onChange={(e) => setZelle(e.target.value)} />
        </label>
        <p className="sq-muted" style={{ marginTop: 10 }}>Only shown to the person you owe or who owes you.</p>
        {bad ? <p className="sq-error">Use letters, numbers, spaces and . _ + - @ only.</p> : null}
      </div>
      {error ? <p className="sq-error" role="alert">{error}</p> : null}
      <button type="button" className="sq-btn sq-btn--primary sq-btn--block" style={{ marginTop: 16 }} disabled={saving || bad} onClick={save}>
        {saving ? "Saving…" : "Save and go to the board"}
      </button>
      <button type="button" className="sq-btn sq-btn--block" style={{ marginTop: 8 }} onClick={toBoard}>Skip for now</button>
    </div>
  );
}

export default function PayInfo() {
  const id = Number(useParams().id);
  return <SquaresGate><Form id={id} /></SquaresGate>;
}
