import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../../../auth/AuthProvider";
import { getBoard, getMoney, paymentAction, squaresErrorOf, type BoardView, type MoneyView, type PaymentRow } from "../api";
import { BoardTabs, SquaresGate } from "../components/parts";
import { copyText } from "../lib/share";
import { kickoff, money, payLinks, paymentLabel } from "../lib/format";

const STATUS_TEXT = { NOT_PAID: "Not paid", SENT: "Sent", CONFIRMED: "Got it", VOID: "Void" } as const;
const sum = (rows: PaymentRow[]) => rows.reduce((a, r) => a + r.amountCents, 0);

function PaymentItem({
  row, label, busy, onAction,
}: {
  row: PaymentRow;
  label: string;
  busy: boolean;
  onAction: (row: PaymentRow, action: "sent" | "confirm" | "undo") => void;
}) {
  const [copied, setCopied] = useState(false);
  const name = row.other.displayName ?? "Someone";
  const out = row.direction === "OUT";
  const links = out ? payLinks(row.other, row.amountCents) : [];
  const live = row.status !== "VOID";
  const gone = row.other.deleted;

  let action: { text: string; kind: "sent" | "confirm" | "undo" } | null = null;
  if (live) {
    if (out && row.status === "NOT_PAID") action = { text: "I sent it", kind: "sent" };
    else if (out && row.status === "SENT") action = { text: "Undo sent", kind: "undo" };
    else if (!out && (row.status === "NOT_PAID" || row.status === "SENT")) action = { text: "Got it, I’ve been paid", kind: "confirm" };
    else if (!out && row.status === "CONFIRMED") action = { text: "Undo got it", kind: "undo" };
  }

  return (
    <li className={`sq-pay${live ? "" : " sq-pay--void"}`}>
      <div className="sq-pay__head">
        <span>
          <strong>{name}</strong>
          <span className="sq-muted"> · {label}</span>
        </span>
        <strong className="sq-pay__amt">{money(row.amountCents)}</strong>
      </div>
      <p className="sq-pay__status">
        <span className={`sq-chip sq-chip--${row.status.toLowerCase()}`}>{STATUS_TEXT[row.status]}</span>
        {row.status === "SENT" && out ? (
          <span className="sq-muted">
            {gone ? " This player deleted their account, so they can’t tap Got it." : ` Waiting for ${name} to tap Got it.`}
          </span>
        ) : null}
        {row.status === "SENT" && !out ? <span className="sq-muted"> {name} says it’s sent.</span> : null}
      </p>
      {row.note ? <p className="sq-muted">{row.note}</p> : null}
      {live && out && row.status === "NOT_PAID" && gone ? (
        <p className="sq-muted">This player deleted their account, so their payment info is gone. Settle this one outside the app.</p>
      ) : live && out && row.status === "NOT_PAID" ? (
        links.length || row.other.zelle ? (
          <div className="sq-pay__ways">
            {links.map((l) => (
              <a key={l.label} className="sq-btn" href={l.href} target="_blank" rel="noopener noreferrer">
                {l.label} {money(row.amountCents)}
              </a>
            ))}
            {row.other.zelle ? (
              <span className="sq-pay__zelle">
                <span className="sq-muted">Zelle (use your bank’s app): </span>
                {row.other.zelle}{" "}
                <button
                  type="button"
                  className="sq-btn sq-btn--link"
                  onClick={async () => { if (await copyText(row.other.zelle!)) { setCopied(true); setTimeout(() => setCopied(false), 2000); } }}
                >
                  {copied ? "Copied" : "Copy"}
                </button>
              </span>
            ) : null}
          </div>
        ) : (
          <p className="sq-muted">{name} hasn’t added payment info yet. Ask them how they’d like to be paid.</p>
        )
      ) : null}
      {action ? (
        <button
          type="button"
          className={`sq-btn${action.kind === "undo" ? "" : " sq-btn--primary"} sq-btn--block`}
          style={{ marginTop: 8 }}
          disabled={busy}
          onClick={() => onAction(row, action!.kind)}
        >
          {action.text}
        </button>
      ) : null}
    </li>
  );
}

function Money({ id }: { id: number }) {
  const { user } = useAuth();
  const hasHandle = Boolean(user?.venmoHandle || user?.paypalHandle || user?.zelleHandle);
  const [view, setView] = useState<BoardView | null>(null);
  const [m, setM] = useState<MoneyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [v, mv] = await Promise.all([getBoard(id), getMoney(id)]);
      setView(v);
      setM(mv);
    } catch (err) {
      setError(squaresErrorOf(err).status === 404 ? "Board not found, or you’re not on it." : squaresErrorOf(err).message);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  async function act(row: PaymentRow, action: "sent" | "confirm" | "undo") {
    setBusyId(row.id);
    setError(null);
    try {
      await paymentAction(row.id, action);
    } catch (err) {
      setError(squaresErrorOf(err).message);
    } finally {
      setBusyId(null);
      await load();
    }
  }

  if (error && !m) return <div className="sq-page"><p className="sq-error" role="alert">{error}</p><p><Link to="/squares">Your boards</Link></p></div>;
  if (!view || !m) return null;

  const { board, me } = view;
  const finalUnsold = m.prizes?.periods.some((p) => p.period === "FINAL" && p.state === "UNSOLD") ?? false;
  const label = (r: PaymentRow) => paymentLabel(r, board.priceCents, finalUnsold);
  const live = m.payments.filter((r) => r.status !== "VOID");
  const outRows = m.payments.filter((r) => r.direction === "OUT");
  const inRows = m.payments.filter((r) => r.direction === "IN");
  const owe = sum(live.filter((r) => r.direction === "OUT" && r.status !== "CONFIRMED"));
  const owedToMe = sum(live.filter((r) => r.direction === "IN" && r.status !== "CONFIRMED"));
  const buyIns = live.filter((r) => r.kind === "BUY_IN" && r.direction === "IN");
  const prizesOut = live.filter((r) => r.kind === "PRIZE" && r.direction === "OUT");
  const pendingPeriods = m.prizes?.periods.filter((p) => p.state === "PENDING") ?? [];
  const STATUS_LABEL = { OPEN: "Open", LOCKED: "Locked", FINAL: "Final", CANCELLED: "Cancelled" } as const;

  return (
    <div className="sq-page">
      <p className="sq-kicker">{me.isCommissioner ? "Commissioner" : "Squares"}</p>
      <h1 className="sq-title">{board.title}</h1>
      <p className="sq-sub">{kickoff(board.kickoffAt)} · {money(board.priceCents)} a square</p>
      <BoardTabs boardId={id} current="money" status={STATUS_LABEL[board.status]} />

      {board.status === "OPEN" ? (
        <p className="sq-banner" role="status"><span>Nothing is owed yet. Buy-ins are worked out when the board locks.</span></p>
      ) : null}

      {me.isCommissioner && board.status !== "OPEN" ? (
        <div className="sq-stats sq-card">
          <span>Buy-ins collected<br /><strong>{money(sum(buyIns.filter((r) => r.status === "CONFIRMED")))} of {money(sum(buyIns))}</strong></span>
          <span>Prizes paid out<br /><strong>{money(sum(prizesOut.filter((r) => r.status === "CONFIRMED")))} of {money(sum(prizesOut))}</strong></span>
        </div>
      ) : board.status !== "OPEN" ? (
        <div className="sq-stats sq-card">
          <span>You owe<br /><strong>{money(owe)}</strong></span>
          <span>Owed to you<br /><strong>{money(owedToMe)}</strong></span>
          <span>Net<br /><strong>{owedToMe - owe >= 0 ? "+" : "−"}{money(Math.abs(owedToMe - owe))}</strong></span>
        </div>
      ) : null}
      {me.isCommissioner && board.status !== "OPEN" ? (
        <p className="sq-muted" style={{ marginTop: 8 }}>
          Your own {me.squares} {me.squares === 1 ? "square isn’t" : "squares aren’t"} counted as owed.
          {pendingPeriods.length ? ` ${pendingPeriods.map((p) => (p.period === "HALF" ? "Halftime" : p.period === "FINAL" ? "Final" : p.period)).join(", ")} still to play.` : ""}
        </p>
      ) : null}
      {error ? <p className="sq-error" role="alert">{error}</p> : null}

      {outRows.length ? (
        <section className="sq-card" aria-labelledby="sq-out">
          <h2 id="sq-out">You owe</h2>
          <ul className="sq-pays">
            {outRows.map((r) => <PaymentItem key={r.id} row={r} label={label(r)} busy={busyId === r.id} onAction={act} />)}
          </ul>
        </section>
      ) : null}
      {inRows.length ? (
        <section className="sq-card" aria-labelledby="sq-in">
          <h2 id="sq-in">Owed to you</h2>
          {!me.isCommissioner && !hasHandle && inRows.some((r) => r.kind === "PRIZE") ? (
            <p className="sq-muted">
              So the commissioner knows how to pay you, <Link to={`/squares/${id}/pay-info`}>add your payment info</Link>.
            </p>
          ) : null}
          <ul className="sq-pays">
            {inRows.map((r) => <PaymentItem key={r.id} row={r} label={label(r)} busy={busyId === r.id} onAction={act} />)}
          </ul>
        </section>
      ) : null}
      {m.prizes && m.prizes.refunds.length ? (
        <section className="sq-card" aria-labelledby="sq-refund">
          <h2 id="sq-refund">Final refund</h2>
          <p className="sq-muted">Nobody owned the Final’s square, so its {money(m.prizes.refundCents)} goes back by squares bought.</p>
          <table className="sq-split">
            <tbody>
              {m.prizes.refunds.map((r) => (
                <tr key={r.userId}>
                  <td>{r.displayName ?? "Someone"}{r.userId === board.commissionerUserId ? " (commissioner, keeps it)" : ""}</td>
                  <td>{r.squares} {r.squares === 1 ? "square" : "squares"}</td>
                  <td>{money(r.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {board.status !== "OPEN" ? (
        <details className="sq-card">
          <summary>How status works</summary>
          <p className="sq-muted" style={{ marginTop: 8 }}>
            Not paid → Sent → Got it. The payer taps “I sent it” after paying. The person paid taps “Got it” once the money arrives. Each of you can undo your own step.
          </p>
        </details>
      ) : null}
      <p className="sq-muted" style={{ marginTop: 16 }}>The Fantastic Leagues doesn’t handle money. Pay each other directly.</p>
    </div>
  );
}

export default function MoneyPage() {
  const id = Number(useParams().id);
  return <SquaresGate>{Number.isSafeInteger(id) && id > 0 ? <Money id={id} /> : <div className="sq-page">Board not found.</div>}</SquaresGate>;
}
