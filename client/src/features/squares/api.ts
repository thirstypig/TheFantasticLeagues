import { API_BASE, ApiError, fetchJsonApi } from "../../api/base";

export type SquaresSport = "NFL" | "NCAAF";
export type SquaresStatus = "OPEN" | "LOCKED" | "FINAL" | "CANCELLED";
export type GridSize = 5 | 10;

export interface FeedGame {
  espnEventId: string;
  kickoffAt: string;
  awayTeam: string;
  homeTeam: string;
  awayAbbr: string | null;
  homeAbbr: string | null;
  awayLogoUrl: string | null;
  homeLogoUrl: string | null;
}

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
  scores: { period: string; awayScore: number; homeScore: number }[];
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

export const getGames = (sport: SquaresSport, date: string) =>
  fetchJsonApi<{ games: FeedGame[]; unavailable: boolean }>(
    `${base}/games?sport=${encodeURIComponent(sport)}&date=${encodeURIComponent(date)}`,
  );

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

/** The server's stable refusal code (SQUARE_TAKEN, AT_MAX, NOT_OPEN…) and any extra fields it sent. */
export function squaresErrorOf(err: unknown): { status: number; code: string | null; message: string; takenBy?: string | null } {
  if (err instanceof ApiError) {
    const body = (err.body ?? {}) as { code?: string; error?: string; takenBy?: string | null };
    return { status: err.status, code: body.code ?? null, message: body.error ?? err.message, takenBy: body.takenBy };
  }
  return { status: 0, code: null, message: err instanceof Error ? err.message : "Something went wrong" };
}
