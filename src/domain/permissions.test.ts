import { describe, expect, it } from "vitest";
import {
  canChangeTaskOwnershipFor,
  canCreateInEpicFor,
  canEditEpicFor,
  canEditTaskFor,
  canMoveTaskToEpicFor,
} from "./permissions";

// Ownership-Spec §3 — must agree with the rules suite's "ownership scope" block.
const epics = [
  { id: "e_mine", ownerUid: "sam", coOwnerUids: [] },
  { id: "e_co", ownerUid: null, coOwnerUids: ["sam"] },
  { id: "e_other", ownerUid: "zed", coOwnerUids: [] },
];
const t = (over: Partial<{ leadUid: string | null; coOwnerUids: string[]; epicId: string | null }> = {}) => ({ leadUid: null, coOwnerUids: [], epicId: null, ...over });

describe("Scoped Editor reach (client mirror of the rules)", () => {
  it("edits tasks they lead or co-own, and every task in an epic they own or co-own", () => {
    expect(canEditTaskFor("lead", t({ leadUid: "sam" }), epics, "sam")).toBe(true);
    expect(canEditTaskFor("lead", t({ coOwnerUids: ["sam"] }), epics, "sam")).toBe(true);
    expect(canEditTaskFor("lead", t({ epicId: "e_mine" }), epics, "sam")).toBe(true);
    expect(canEditTaskFor("lead", t({ epicId: "e_co" }), epics, "sam")).toBe(true);
    expect(canEditTaskFor("lead", t({ epicId: "e_other", leadUid: "zed" }), epics, "sam")).toBe(false);
  });

  it("OW2: being named grants nothing without the role", () => {
    expect(canEditTaskFor("none", t({ leadUid: "sam", coOwnerUids: ["sam"], epicId: "e_mine" }), epics, "sam")).toBe(false);
    expect(canEditEpicFor("none", epics[0], "sam")).toBe(false);
    expect(canCreateInEpicFor("none", "e_mine", epics, "sam")).toBe(false);
  });

  it("editors reach everything", () => {
    expect(canEditTaskFor("all", t({ epicId: "e_other" }), epics, "eve")).toBe(true);
    expect(canChangeTaskOwnershipFor("all", t(), epics, "eve")).toBe(true);
    expect(canCreateInEpicFor("all", null, epics, "eve")).toBe(true);
  });

  it("OW4/OW7: create in own epics only; no epic-less creates", () => {
    expect(canCreateInEpicFor("lead", "e_mine", epics, "sam")).toBe(true);
    expect(canCreateInEpicFor("lead", "e_co", epics, "sam")).toBe(true);
    expect(canCreateInEpicFor("lead", "e_other", epics, "sam")).toBe(false);
    expect(canCreateInEpicFor("lead", null, epics, "sam")).toBe(false);
  });

  it("OW5: ownership of a task changes only through its epic", () => {
    expect(canChangeTaskOwnershipFor("lead", t({ leadUid: "sam" }), epics, "sam")).toBe(false);
    expect(canChangeTaskOwnershipFor("lead", t({ epicId: "e_mine" }), epics, "sam")).toBe(true);
  });

  it("OW6: stays in scope after a move", () => {
    expect(canMoveTaskToEpicFor("lead", t({ epicId: "e_mine" }), "e_other", epics, "sam")).toBe(false);
    expect(canMoveTaskToEpicFor("lead", t({ epicId: "e_co" }), "e_mine", epics, "sam")).toBe(true);
    expect(canMoveTaskToEpicFor("lead", t({ leadUid: "sam", epicId: "e_other" }), "e_mine", epics, "sam")).toBe(true);
  });
});
