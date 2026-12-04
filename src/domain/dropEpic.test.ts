import { describe, it, expect } from "vitest";
import { resolveDropEpic } from "./dropEpic";

describe("resolveDropEpic", () => {
  it("passes an allowed change through", () => {
    expect(resolveDropEpic("a", "b", true)).toEqual({ epicId: "b", blocked: false });
  });
  it("keeps the current epic when the change is refused", () => {
    expect(resolveDropEpic("a", "b", false)).toEqual({ epicId: "a", blocked: true });
    expect(resolveDropEpic(null, "b", false)).toEqual({ epicId: null, blocked: true });
    expect(resolveDropEpic(undefined, "b", false)).toEqual({ epicId: null, blocked: true });
  });
  it("never blocks a no-op", () => {
    expect(resolveDropEpic("a", "a", false)).toEqual({ epicId: "a", blocked: false });
    expect(resolveDropEpic(undefined, null, false)).toEqual({ epicId: null, blocked: false });
  });
});
