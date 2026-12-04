import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Epic, Feature, Pulse } from "@/types";
import { usePulseStore } from "@/stores/pulseStore";
// jsdom has no matchMedia; the fine-pointer (desktop) branch is under test.
vi.mock("@/hooks/useIsMobile", () => ({ useCoarsePointer: () => false }));

const { TasksTab } = await import("./TasksTab");

const feature = (over: Partial<Feature>): Feature =>
  ({ id: "f", title: "T", x: 0, y: 0, duration: 3, status: "planned", resources: [], children: [], epicId: null, ...over }) as Feature;

const features = [
  feature({ id: "a", title: "Señal de entrada", x: 5 }),
  feature({ id: "b", title: "Invoice PDF", x: 1 }),
  feature({ id: "c", title: "Login", x: 3, children: [{ id: "s1", title: "Reset password" } as never] }),
];
const epics = [{ id: "e1", name: "Epic", color: "#ff0000" } as Epic];

beforeEach(() => {
  usePulseStore.setState({ pulse: { id: "p1", name: "B" } as Pulse } as never);
});

function renderTab(over: Partial<Parameters<typeof TasksTab>[0]> = {}) {
  const onSelect = vi.fn();
  render(<TasksTab features={features} epics={epics} selectedId={null} onSelect={onSelect} details={null} {...over} />);
  return { onSelect, box: screen.getByPlaceholderText("Search tasks") as HTMLInputElement };
}
const rowNames = () => screen.queryAllByRole("listitem").map((li) => li.textContent);

describe("TasksTab", () => {
  it("lists all tasks sorted by start day when the query is empty", () => {
    renderTab();
    expect(rowNames().map((n) => n?.split("Planned")[0])).toEqual(["Invoice PDF", "Login", "Señal de entrada"]);
  });

  it("filters by query", () => {
    const { box } = renderTab();
    fireEvent.change(box, { target: { value: "invoice" } });
    expect(rowNames()).toHaveLength(1);
  });

  it("matches accent-insensitively (senal finds Señal)", () => {
    const { box } = renderTab();
    fireEvent.change(box, { target: { value: "senal" } });
    expect(screen.getByRole("button", { name: /Señal de entrada/ })).toBeTruthy();
    expect(rowNames()).toHaveLength(1);
  });

  it("shows the parent task when only a subtask matches", () => {
    const { box } = renderTab();
    fireEvent.change(box, { target: { value: "reset" } });
    expect(screen.getByRole("button", { name: /Login/ })).toBeTruthy();
    expect(screen.getByText("Subtask: Reset password")).toBeTruthy();
  });

  it("clicking a row calls onSelect and clears the query", () => {
    const { box, onSelect } = renderTab();
    fireEvent.change(box, { target: { value: "login" } });
    fireEvent.click(screen.getByRole("button", { name: /Login/ }));
    expect(onSelect).toHaveBeenCalledWith("c");
    expect(box.value).toBe("");
  });

  it("Escape clears the query", () => {
    const { box } = renderTab();
    fireEvent.change(box, { target: { value: "login" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box.value).toBe("");
  });

  it("clear button empties the query", () => {
    const { box } = renderTab();
    fireEvent.change(box, { target: { value: "login" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(box.value).toBe("");
  });

  it("shows a no-match message distinct from the empty-Beat message", () => {
    const { box } = renderTab();
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(screen.getByText("No tasks match “zzz”.")).toBeTruthy();
    expect(screen.queryByText("No tasks yet")).toBeNull();
  });

  it("shows 'No tasks yet' for a Beat with no tasks", () => {
    renderTab({ features: [] });
    expect(screen.getByText("No tasks yet")).toBeTruthy();
  });

  it("selected task with empty query shows the details", () => {
    renderTab({ selectedId: "a", details: <div>DETAILS FORM</div> });
    expect(screen.getByText("DETAILS FORM")).toBeTruthy();
    expect(rowNames()).toHaveLength(0);
  });

  it("selected task with a query shows results instead of details", () => {
    const { box } = renderTab({ selectedId: "a", details: <div>DETAILS FORM</div> });
    fireEvent.change(box, { target: { value: "log" } });
    expect(screen.queryByText("DETAILS FORM")).toBeNull();
    expect(rowNames()).toHaveLength(1);
  });

  it("ArrowDown then Enter opens the active row", () => {
    const { box, onSelect } = renderTab();
    fireEvent.change(box, { target: { value: "i" } });
    // matches: Invoice PDF (x=1), Login (x=3), Señal de entrada (x=5)
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("c");
  });
});
