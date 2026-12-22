import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../../auth/AuthProvider";
import { useTheme } from "../../../contexts/ThemeContext";
import { supabase } from "../../../lib/supabase";
import { getInvite, joinBoard, squaresErrorOf, type InvitePreview } from "../api";
import { Matchup } from "../components/parts";
import { initials, kickoff, money, sportLabel } from "../lib/format";

/** The name a guest typed before the sign-in email, kept until they come back from the link. */
const pendingKey = (token: string) => `squares:join:${token}`;

function splitText(split: number[]): string {
  return split.every((p) => p === split[0]) ? `${split[0]}% a quarter` : split.map((p) => `${p}%`).join(" / ");
}

/**
 * /squares/join/:token: public, outside the app shell. Signed out, it shows the
 * board and emails a sign-in link that brings the guest back here; signed in, it
 * joins them. The server decides what anyone may see (404 while hidden).
 */
export default function JoinBoard() {
  const token = useParams().token ?? "";
  const nav = useNavigate();
  const { theme } = useTheme();
  const { user } = useAuth();
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [missing, setMissing] = useState(false);
  const [name, setName] = useState(() => localStorage.getItem(pendingKey(token)) ?? "");
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoJoined = useRef(false);

  useEffect(() => {
    getInvite(token).then(setPreview).catch(() => setMissing(true));
  }, [token]);

  useEffect(() => {
    if (user && !name) setName(user.name?.trim().slice(0, 40) ?? "");
  }, [user, name]);

  async function join(displayName: string) {
    setBusy(true);
    setError(null);
    try {
      const { boardId, joined } = await joinBoard(token, displayName.trim());
      localStorage.removeItem(pendingKey(token));
      const hasHandle = Boolean(user?.venmoHandle || user?.paypalHandle || user?.zelleHandle);
      nav(joined && !hasHandle ? `/squares/${boardId}/pay-info` : `/squares/${boardId}`, { replace: true });
    } catch (err) {
      const e = squaresErrorOf(err);
      setError(e.code === "NOT_OPEN" ? "This board is locked, so new players can’t join." : e.message);
      setBusy(false);
    }
  }

  // Back from the sign-in email: the name typed before is waiting, so join straight away.
  useEffect(() => {
    const pending = localStorage.getItem(pendingKey(token));
    if (user && preview && pending && !autoJoined.current) {
      autoJoined.current = true;
      void join(pending);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, preview, token]);

  async function sendLink(e?: React.FormEvent) {
    e?.preventDefault();
    const to = (sentTo ?? email).trim();
    if (!name.trim() || !to) return;
    setBusy(true);
    setError(null);
    localStorage.setItem(pendingKey(token), name.trim().slice(0, 40));
    const { error: err } = await supabase.auth.signInWithOtp({
      email: to,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: `${window.location.origin}/squares/join/${encodeURIComponent(token)}`,
        data: { name: name.trim().slice(0, 40) },
      },
    });
    setBusy(false);
    if (err) setError(err.message || "Couldn’t send the email. Try again in a minute.");
    else setSentTo(to);
  }

  const shell = (body: React.ReactNode) => (
    <div className={`aurora-theme ${theme === "dark" ? "dark" : ""}`}>
      <div className="sq-page sq-page--public">
        <p className="sq-kicker">The Fantastic Leagues</p>
        {body}
      </div>
    </div>
  );

  if (missing) {
    return shell(
      <>
        <h1 className="sq-title">This invite link isn’t valid</h1>
        <p className="sq-sub">It may have been replaced by a new link, or the board was cancelled. Ask whoever sent it for a fresh one.</p>
      </>,
    );
  }
  if (!preview) return shell(<p className="sq-muted">Loading…</p>);

  const squares = preview.gridSize * preview.gridSize;
  const card = (
    <div className="sq-card">
      <Matchup {...preview} />
      <p className="sq-sub" style={{ marginTop: 6 }}>{sportLabel(preview.sport)} · {kickoff(preview.kickoffAt)}</p>
      <div className="sq-stats">
        <span>Per square<br /><strong>{money(preview.priceCents)}</strong></span>
        <span>Squares left<br /><strong>{preview.squaresLeft}</strong></span>
        <span>Max each<br /><strong>{preview.maxSquaresPerUser ?? "No limit"}</strong></span>
      </div>
      <p className="sq-muted" style={{ marginTop: 8 }}>
        {squares - preview.squaresLeft} of {squares} picked · Prizes split {splitText(preview.payoutSplit)}
        {preview.gridSize === 5 ? " · 5 × 5 board" : ""}
      </p>
    </div>
  );

  if (sentTo) {
    return shell(
      <>
        <h1 className="sq-title">Check your email</h1>
        <p className="sq-sub">
          We sent a sign-in link to <strong>{sentTo}</strong>. Open it on this device and you’ll land on the {preview.title} board, ready to pick squares.
        </p>
        <p className="sq-muted" style={{ marginTop: 12 }}>
          Didn’t get it? Check spam, or{" "}
          <button type="button" className="sq-btn sq-btn--link" disabled={busy} onClick={() => void sendLink()}>send the link again</button>
          {" "}or{" "}
          <button type="button" className="sq-btn sq-btn--link" onClick={() => setSentTo(null)}>use a different email</button>.
        </p>
        {error ? <p className="sq-error" role="alert">{error}</p> : null}
      </>,
    );
  }

  const nameField = (
    <label className="sq-field">Your name
      <input value={name} maxLength={40} autoComplete="name" onChange={(e) => setName(e.target.value)} />
      <small>{name.trim() ? `Shown on the board as your initials, ${initials(name)}.` : "Shown on the board as your initials."}</small>
    </label>
  );

  return shell(
    <>
      <h1 className="sq-title">You’re invited to a squares board</h1>
      {card}
      {preview.status !== "OPEN" ? (
        <p className="sq-banner" role="status">This board is locked, so new players can’t join. If you’re already on it, sign in to see it.</p>
      ) : user ? (
        <div className="sq-card">
          <h2>Join to pick squares</h2>
          {nameField}
          {error ? <p className="sq-error" role="alert">{error}</p> : null}
          <button type="button" className="sq-btn sq-btn--primary sq-btn--block" style={{ marginTop: 14 }} disabled={busy || !name.trim()} onClick={() => void join(name)}>
            {busy ? "Joining…" : "Join and pick squares"}
          </button>
        </div>
      ) : (
        <form className="sq-card" onSubmit={sendLink}>
          <h2>Join to pick squares</h2>
          {nameField}
          <label className="sq-field">Your email
            <input type="email" value={email} autoComplete="email" required onChange={(e) => setEmail(e.target.value)} />
          </label>
          {error ? <p className="sq-error" role="alert">{error}</p> : null}
          <button type="submit" className="sq-btn sq-btn--primary sq-btn--block" style={{ marginTop: 14 }} disabled={busy || !name.trim() || !email.trim()}>
            {busy ? "Sending…" : "Email me a sign-in link"}
          </button>
          <p className="sq-muted" style={{ marginTop: 8 }}>No password needed. Already have an account? The same link signs you in.</p>
        </form>
      )}
    </>,
  );
}
