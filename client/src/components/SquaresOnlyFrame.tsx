// Page frame for squares-only people (see hooks/useSquaresOnly): "/" opens
// their boards, and a league page they type in says "Not available" instead
// of loading league screens that have nothing for them. Tidiness, not
// security: the server already refuses league data to anyone not in the league.
import React from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useSquaresOnly } from "../hooks/useSquaresOnly";
import { squaresOnlyPathAllowed } from "../lib/navModel";

export function SquaresOnlyFrame({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const squaresOnly = useSquaresOnly();

  // Don't flash Today (and fire its league requests) while the answer is pending.
  if (squaresOnly === "pending") return pathname === "/" ? null : <>{children}</>;
  if (!squaresOnly) return <>{children}</>;
  if (pathname === "/") return <Navigate to="/squares" replace />;
  if (squaresOnlyPathAllowed(pathname)) return <>{children}</>;
  return (
    <div style={{ maxWidth: 640, margin: "0 auto", padding: "32px 16px", color: "var(--am-text)" }}>
      <h1 style={{ margin: 0, fontSize: 24 }}>Not available</h1>
      <p style={{ margin: "8px 0 0", fontSize: 17, color: "var(--am-text-muted)" }}>
        This page is for fantasy league members. <Link to="/squares" style={{ color: "var(--am-accent)" }}>Back to your squares boards</Link>
      </p>
    </div>
  );
}
