/*
 * MobileStandings — Aurora mobile twin for /season.
 *
 * Reads the same data the desktop Season page reads:
 *   1. getSeasonStandings(leagueId) → latest periodId + period-by-period rows
 *   2. getPeriodCategoryStandings(periodId, leagueId) → 10-cat tables
 *
 * Renders a sortable 5-cat table with Hitting / Pitching / Period views.
 * Cells show roto points (1–N for N teams), color-graded per the Aurora Mobile
 * design canvas (≥ 8 positive, ≥ 5 text, < 5 muted).
 */
import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useLeague } from "../../contexts/LeagueContext";
import { getSeasonStandings, getPeriodCategoryStandings } from "../../api";
import type {
  PeriodCategoryStandingsResponse,
  PeriodCategoryStandingTable,
  PeriodCategoryKey,
} from "../../api/types";
import { SCORABLE_HITTING_CATS, SCORABLE_PITCHING_CATS } from "../../lib/sportConfig";
import { MobileTopbar } from "../MobileTopbar";
import { MCard, MIridText } from "../atoms/MCard";
import { MSegmented } from "../atoms/MSegmented";
import { MSortHeader, type SortDir } from "../atoms/MSortHeader";
import { Glyph } from "../atoms/Glyph";

type ViewKey = "Hitting" | "Pitching" | "Period";
type SortKey = "rank" | "team" | "total" | PeriodCategoryKey | `pi-${number}`;

// Canonical order, shared with the Rules page and the Rules editor
// (R HR RBI SB AVG / W SV ERA WHIP K) so a league's columns line up with its chips.
const HIT_CATS = SCORABLE_HITTING_CATS as PeriodCategoryKey[];
const PITCH_CATS = SCORABLE_PITCHING_CATS as PeriodCategoryKey[];

interface MatrixRow {
  teamId: number;
  teamName: string;
  teamCode: string;
  pointsByCat: Record<string, number>;
  /** Sum of points across ALL categories in the period (not just visible). */
  total: number;
}

interface PeriodRow {
  teamId: number;
  teamName: string;
  teamCode: string;
  periodPoints: number[];
  total: number;
}

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function buildMatrix(resp: PeriodCategoryStandingsResponse): MatrixRow[] {
  const teamMap = new Map<string, MatrixRow>();
  for (const cat of resp.categories ?? []) {
    for (const row of cat.rows ?? []) {
      const r = row as typeof row & { teamId?: number };
      const key = r.teamCode ?? String(r.teamId ?? r.teamName);
      let t = teamMap.get(key);
      if (!t) {
        t = {
          teamId: r.teamId ?? 0,
          teamName: r.teamName,
          teamCode: r.teamCode,
          pointsByCat: {},
          total: 0,
        };
        teamMap.set(key, t);
      }
      t.pointsByCat[cat.key] = r.points;
      t.total += r.points;
    }
  }
  return Array.from(teamMap.values());
}

/**
 * Tabs to offer. Once the league's categories are known, a half the league
 * doesn't score gets no tab. Before they load, show all three.
 */
export function standingsViews(presentKeys: ReadonlySet<string>): ViewKey[] {
  if (presentKeys.size === 0) return ["Hitting", "Pitching", "Period"];
  const views: ViewKey[] = [];
  if (HIT_CATS.some((c) => presentKeys.has(c))) views.push("Hitting");
  if (PITCH_CATS.some((c) => presentKeys.has(c))) views.push("Pitching");
  views.push("Period");
  return views;
}

function sumForView(row: MatrixRow, view: ViewKey): number {
  if (view === "Period") return row.total;
  const cats = view === "Hitting" ? HIT_CATS : PITCH_CATS;
  return cats.reduce((s, k) => s + (row.pointsByCat[k] ?? 0), 0);
}

/** Stat column widths (px) where the label isn't a fit for the 26px default. */
export const CAT_COL_W: Partial<Record<string, number>> = { R: 22, W: 22, K: 22, RBI: 30, AVG: 34, ERA: 34, WHIP: 42 };

/**
 * Cell color, relative to the league (not a fixed 8-team scale):
 * green = led the category (ties included), normal = top half, muted = bottom half.
 * A tie that includes everyone (e.g. no stats yet) sits at the average, so it isn't green.
 */
export function pointColor(p: number, leaderPts: number, teamCount: number): string {
  if (p === leaderPts && p > (teamCount + 1) / 2) return "var(--am-positive)";
  if (p > teamCount / 2) return "var(--am-text)";
  return "var(--am-text-muted)";
}

export function MobileStandings() {
  const nav = useNavigate();
  const { leagueId, myTeamId } = useLeague();
  const [matrix, setMatrix] = useState<MatrixRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pickedView, setView] = useState<ViewKey>("Hitting");
  const [sortKey, setSortKey] = useState<SortKey>("total");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [periodRows, setPeriodRows] = useState<PeriodRow[]>([]);
  const [periodMeta, setPeriodMeta] = useState<{ ids: number[]; names: string[] }>({ ids: [], names: [] });
  const [catTables, setCatTables] = useState<PeriodCategoryStandingTable[]>([]);

  useEffect(() => {
    if (!leagueId) return;
    let canceled = false;
    setLoading(true);
    setError(null);
    getSeasonStandings(leagueId)
      .then((season) => {
        if (canceled) return null;
        const ids: number[] = season?.periodIds ?? [];
        const names: string[] = season?.periodNames ?? [];
        // Build period rows for "By Period" view
        const rows: PeriodRow[] = (season?.rows ?? []).map((row) => {
          const r = row as Record<string, unknown>;
          const periodPointsRaw = r.periodPoints;
          const periodPoints =
            Array.isArray(periodPointsRaw) && periodPointsRaw.length
              ? ids.map((_pid, i) =>
                  toNum(Array.isArray(periodPointsRaw) ? periodPointsRaw[i] : 0)
                )
              : ids.map((pid) => toNum(r[`P${pid}`]));
          return {
            teamId: Number(r.teamId),
            teamName: String(r.teamName ?? ""),
            teamCode: typeof r.teamCode === "string" ? r.teamCode : "",
            periodPoints,
            total: periodPoints.reduce((s, v) => s + v, 0),
          };
        });
        rows.sort((a, b) => b.total - a.total);
        setPeriodMeta({ ids, names });
        setPeriodRows(rows);
        const latest = ids.length > 0 ? ids[ids.length - 1] : null;
        if (!latest) {
          if (!canceled) setMatrix([]);
          return null;
        }
        return getPeriodCategoryStandings(latest, leagueId);
      })
      .then((resp) => {
        if (canceled || !resp) return;
        setMatrix(buildMatrix(resp));
        setCatTables(resp.categories ?? []);
      })
      .catch((err) => {
        if (canceled) return;
        setError(err instanceof Error ? err.message : "Failed to load standings");
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, [leagueId]);

  const presentKeys = useMemo(() => new Set<string>(catTables.map((c) => c.key)), [catTables]);
  const views = useMemo(() => standingsViews(presentKeys), [presentKeys]);
  // A pitching-only league must not open on an empty Hitting tab. Worked out while
  // rendering, not in an effect, so there is never a frame with no tab selected.
  const view: ViewKey = views.includes(pickedView) ? pickedView : views[0];

  // When switching views, reset sort to total/desc
  useEffect(() => {
    setSortKey("total");
    setSortDir("desc");
  }, [view]);

  const visibleCats: PeriodCategoryKey[] = (view === "Hitting" ? HIT_CATS : PITCH_CATS).filter((c) =>
    catTables.length === 0 || presentKeys.has(c),
  );


  const unscoredHalf =
    view !== "Period" && !loading && !error && catTables.length > 0 && visibleCats.length === 0;
  // Highest points in each category column (ties share it) — drives the green cells.
  const leaderByCat = useMemo(() => {
    const m: Record<string, number> = {};
    for (const row of matrix) for (const [k, v] of Object.entries(row.pointsByCat)) m[k] = Math.max(m[k] ?? 0, v ?? 0);
    return m;
  }, [matrix]);
  const isStandardTen = catTables.length === 0 || catTables.length === 10;

  const onSort = (k: SortKey) => {
    if (sortKey === k) setSortDir(sortDir === "desc" ? "asc" : "desc");
    else {
      setSortKey(k);
      setSortDir("desc");
    }
  };

  const sortedRows = useMemo(() => {
    const ranked = matrix
      .map((r) => ({ r, v: sumForView(r, view) }))
      .sort((a, b) => b.v - a.v)
      .map((x, i) => ({ ...x.r, rank: i + 1 }));

    return [...ranked].sort((a, b) => {
      let av: number | string;
      let bv: number | string;
      if (sortKey === "total") {
        av = sumForView(a, view);
        bv = sumForView(b, view);
      } else if (sortKey === "rank") {
        av = a.rank;
        bv = b.rank;
      } else if (sortKey === "team") {
        av = a.teamName;
        bv = b.teamName;
      } else {
        av = a.pointsByCat[sortKey as string] ?? 0;
        bv = b.pointsByCat[sortKey as string] ?? 0;
      }
      if (typeof av === "string" && typeof bv === "string") {
        return sortDir === "desc" ? bv.localeCompare(av) : av.localeCompare(bv);
      }
      return sortDir === "desc" ? Number(bv) - Number(av) : Number(av) - Number(bv);
    });
  }, [matrix, view, sortKey, sortDir]);

  // Sorted period rows
  const sortedPeriodRows = useMemo(() => {
    return [...periodRows].sort((a, b) => {
      let av: number | string;
      let bv: number | string;
      if (sortKey === "total") { av = a.total; bv = b.total; }
      else if (sortKey === "team") { av = a.teamName; bv = b.teamName; }
      else if (typeof sortKey === "string" && sortKey.startsWith("pi-")) {
        const idx = Number(sortKey.slice(3));
        av = a.periodPoints[idx] ?? 0;
        bv = b.periodPoints[idx] ?? 0;
      } else { av = a.total; bv = b.total; }
      if (typeof av === "string" && typeof bv === "string") {
        return sortDir === "desc" ? bv.localeCompare(av) : av.localeCompare(bv);
      }
      return sortDir === "desc" ? Number(bv) - Number(av) : Number(av) - Number(bv);
    });
  }, [periodRows, sortKey, sortDir]);

  // Tuned against the longest OGBA team name ("Demolition Lumber Co.", 21
  // chars) at 390px viewport width. The prototype used 28px stat columns
  // against shorter mock names; trimming to 26px (and the total column to
  // 30px) buys ~14px for the team column without compressing the numbers.
  // Wider labels get wider columns: a flat 26px let "ERA" and "WHIP" run
  // together as "ERAWHIP". Widths = label text (Sofia Sans 700 13px, measured
  // on prod 2026-11-18: AVG 26, ERA 25, WHIP 34, RBI 21px) + the header's 8px
  // padding; single letters (R, W, K) take 22px to give the team name the
  // room back. Checked on prod at 390px: "Demolition Lumber Co." needs 124px.
  const cols = `16px minmax(0,1fr) ${visibleCats.map((c) => `${CAT_COL_W[c] ?? 26}px`).join(" ")} 30px`;

  const periodCols = `minmax(0,1fr) ${periodMeta.ids.map(() => "32px").join(" ")} 34px`;

  return (
    <div data-testid="mobile-standings">
      <MobileTopbar
        title="Standings"
        subtitle={isStandardTen ? "Roto · 5×5" : `Roto · ${catTables.length} categories`}
        leading={<Glyph kind="back" size={20} />}
        onLeadingClick={() => nav(-1)}
      />

      <div style={{ padding: "0 14px 10px" }}>
        <MSegmented<ViewKey>
          options={views}
          active={view}
          onChange={setView}
          ariaLabel="Standings view"
        />
      </div>

      {error && (
        <div style={{ padding: "12px 18px", color: "var(--am-negative)", fontSize: 13 }}>{error}</div>
      )}

      {loading && !matrix.length && !periodRows.length ? (
        <div style={{ padding: "16px 18px", color: "var(--am-text-muted)", fontSize: 13 }}>
          Loading standings…
        </div>
      ) : view === "Period" ? (
        <div style={{ padding: "0 14px 12px", marginTop: 4 }}>
          {!periodRows.length && !loading ? (
            <div style={{ padding: "16px 14px", color: "var(--am-text-muted)", fontSize: 13 }}>
              No standings available yet.
            </div>
          ) : (
            <MCard padded={false}>
              {/* Period table header */}
              <div
                role="row"
                style={{
                  display: "grid",
                  gridTemplateColumns: periodCols,
                  alignItems: "center",
                  padding: "2px 12px",
                  borderBottom: "1px solid var(--am-border-strong)",
                  background: "var(--am-surface-faint)",
                }}
              >
                <MSortHeader<SortKey> k="team" label="TEAM" active={sortKey} dir={sortDir} onSort={onSort} align="left" />
                {periodMeta.ids.map((_, i) => (
                  <MSortHeader<SortKey>
                    key={i}
                    k={`pi-${i}` as SortKey}
                    label={`P${i + 1}`}
                    active={sortKey}
                    dir={sortDir}
                    onSort={onSort}
                    align="center"
                  />
                ))}
                <MSortHeader<SortKey> k="total" label="TOT" active={sortKey} dir={sortDir} onSort={onSort} align="right" />
              </div>

              {/* Period table rows */}
              {sortedPeriodRows.map((t, i) => {
                const isMe = !!myTeamId && t.teamId === myTeamId;
                return (
                  <div
                    key={t.teamCode || t.teamId}
                    role="row"
                    data-team-code={t.teamCode}
                    onClick={() => t.teamCode && nav(`/teams/${t.teamCode}`)}
                    style={{
                      display: "grid",
                      gridTemplateColumns: periodCols,
                      alignItems: "center",
                      padding: "7px 12px",
                      borderTop: i > 0 ? "1px solid var(--am-border)" : "none",
                      background: isMe ? "var(--am-chip)" : "transparent",
                      cursor: t.teamCode ? "pointer" : "default",
                    }}
                  >
                    <div style={{ minWidth: 0, paddingRight: 4 }}>
                      <div
                        style={{
                          fontSize: 13,
                          color: "var(--am-text)",
                          fontWeight: isMe ? 700 : 500,
                          lineHeight: 1.2,
                          letterSpacing: -0.2,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {t.teamName}
                        {isMe && (
                          <span
                            style={{
                              fontSize: 13,
                              color: "var(--am-accent)",
                              marginLeft: 5,
                              fontWeight: 700,
                              letterSpacing: 0.4,
                            }}
                          >
                            YOU
                          </span>
                        )}
                      </div>
                    </div>
                    {t.periodPoints.map((pts, pi) => (
                      <div
                        key={pi}
                        style={{
                          textAlign: "center",
                          fontSize: 15,
                          fontWeight: 600,
                          fontVariantNumeric: "tabular-nums",
                          color: "var(--am-text)",
                        }}
                      >
                        {pts}
                      </div>
                    ))}
                    <div style={{ textAlign: "right", paddingLeft: 4 }}>
                      <span style={{ fontSize: 15, fontWeight: 700, color: "var(--am-text)", fontVariantNumeric: "tabular-nums", letterSpacing: -0.3 }}>
                        {t.total}
                      </span>
                    </div>
                  </div>
                );
              })}
            </MCard>
          )}
        </div>
      ) : (
        <div style={{ padding: "0 14px 12px", marginTop: 4 }}>
          {unscoredHalf ? (
            <div style={{ padding: "16px 14px", color: "var(--am-text-muted)", fontSize: 13 }}>
              {`This league doesn't score ${view === "Hitting" ? "hitting" : "pitching"} categories.`}
            </div>
          ) : (
          <MCard padded={false}>
            <div
              role="row"
              style={{
                display: "grid",
                gridTemplateColumns: cols,
                alignItems: "center",
                padding: "2px 12px",
                borderBottom: "1px solid var(--am-border-strong)",
                background: "var(--am-surface-faint)",
              }}
            >
              <MSortHeader<SortKey> k="rank" label="#" active={sortKey} dir={sortDir} onSort={onSort} align="center" />
              <MSortHeader<SortKey> k="team" label="TEAM" active={sortKey} dir={sortDir} onSort={onSort} align="left" />
              {visibleCats.map((c) => (
                <MSortHeader<SortKey>
                  key={c}
                  k={c}
                  label={c}
                  active={sortKey}
                  dir={sortDir}
                  onSort={onSort}
                  align="center"
                />
              ))}
              <MSortHeader<SortKey> k="total" label="PTS" active={sortKey} dir={sortDir} onSort={onSort} align="right" />
            </div>

            {sortedRows.map((t, i) => {
              const isMe = !!myTeamId && t.teamId === myTeamId;
              const totalForView = sumForView(t, view);
              return (
                <div
                  key={t.teamCode || t.teamId}
                  role="row"
                  data-team-code={t.teamCode}
                  onClick={() => t.teamCode && nav(`/teams/${t.teamCode}`)}
                  style={{
                    display: "grid",
                    gridTemplateColumns: cols,
                    alignItems: "center",
                    padding: "7px 12px",
                    borderTop: i > 0 ? "1px solid var(--am-border)" : "none",
                    background: isMe ? "var(--am-chip)" : "transparent",
                    cursor: t.teamCode ? "pointer" : "default",
                  }}
                >
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      color: "var(--am-text-muted)",
                      textAlign: "center",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {t.rank}
                  </div>
                  <div style={{ minWidth: 0, paddingLeft: 6, paddingRight: 4 }}>
                    <div
                      style={{
                        fontSize: 13,
                        color: "var(--am-text)",
                        fontWeight: isMe ? 700 : 500,
                        lineHeight: 1.2,
                        letterSpacing: -0.2,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {t.teamName}
                      {isMe && (
                        <span
                          style={{
                            fontSize: 13,
                            color: "var(--am-accent)",
                            marginLeft: 5,
                            fontWeight: 700,
                            letterSpacing: 0.4,
                          }}
                        >
                          YOU
                        </span>
                      )}
                    </div>
                  </div>
                  {visibleCats.map((c) => {
                    const p = t.pointsByCat[c] ?? 0;
                    return (
                      <div
                        key={c}
                        style={{
                          textAlign: "center",
                          fontSize: 13,
                          fontWeight: 700,
                          fontVariantNumeric: "tabular-nums",
                          color: pointColor(p, leaderByCat[c] ?? 0, matrix.length),
                        }}
                      >
                        {p}
                      </div>
                    );
                  })}
                  <div style={{ textAlign: "right", paddingLeft: 4 }}>
                    <span style={{ fontSize: 15, fontWeight: 700, color: "var(--am-text)", fontVariantNumeric: "tabular-nums", letterSpacing: -0.3 }}>
                      {totalForView.toFixed(1)}
                    </span>
                  </div>
                </div>
              );
            })}

            {!loading && !sortedRows.length && (
              <div style={{ padding: "16px 14px", color: "var(--am-text-muted)", fontSize: 13 }}>
                No standings available yet.
              </div>
            )}
          </MCard>
          )}
        </div>
      )}

      {!unscoredHalf && (
      <div style={{ padding: "0 14px 16px" }}>
        <div style={{ fontSize: 13, color: "var(--am-text-faint)", padding: "0 4px" }}>
          {view === "Period"
            ? "Each cell shows total roto points earned per scoring period. Tap a row to view team."
            : matrix.length > 0
              ? `Each cell shows roto points (1–${matrix.length} for ${matrix.length} teams). PTS = ${view.toLowerCase()} points. Tap any column header to sort. Green = 1st in the category.`
              : null}
        </div>
      </div>
      )}

      {catTables.length > 0 && (
        <div style={{ padding: "0 14px 24px" }}>
          <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: 0.5, color: "var(--am-text-faint)", textTransform: "uppercase", marginBottom: 10 }}>
            Category Leaders
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {catTables.map((cat) => {
              const allRows = cat.rows ?? [];
              const fmt = (v: number) => {
                if (cat.key === "AVG") return v.toFixed(3).replace(/^0/, "");
                if (cat.key === "ERA" || cat.key === "WHIP") return v.toFixed(2);
                return String(Math.round(v));
              };
              return (
                <MCard key={cat.key} padded={false}>
                  <div style={{ padding: "8px 12px 6px", borderBottom: "1px solid var(--am-border)" }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: "var(--am-text-muted)", letterSpacing: 0.4 }}>{cat.key}</span>
                    <span style={{ fontSize: 13, color: "var(--am-text-faint)", marginLeft: 6 }}>{cat.label}</span>
                  </div>
                  {allRows.map((row, i) => {
                    const isMe = !!myTeamId && (sortedRows.find((r) => r.teamCode === row.teamCode)?.teamId === myTeamId);
                    return (
                      <div
                        key={row.teamCode}
                        onClick={() => row.teamCode && nav(`/teams/${row.teamCode}`)}
                        style={{
                          display: "grid",
                          gridTemplateColumns: "1fr auto auto",
                          gap: 6,
                          alignItems: "center",
                          padding: "6px 12px",
                          borderTop: i > 0 ? "1px solid var(--am-border)" : "none",
                          cursor: row.teamCode ? "pointer" : "default",
                          background: isMe ? "var(--am-chip)" : "transparent",
                        }}
                      >
                        <span data-testid="leader-team-name" style={{ fontSize: 13, lineHeight: 1.25, color: "var(--am-text)", fontWeight: isMe ? 700 : 400, overflowWrap: "anywhere", minWidth: 0 }}>
                          {row.teamName}
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: i === 0 ? "var(--am-positive)" : "var(--am-text-muted)", fontVariantNumeric: "tabular-nums" }}>
                          {fmt(row.value)}
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--am-text-muted)", fontVariantNumeric: "tabular-nums", marginLeft: 6, minWidth: 20, textAlign: "right" }}>
                          {row.points}
                        </span>
                      </div>
                    );
                  })}
                </MCard>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
