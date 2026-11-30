import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Epic, Feature, Pulse } from "@/types";
import { usePulseStore } from "@/stores/pulseStore";

// jsdom has no matchMedia; EpicsTab reads the pointer type through this hook.
vi.mock("@/hooks/useIsMobile", () => ({ useCoarsePointer: () => false, useIsMobile: () => true }));
vi.mock("@/stores/confirmStore", () => ({ confirmAt: () => Promise.resolve(false) }));

// Children that talk to Firebase or are irrelevant here.
vi.mock("@/components/presence/PresenceBar", () => ({ PresenceBar: () => null }));
vi.mock("@/components/notifications/NotificationsBell", () => ({ NotificationsBell: () => null }));
vi.mock("@/components/shared/ConnectionStatus", () => ({ ConnectionStatus: () => null }));
vi.mock("@/components/leftPanel/TeamTab", () => ({ TeamTab: () => <div>team-tab</div> }));
vi.mock("@/components/leftPanel/ActivityTab", () => ({ ActivityTab: () => <div>activity-tab</div> }));
vi.mock("@/components/leftPanel/DetailsTab", () => ({ DetailsTab: () => <div>details-tab</div> }));
vi.mock("@/components/comments/AllCommentsPanel", () => ({ AllCommentsPanel: () => null }));
vi.mock("@/components/help/HelpDrawer", () => ({ HelpDrawer: () => null }));
vi.mock("@/components/dashboard/CollaboratorsDialog", () => ({ CollaboratorsDialog: () => null }));
vi.mock("@/components/shared/SharePulseButton", () => ({ SharePulseButton: () => null }));
vi.mock("@/components/shared/StoreToasts", () => ({ StoreToasts: () => null }));
vi.mock("@/components/shared/ArchivedBanner", () => ({ ArchivedBanner: () => null }));

const { MobilePulseView } = await import("./MobilePulseView");

const epic = (id: string, name: string, y0: number, y1: number): Epic =>
  ({ id, name, color: "#8B5CF6", initialColor: "#8B5CF6", y0, y1 }) as Epic;
const feat = (id: string, title: string, epicId: string | null): Feature =>
  ({ id, title, x: 100, y: 20, duration: 5, work: 1, status: "planned", resources: [], epicId }) as Feature;

const EPICS = [epic("e1", "Billing", 100, 230), epic("e2", "Onboarding", 300, 500)];
const FEATURES = [feat("f1", "Invoice PDF", "e1"), feat("f2", "Welcome email", "e2"), feat("f3", "Loose task", null)];

let addEpic: ReturnType<typeof vi.fn>;
let addFeature: ReturnType<typeof vi.fn>;

const pulse = { id: "p1", name: "Test Beat" } as Pulse;

function renderView(canEdit = true) {
  return render(
    <MemoryRouter>
      <MobilePulseView
        pulse={pulse}
        canEdit={canEdit}
        canEditFeature={() => canEdit}
        myRole="owner"
        uid="u1"
        onUnarchive={() => {}}
      />
    </MemoryRouter>,
  );
}

const tabBtn = (name: RegExp) => screen.getByRole("button", { name });
const goEpics = () => fireEvent.click(tabBtn(/^\s*(view_agenda)?\s*Epics$/i));

beforeEach(() => {
  addEpic = vi.fn().mockResolvedValue("new-epic");
  addFeature = vi.fn().mockResolvedValue("new-feature");
  usePulseStore.setState({ epics: EPICS, features: FEATURES, resources: [], addEpic, addFeature } as never);
});

describe("MobilePulseView epics tab", () => {
  it("has an Epics tab that lists the epics", () => {
    renderView();
    expect(screen.queryByDisplayValue("Billing")).toBeNull();
    goEpics();
    expect(screen.getByDisplayValue("Billing")).toBeTruthy();
    expect(screen.getByDisplayValue("Onboarding")).toBeTruthy();
  });

  it("+ on Epics adds an epic below the existing ones with a real span", async () => {
    renderView();
    goEpics();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Add epic" }).at(-1)!); });
    expect(addEpic).toHaveBeenCalledTimes(1);
    const [y0, span] = addEpic.mock.calls[0];
    expect(y0).toBe(500 + 24);
    expect(span.maxX).toBeGreaterThan(span.minX);
    expect(addFeature).not.toHaveBeenCalled();
  });

  it("+ on Epics with no epics uses y0 >= 10", async () => {
    usePulseStore.setState({ epics: [] } as never);
    renderView();
    goEpics();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Add epic" }).at(-1)!); });
    expect(addEpic.mock.calls[0][0]).toBeGreaterThanOrEqual(10);
    expect(addEpic.mock.calls[0][0]).toBe(10);
  });

  it("+ on Tasks adds a task, not an epic", async () => {
    renderView();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "+ Add task" })); });
    expect(addFeature).toHaveBeenCalledTimes(1);
    expect(addEpic).not.toHaveBeenCalled();
  });

  it("read-only: no + on Tasks or Epics, nothing added", () => {
    renderView(false);
    expect(screen.queryByRole("button", { name: "+ Add task" })).toBeNull();
    goEpics();
    expect(screen.queryByRole("button", { name: "+ Add task" })).toBeNull();
    // EpicsTab's own header button is also hidden when it cannot edit.
    expect(screen.queryByRole("button", { name: "Add epic" })).toBeNull();
    expect(addEpic).not.toHaveBeenCalled();
    expect(addFeature).not.toHaveBeenCalled();
  });

  it("no + on Team or Activity", () => {
    renderView();
    fireEvent.click(tabBtn(/Team$/));
    expect(screen.getByText("team-tab")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ Add task" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add epic" })).toBeNull();
    fireEvent.click(tabBtn(/Activity$/));
    expect(screen.getByText("activity-tab")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ Add task" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add epic" })).toBeNull();
  });

  it("selects the epic that addEpic resolved, focusing its name", async () => {
    const created = epic("new-epic", "New epic", 600, 730);
    // Ordering 1 of 2: the row appears after the id resolves.
    addEpic = vi.fn().mockResolvedValue("new-epic");
    usePulseStore.setState({ addEpic } as never);
    renderView();
    goEpics();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Add epic" }).at(-1)!); });
    await act(async () => { usePulseStore.setState({ epics: [...EPICS, created] } as never); });
    const input = screen.getByDisplayValue("New epic") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
  });

  it("focuses the new epic's name when the snapshot lands before addEpic resolves", async () => {
    // Ordering 2 of 2 — the one Firestore actually produces: the local
    // snapshot adds the row at once, but setDoc resolves only on server ack,
    // so the row is already mounted (unselected) when the selection arrives.
    // A mount-only autoFocus missed this and the name was never focused.
    const created = epic("new-epic", "New epic", 600, 730);
    addEpic = vi.fn().mockImplementation(async () => {
      usePulseStore.setState({ epics: [...EPICS, created] } as never);
      await Promise.resolve();
      return "new-epic";
    });
    usePulseStore.setState({ addEpic } as never);
    renderView();
    goEpics();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Add epic" }).at(-1)!); });
    const input = screen.getByDisplayValue("New epic") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
  });

  it("epic filter narrows Tasks and the chip clears it", () => {
    renderView();
    expect(screen.getByText("Welcome email")).toBeTruthy();
    goEpics();
    const toggles = screen.getAllByRole("button", { name: "Show only this epic on the canvas" });
    fireEvent.click(toggles[0]); // Billing
    fireEvent.click(tabBtn(/Tasks$/));
    expect(screen.getByText("Invoice PDF")).toBeTruthy();
    expect(screen.queryByText("Welcome email")).toBeNull();
    expect(screen.queryByText("Loose task")).toBeNull();
    const chip = screen.getByRole("button", { name: "Showing 1 epic(s) — show all" });
    fireEvent.click(chip);
    expect(screen.queryByRole("button", { name: /show all/ })).toBeNull();
    expect(screen.getByText("Welcome email")).toBeTruthy();
    expect(screen.getByText("Loose task")).toBeTruthy();
  });
});
