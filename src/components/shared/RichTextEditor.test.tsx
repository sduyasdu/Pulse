import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RichTextEditor } from "./RichTextEditor";

const HTML = '<p>see <a href="https://example.com">site</a> and plain</p>';
const OPEN = "Open link in a new tab";

function setup(disabled = false) {
  const { container } = render(<RichTextEditor value={HTML} disabled={disabled} onChange={() => {}} />);
  const surface = container.querySelector("[contenteditable]") as HTMLElement;
  return { surface, anchor: surface.querySelector("a") as HTMLAnchorElement, p: surface.querySelector("p") as HTMLElement };
}

function placeCaret(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

async function selectionChange() {
  await act(async () => { document.dispatchEvent(new Event("selectionchange")); });
}

describe("RichTextEditor open-link bar", () => {
  it("shows an open-link anchor when the caret is inside a link", async () => {
    const { surface, anchor } = setup();
    // jsdom only treats contentEditable as focusable with an explicit tabindex.
    surface.tabIndex = 0;
    surface.focus();
    expect(document.activeElement).toBe(surface);
    placeCaret(anchor.firstChild!, 2);
    await selectionChange();
    const open = screen.getByTitle(OPEN) as HTMLAnchorElement;
    expect(open.getAttribute("href")).toBe("https://example.com");
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toContain("noopener");
  });

  it("shows no bar when the caret is outside any link", async () => {
    const { surface, p } = setup();
    surface.tabIndex = 0;
    surface.focus();
    placeCaret(p.firstChild!, 1);
    await selectionChange();
    expect(screen.queryByTitle(OPEN)).toBeNull();
  });

  it("hides the bar on blur", async () => {
    const { surface, anchor } = setup();
    surface.tabIndex = 0;
    surface.focus();
    placeCaret(anchor.firstChild!, 2);
    await selectionChange();
    expect(screen.getByTitle(OPEN)).toBeTruthy();
    await act(async () => { fireEvent.blur(surface); });
    expect(screen.queryByTitle(OPEN)).toBeNull();
  });

  it("never shows the bar when disabled", async () => {
    const { surface, anchor } = setup(true);
    surface.tabIndex = 0;
    surface.focus();
    placeCaret(anchor.firstChild!, 2);
    await selectionChange();
    expect(screen.queryByTitle(OPEN)).toBeNull();
  });

  it("ignores selection changes while the editor is not focused", async () => {
    const { anchor } = setup();
    placeCaret(anchor.firstChild!, 2);
    await selectionChange();
    expect(screen.queryByTitle(OPEN)).toBeNull();
  });

  it("the edit button opens the URL input prefilled with the href", async () => {
    const { surface, anchor } = setup();
    surface.tabIndex = 0;
    surface.focus();
    placeCaret(anchor.firstChild!, 2);
    await selectionChange();
    // The toolbar has a same-named button; the bar's own edit button is the open link's sibling.
    fireEvent.click(screen.getByTitle(OPEN).parentElement!.querySelector("button")!);
    const input = screen.getByPlaceholderText("Paste or type a URL…") as HTMLInputElement;
    expect(input.value).toBe("https://example.com");
    expect(screen.queryByTitle(OPEN)).toBeNull();
  });
});
