import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("../../../api/base", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../../../api/base");
  return { ...actual, API_BASE: "/api", fetchJsonApi: vi.fn() };
});

import { ApiError, fetchJsonApi } from "../../../api/base";
import AdminDeleteUser from "../components/AdminDeleteUser";

const fetchMock = vi.mocked(fetchJsonApi);
const USER = { id: 42, email: "Pat@Example.com", name: "Pat" };

function renderPanel() {
  const onDeleted = vi.fn();
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <AdminDeleteUser user={USER} onDeleted={onDeleted} onClose={onClose} />
    </MemoryRouter>,
  );
  return { onDeleted, onClose };
}

beforeEach(() => fetchMock.mockReset());

describe("AdminDeleteUser", () => {
  it("lists the unfinished leagues and teams, links each to its commissioner page, and offers no delete", async () => {
    fetchMock.mockResolvedValueOnce({
      alreadyDeleted: false,
      allowed: false,
      block: { reason: "active_league", leagues: [{ id: 20, name: "OGBA", season: 2026, teams: [{ id: 7, name: "Los Doyers" }] }] },
    });
    renderPanel();
    expect(await screen.findByRole("link", { name: "OGBA 2026" })).toHaveAttribute("href", "/commissioner/20");
    expect(screen.getByText(/owns Los Doyers/)).toBeInTheDocument();
    expect(screen.getByText(/hands their team to/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/users/42/deletion");
    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();
    expect(screen.queryByLabelText("Type their email to confirm")).toBeNull();
  });

  it("explains an admin account, open boards and an already-deleted account", async () => {
    fetchMock.mockResolvedValueOnce({ alreadyDeleted: false, allowed: false, block: { reason: "admin" } });
    const { unmount } = render(<MemoryRouter><AdminDeleteUser user={USER} onDeleted={vi.fn()} onClose={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText(/Take away admin first/)).toBeInTheDocument();
    unmount();

    fetchMock.mockResolvedValueOnce({ alreadyDeleted: false, allowed: false, block: { reason: "open_boards", boards: [{ id: 5, title: "Super Bowl" }] } });
    const second = render(<MemoryRouter><AdminDeleteUser user={USER} onDeleted={vi.fn()} onClose={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByRole("link", { name: "Super Bowl" })).toHaveAttribute("href", "/squares/5");
    second.unmount();

    fetchMock.mockResolvedValueOnce({ alreadyDeleted: true, allowed: false, block: null });
    renderPanel();
    expect(await screen.findByText("This account was already deleted.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();
  });

  it("deletes only after their email is typed, sending what was typed", async () => {
    fetchMock.mockResolvedValueOnce({ alreadyDeleted: false, allowed: true, block: null });
    const { onDeleted } = renderPanel();
    const button = await screen.findByRole("button", { name: "Delete account" });
    expect(button).toBeDisabled();
    const input = screen.getByLabelText("Type their email to confirm");
    fireEvent.change(input, { target: { value: "pat@example.co" } });
    expect(button).toBeDisabled();
    fireEvent.change(input, { target: { value: " pat@example.com " } });
    expect(button).toBeEnabled();

    fetchMock.mockResolvedValueOnce({ deleted: true, signInDeleted: true });
    fireEvent.click(button);
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(true));
    expect(fetchMock).toHaveBeenLastCalledWith("/api/admin/users/42/delete", {
      method: "POST",
      body: JSON.stringify({ confirmEmail: "pat@example.com" }),
    });
  });

  it("a block found at delete time replaces the confirm with the reasons", async () => {
    fetchMock.mockResolvedValueOnce({ alreadyDeleted: false, allowed: true, block: null });
    const { onDeleted } = renderPanel();
    fireEvent.change(await screen.findByLabelText("Type their email to confirm"), { target: { value: USER.email } });
    fetchMock.mockRejectedValueOnce(
      new ApiError({
        message: "This account can't be deleted yet.",
        status: 409,
        url: "/api/admin/users/42/delete",
        requestId: null,
        body: { error: "This account can't be deleted yet.", block: { reason: "active_league", leagues: [{ id: 20, name: "OGBA", season: 2026, teams: [] }] } },
        serverMessage: "This account can't be deleted yet.",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This account can't be deleted yet.");
    expect(screen.getByRole("link", { name: "OGBA 2026" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("Close calls back", async () => {
    fetchMock.mockResolvedValueOnce({ alreadyDeleted: true, allowed: false, block: null });
    const { onClose } = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });
});
