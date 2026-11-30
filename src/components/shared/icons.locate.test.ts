import { describe, expect, it } from "vitest";
import { ICONS } from "./icons";

/**
 * `Icon` returns null for any name missing from ICONS, so a button using an
 * absent glyph renders empty with no error. The locate button depends on
 * `my_location`; this pins that the baked path data is present and non-empty.
 */
describe("icons: my_location", () => {
  it("is present in the ICONS map with path data", () => {
    expect(Object.prototype.hasOwnProperty.call(ICONS, "my_location")).toBe(true);
    expect(typeof ICONS.my_location).toBe("string");
    expect(ICONS.my_location).toMatch(/\bd="[^"]+"/);
  });
});
