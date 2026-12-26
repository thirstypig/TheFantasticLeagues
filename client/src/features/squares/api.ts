import { API_BASE, ApiError, fetchJsonApi } from "../../api/base";
import { parseScoreboard, scoreboardUrl, type FeedGame } from "@shared/api/espnScoreboard";

export type SquaresSport = "NFL" | "NCAAF";
export type SquaresStatus = "OPEN" | "LOCKED" | "FINAL" | "CANCELLED";
export type GridSize = 5 | 10;

export type { FeedGame };

/** A game chosen from the list or typed in, carried from step 1 to step 2. */
export interface ChosenGame extends Omit<FeedGame, "espnEventId"> {
  sport: SquaresSport;
  espnEventId: string | null;
}

export interface BoardSettingsInput extends ChosenGame {
  title: string;
  gridSize: GridSize;
  priceCents: number;
  payoutSplit: number[];
  maxSquaresPerUser: number | null;
  displayName?: string;
}

export interface BoardSummary {
  id: number;
  title: string;
  sport: SquaresSport;
  awayTeam: string;
  homeTeam: string;
  awayAbbr: string | null;
  homeAbbr: string | null;
  awayLogoUrl: string | null;
  homeLogoUrl: string | null;
  kickoffAt: string;
  gridSize: GridSize;
  priceCents: number;
  status: SquaresStatus;
  isCommissioner: boolean;
  squaresTaken: number;
  mySquares: number;
}

export interface BoardView {
  board: BoardSummaryBase & {
    commissionerUserId: number;
    payoutSplit: number[];
    maxSquaresPerUser: number | null;
    colDigits: number[];
    rowDigits: number[];
    prizeMode: "SHARE_OF_SOLD" | "FULL_BOARD" | null;
    lockedAt: string | null;
    inviteToken?: string;
  };
  members: { userId: number; displayName: string }[];
  claims: { row: number; col: number; userId: number }[];
  scores: { period: Period; awayScore: number; homeScore: number }[];
  me: { userId: number; isCommissioner: boolean; squares: number };
}

type BoardSummaryBase = Omit<BoardSummary, "isCommissioner" | "squaresTaken" | "mySquares">;

export interface InvitePreview {
  title: string;
  sport: SquaresSport;
  awayTeam: string;
  homeTeam: string;
  awayAbbr: string | null;
  homeAbbr: string | null;
  awayLogoUrl: string | null;
  homeLogoUrl: string | null;
  kickoffAt: string;
  gridSize: GridSize;
  priceCents: number;
  payoutSplit: number[];
  maxSquaresPerUser: number | null;
  status: SquaresStatus;
  squaresLeft: number;
}

const base = `${API_BASE}/squares`;

export const listBoards = () => fetchJsonApi<{ boards: BoardSummary[]; hidden: boolean }>(`${base}/boards`);

export const getBoard = (id: number) => fetchJsonApi<BoardView>(`${base}/boards/${id}`);

export const createBoard = (input: BoardSettingsInput) =>
  fetchJsonApi<{ id: number; inviteToken: string }>(`${base}/boards`, { method: "POST", body: JSON.stringify(input) });

/**
 * One day's games. Fetched from ESPN in the browser, because ESPN answers 403 to
 * our servers (Railway); the server route is the fallback. Plain fetch on
 * purpose: fetchJsonApi would send the sign-in token to ESPN.
 */
export async function getGames(sport: SquaresSport, date: string): Promise<{ games: FeedGame[]; unavailable: boolean }> {
  try {
    const res = await fetch(scoreboardUrl(sport, date), { signal: AbortSignal.timeout(5000), credentials: "omit" });
    if (!res.ok) throw new Error(`ESPN answered ${res.status}`);
    return { games: parseScoreboard(await res.json()), unavailable: false };
  } catch {
    return fetchJsonApi<{ games: FeedGame[]; unavailable: boolean }>(
      `${base}/games?sport=${encodeURIComponent(sport)}&date=${encodeURIComponent(date)}`,
    );
  }
}

export const getInvite = (token: string) =>
  fetchJsonApi<InvitePreview>(`${API_BASE}/public/squares/invite/${encodeURIComponent(token)}`);

export const joinBoard = (token: string, displayName: string) =>
  fetchJsonApi<{ boardId: number; joined: boolean }>(`${base}/join/${encodeURIComponent(token)}`, {
    method: "POST",
    body: JSON.stringify({ displayName }),
  });

export const claimSquare = (boardId: number, row: number, col: number) =>
  fetchJsonApi<{ locked: boolean }>(`${base}/boards/${boardId}/claims`, { method: "POST", body: JSON.stringify({ row, col }) });

export const releaseSquare = (boardId: number, row: number, col: number) =>
  fetchJsonApi<{ ok: true }>(`${base}/boards/${boardId}/claims/${row}/${col}`, { method: "DELETE" });

export const savePaymentHandles = (h: { venmoHandle: string | null; paypalHandle: string | null; zelleHandle: string | null }) =>
  fetchJsonApi<unknown>(`${API_BASE}/auth/profile`, { method: "PATCH", body: JSON.stringify(h) });

// ─── lock, scores, money ─────────────────────────────────────────────────────

export type Period = "Q1" | "HALF" | "Q3" | "FINAL";
export type PrizeMode = "SHARE_OF_SOLD" | "FULL_BOARD";
export type PayStatus = "NOT_PAID" | "SENT" | "CONFIRMED" | "VOID";

export type PeriodResult =
  | { period: Period; state: "WON"; cell: { row: number; col: number }; winnerUserId: number; winnerName: string | null; baseCents: number; carriedInCents: number; amountCents: number }
  | { period: Period; state: "UNSOLD"; cell: { row: number; col: number }; winnerName: null; baseCents: number; carriedInCents: number; amountCents: number }
  | { period: Period; state: "PENDING"; winnerName: null; baseCents: number; carriedInCents: number | null };

export interface Prizes {
  potCents: number;
  soldSquares: number;
  refundCents: number;
  refunds: { userId: number; squares: number; amountCents: number; displayName: string | null }[];
  periods: PeriodResult[];
}

export interface PaymentRow {
  id: number;
  kind: "BUY_IN" | "PRIZE";
  period: Period | null;
  direction: "IN" | "OUT";
  amountCents: number;
  status: PayStatus;
  sentAt: string | null;
  confirmedAt: string | null;
  voidedAt: string | null;
  note: string | null;
  other: {
    userId: number;
    displayName: string | null;
    venmo: string | null;
    zelle: string | null;
    paypal: string | null;
    /** They deleted their account: no payment info, and they can't tap anything. */
    deleted: boolean;
  };
}

export interface MoneyView {
  status: SquaresStatus;
  isCommissioner: boolean;
  prizes: Prizes | null;
  payments: PaymentRow[];
}

export const lockBoard = (boardId: number, prizeMode: PrizeMode) =>
  fetchJsonApi<unknown>(`${base}/boards/${boardId}/lock`, { method: "POST", body: JSON.stringify({ prizeMode }) });

export const saveScore = (boardId: number, period: Period, awayScore: number, homeScore: number) =>
  fetchJsonApi<unknown>(`${base}/boards/${boardId}/scores/${period}`, {
    method: "PUT",
    body: JSON.stringify({ awayScore, homeScore }),
  });

export const cancelBoard = (boardId: number) =>
  fetchJsonApi<unknown>(`${base}/boards/${boardId}/cancel`, { method: "POST" });

export const getMoney = (boardId: number) => fetchJsonApi<MoneyView>(`${base}/boards/${boardId}/money`);

export const paymentAction = (paymentId: number, action: "sent" | "confirm" | "undo") =>
  fetchJsonApi<unknown>(`${base}/payments/${paymentId}/${action}`, { method: "POST" });

/** The server's stable refusal code (SQUARE_TAKEN, AT_MAX, NOT_OPEN…) and any extra fields it sent. */
export function squaresErrorOf(err: unknown): { status: number; code: string | null; message: string; takenBy?: string | null } {
  if (err instanceof ApiError) {
    const body = (err.body ?? {}) as { code?: string; error?: string; takenBy?: string | null };
    return { status: err.status, code: body.code ?? null, message: body.error ?? err.message, takenBy: body.takenBy };
  }
  return { status: 0, code: null, message: err instanceof Error ? err.message : "Something went wrong" };
}
