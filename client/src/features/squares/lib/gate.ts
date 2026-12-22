import { createContext, useContext } from "react";
import type { BoardSummary } from "../api";

export type GateState = { status: "loading" } | { status: "closed" } | { status: "open"; hidden: boolean; boards: BoardSummary[]; reload: () => void };
export const GateContext = createContext<GateState>({ status: "loading" });
export const useSquaresGate = () => useContext(GateContext);
