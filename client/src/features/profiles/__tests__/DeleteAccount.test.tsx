import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { ApiError } from "../../../api/base";

const logout = vi.fn();
const toast = vi.fn();
vi.mock("../../../auth/AuthProvider", () => ({ useAuth: () => ({ logout }) }));
vi.mock("../../../contexts/ToastContext", () => ({ useToast: () => ({ toast }) }));
vi.mock("../api", () => ({ getAccountDeletion: vi.fn(), deleteAccount: vi.fn() }));

import { getAccountDeletion, deleteAccount } from "../api";
import DeleteAccount from "../components/DeleteAccount";

function renderIt() {
  return render(
    <MemoryRouter initialEntries={["/profile"]}>
      <Routes>
        <Route path="/profile" element={<DeleteAccount />} />
        <Route path="/" element={<div>Home page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("DeleteAccount", () => {
  it("shows nothing to an admin", async () => {
    vi.mocked(getAccountDeletion).mockResolvedValue({ allowed: false, block: { reason: "admin" } });
    const { container } = renderIt();
    await waitFor(() => expect(getAccountDeletion).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("tells a league member to ask the admin, with no delete button", async () => {
    vi.mocked(getAccountDeletion).mockResolvedValue({ allowed: false, block: { reason: "league" } });
    renderIt();
    expect(await screen.findByText(/your team needs a new owner/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("links each unfinished board for a commissioner", async () => {
    vi.mocked(getAccountDeletion).mockResolvedValue({
      allowed: false,
      block: { reason: "open_boards", boards: [{ id: 7, title: "Big Game" }, { id: 9, title: "Playoffs" }] },
    });
    renderIt();
    expect(await screen.findByRole("link", { name: "Big Game" })).toHaveAttribute("href", "/squares/7");
    expect(screen.getByRole("link", { name: "Playoffs" })).toHaveAttribute("href", "/squares/9");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("asks to confirm, then deletes, signs out and goes home", async () => {
    vi.mocked(getAccountDeletion).mockResolvedValue({ allowed: true, block: null });
    vi.mocked(deleteAccount).mockResolvedValue({ deleted: true });
    renderIt();

    fireEvent.click(await screen.findByRole("button", { name: "Delete my account" }));
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(screen.getByText(/can't be undone/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Yes, delete my account" }));
    expect(await screen.findByText("Home page")).toBeInTheDocument();
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith("Your account was deleted.", "success");
  });

  it("backs out with Keep my account", async () => {
    vi.mocked(getAccountDeletion).mockResolvedValue({ allowed: true, block: null });
    renderIt();
    fireEvent.click(await screen.findByRole("button", { name: "Delete my account" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep my account" }));
    expect(screen.queryByText(/can't be undone/)).not.toBeInTheDocument();
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it("shows the server's reason when it refuses, and stays signed in", async () => {
    vi.mocked(getAccountDeletion).mockResolvedValue({ allowed: true, block: null });
    vi.mocked(deleteAccount).mockRejectedValue(
      new ApiError({
        message: "This account can't be deleted yet.",
        status: 409,
        url: "/api/auth/delete-account",
        requestId: null,
        body: { error: "x", block: { reason: "open_boards", boards: [{ id: 3, title: "New Board" }] } },
      }),
    );
    renderIt();
    fireEvent.click(await screen.findByRole("button", { name: "Delete my account" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete my account" }));
    expect(await screen.findByRole("link", { name: "New Board" })).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("reports any other failure and stays signed in", async () => {
    vi.mocked(getAccountDeletion).mockResolvedValue({ allowed: true, block: null });
    vi.mocked(deleteAccount).mockRejectedValue(new Error("Network down"));
    renderIt();
    fireEvent.click(await screen.findByRole("button", { name: "Delete my account" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete my account" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Network down", "error"));
    expect(logout).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Yes, delete my account" })).not.toBeDisabled();
  });
});
