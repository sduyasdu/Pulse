import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Feature, Pulse } from "@/types";
import { usePulseStore } from "@/stores/pulseStore";

/**
 * The "Show on canvas" button in the DetailsTab header. It has to exist for
 * viewers too (it only moves the view, it writes nothing), so it is gated on
 * the `onLocate` prop alone and not on `canCreateDelete`.
 *
 * Its icon is looked up by name in icons.ts; an unknown name makes `Icon`
 * render null, leaving a button with no content and nothing to click. The svg
 * assertion guards that.
 */

// Children that talk to Firebase or are irrelevant to the header.
vi.mock("@/components/comments/Comments", () => ({ Comments: () => null }));
vi.mock("@/components/comments/AllCommentsPanel", () => ({ AllCommentsPanel: () => null }));
vi.mock("./FeatureActivity", () => ({ FeatureActivity: () => null }));
vi.mock("./FeatureCosts", () => ({ FeatureCosts: () => null }));
vi.mock("@/components/shared/CoOwnersField", () => ({ CoOwnersField: () => null }));
vi.mock("@/components/shared/Attachments", () => ({ Attachments: () => null }));
vi.mock("@/hooks/useIsMobile", () => ({ useCoarsePointer: () => false, useIsMobile: () => false }));

const { DetailsTab } = await import("./DetailsTab");

const pulse = { id: "p1", name: "Test Beat" } as Pulse;
const feature = (over: Partial<Feature> = {}): Feature =>
  ({
    id: "f1",
    title: "Invoice PDF",
    x: 100,
    y: 20,
    duration: 5,
    work: 1,
    status: "planned",
    resources: [],
    subtasks: [],
    epicId: null,
    ...over,
  }) as Feature;

beforeEach(() => {
  usePulseStore.setState({
    pulse,
    epics: [],
    resources: [],
    features: [],
    patchFeature: vi.fn(),
  } as never);
});

function renderTab({
  canEdit = true,
  onLocate,
}: { canEdit?: boolean; onLocate?: () => void } = {}) {
  return render(
    <DetailsTab
      feature={feature()}
      canEdit={canEdit}
      onClose={() => {}}
      onDuplicate={() => {}}
      onLocate={onLocate}
    />,
  );
}

const locateButton = () => screen.queryByRole("button", { name: "Show on canvas" });

describe("DetailsTab: Show on canvas button", () => {
  it("renders when onLocate is passed", () => {
    renderTab({ onLocate: () => {} });
    expect(locateButton()).not.toBeNull();
  });

  it("calls onLocate once when clicked", () => {
    const onLocate = vi.fn();
    renderTab({ onLocate });
    fireEvent.click(locateButton()!);
    expect(onLocate).toHaveBeenCalledTimes(1);
  });

  it("is absent when onLocate is omitted", () => {
    renderTab();
    expect(locateButton()).toBeNull();
  });

  it("is present for a viewer (canEdit=false)", () => {
    const onLocate = vi.fn();
    renderTab({ canEdit: false, onLocate });
    const btn = locateButton();
    expect(btn).not.toBeNull();
    fireEvent.click(btn!);
    expect(onLocate).toHaveBeenCalledTimes(1);
  });

  it("contains a rendered svg icon (my_location resolves)", () => {
    renderTab({ onLocate: () => {} });
    const btn = locateButton()!;
    expect(btn.querySelector("svg")).not.toBeNull();
    expect(btn.querySelectorAll("svg path").length).toBeGreaterThan(0);
  });
});
