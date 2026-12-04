// Multi-tenant isolation tests for firestore.rules, run against the local
// Firestore emulator (no live Firebase project needed — see package.json's
// `test:rules` script, which wraps this in `firebase emulators:exec`).
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { readFileSync } from "node:fs";
import {
  collection,
  arrayRemove,
  arrayUnion,
  deleteDoc,
  doc,
  type Firestore,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

const PROJECT_ID = "demo-pulse-rules-test";

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync("firestore.rules", "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
  });
});

afterEach(async () => {
  await testEnv.clearFirestore();
});

afterAll(async () => {
  await testEnv.cleanup();
});

/** Write directly, bypassing security rules — for arranging test fixtures. */
async function seed(fn: (db: Firestore) => Promise<void>) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore()));
}

/** A signed-in caller with a CONFIRMED address — the normal case, since Google
 * supplies one and password users confirm at signup. Anywhere an email decides
 * access, the rules require `email_verified` (see `myVerifiedEmail`), so a
 * helper that omitted it would make every legitimate flow look broken. */
function dbAs(uid: string | null, email?: string) {
  const ctx = uid
    ? testEnv.authenticatedContext(uid, email ? { email, email_verified: true } : undefined)
    : testEnv.unauthenticatedContext();
  return ctx.firestore();
}

/** Signed in, address NOT confirmed. The attacker in the case this guards
 * against: register the address of a colleague who has not signed up yet, never
 * confirm it, and claim their invitation. */
function dbAsUnverified(uid: string, email: string) {
  return testEnv.authenticatedContext(uid, { email, email_verified: false }).firestore();
}

async function seedPulse(pulseId: string, createdBy: string, members: Record<string, { email: string; role: string }>) {
  await seed(async (db) => {
    await setDoc(doc(db, "pulses", pulseId), {
      workspaceId: "w1",
      name: "Test Pulse",
      createdBy,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      graphConfig: { stepPx: 16, workPerStep: 1 },
    });
    for (const [uid, m] of Object.entries(members)) {
      await setDoc(doc(db, "pulses", pulseId, "pulseMembers", uid), {
        uid,
        email: m.email,
        role: m.role,
        joinedAt: Date.now(),
      });
    }
  });
}

describe("cross-tenant isolation", () => {
  it("denies a non-member reading the pulse doc, its subcollections, or by guessing IDs", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "features", "f1"), { title: "secret", x: 0, y: 0, duration: 1, status: "planned", resources: [] });
    });

    const bob = dbAs("bob", "bob@example.com");
    await assertFails(getDoc(doc(bob, "pulses", "p1")));
    await assertFails(getDoc(doc(bob, "pulses", "p1", "features", "f1")));
    await assertFails(getDoc(doc(bob, "pulses", "p1", "pulseMembers", "alice")));
    // guessing a made-up pulse id doesn't help either
    await assertFails(getDoc(doc(bob, "pulses", "does-not-exist", "features", "f1")));
  });

  it("denies a non-member writing into another tenant's Pulse", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(
      setDoc(doc(bob, "pulses", "p1", "features", "f-bob"), { title: "hijack", x: 0, y: 0, duration: 1, status: "planned", resources: [] }),
    );
  });

  it("denies anonymous (signed-out) access entirely", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    const anon = dbAs(null);
    await assertFails(getDoc(doc(anon, "pulses", "p1")));
  });

  it("lets a member list a subcollection at a known pulseId (plain, non-collection-group list)", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "features", "f1"), { title: "x", x: 0, y: 0, duration: 1, status: "planned", resources: [] });
    });
    const alice = dbAs("alice", "alice@example.com");
    const snap = await assertSucceeds(getDocs(collection(alice, "pulses", "p1", "features")));
    expect(snap.size).toBe(1);
  });
});

describe("role enforcement within a Pulse", () => {
  it("lets a viewer read but not write", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      bob: { email: "bob@example.com", role: "viewer" },
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertSucceeds(getDoc(doc(bob, "pulses", "p1")));
    await assertFails(
      setDoc(doc(bob, "pulses", "p1", "features", "f1"), { title: "x", x: 0, y: 0, duration: 1, status: "planned", resources: [] }),
    );
  });

  it("lets an editor write features/epics/resources but not delete the Pulse or change membership roles", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      carol: { email: "carol@example.com", role: "editor" },
      bob: { email: "bob@example.com", role: "viewer" },
    });
    const carol = dbAs("carol", "carol@example.com");
    await assertSucceeds(
      setDoc(doc(carol, "pulses", "p1", "features", "f1"), { title: "x", x: 0, y: 0, duration: 1, status: "planned", resources: [] }),
    );
    await assertFails(deleteDoc(doc(carol, "pulses", "p1")));
    await assertFails(updateDoc(doc(carol, "pulses", "p1", "pulseMembers", "bob"), { role: "editor" }));
  });

  it("lets an owner do everything, including deleting the Pulse and managing members", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      bob: { email: "bob@example.com", role: "viewer" },
    });
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(
      setDoc(doc(alice, "pulses", "p1", "epics", "e1"), { name: "Epic", color: "#000", y0: 0, y1: 100 }),
    );
    await assertSucceeds(updateDoc(doc(alice, "pulses", "p1", "pulseMembers", "bob"), { role: "editor" }));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1")));
  });
});

describe("granular roles (Permissions-Spec §4)", () => {
  const leadCaps = { readScope: "all", editScope: "lead", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false };

  async function seedLeadFixture() {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "lee"), { uid: "lee", email: "lee@example.com", role: "taskLead", joinedAt: Date.now(), caps: leadCaps });
      await setDoc(doc(db, "pulses", "p1", "features", "f_led"), { title: "led", x: 0, y: 0, duration: 1, status: "planned", resources: [], leadUid: "lee", assignedUids: ["lee"] });
      await setDoc(doc(db, "pulses", "p1", "features", "f_other"), { title: "other", x: 0, y: 0, duration: 1, status: "planned", resources: [], leadUid: "zed", assignedUids: ["zed"] });
    });
  }

  it("Task Lead may update a task they lead, but not one they don't", async () => {
    await seedLeadFixture();
    const lee = dbAs("lee", "lee@example.com");
    await assertSucceeds(updateDoc(doc(lee, "pulses", "p1", "features", "f_led"), { title: "renamed" }));
    await assertFails(updateDoc(doc(lee, "pulses", "p1", "features", "f_other"), { title: "sneaky" }));
  });

  it("Task Lead may not reassign the lead to escape scope", async () => {
    await seedLeadFixture();
    const lee = dbAs("lee", "lee@example.com");
    await assertFails(updateDoc(doc(lee, "pulses", "p1", "features", "f_led"), { leadUid: "zed" }));
  });

  it("Task Lead may not create or delete features", async () => {
    await seedLeadFixture();
    const lee = dbAs("lee", "lee@example.com");
    await assertFails(setDoc(doc(lee, "pulses", "p1", "features", "f_new"), { title: "x", x: 0, y: 0, duration: 1, status: "planned", resources: [] }));
    await assertFails(deleteDoc(doc(lee, "pulses", "p1", "features", "f_led")));
  });

  it("Task Lead reads the whole Pulse (full read scope)", async () => {
    await seedLeadFixture();
    const lee = dbAs("lee", "lee@example.com");
    await assertSucceeds(getDoc(doc(lee, "pulses", "p1", "features", "f_other")));
  });

  it("a caps editor (editScope 'all') can update any feature", async () => {
    await seedLeadFixture();
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "ed"), { uid: "ed", email: "ed@example.com", role: "editor", joinedAt: Date.now(), caps: { ...leadCaps, editScope: "all" } });
    });
    const ed = dbAs("ed", "ed@example.com");
    await assertSucceeds(updateDoc(doc(ed, "pulses", "p1", "features", "f_other"), { title: "ok" }));
  });

  it("a member cannot self-escalate caps (only photo self-write is allowed)", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      bob: { email: "bob@example.com", role: "viewer" },
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertSucceeds(updateDoc(doc(bob, "pulses", "p1", "pulseMembers", "bob"), { photoURL: "data:img" }));
    await assertFails(updateDoc(doc(bob, "pulses", "p1", "pulseMembers", "bob"), { caps: { ...leadCaps, editScope: "all" } }));
    await assertFails(updateDoc(doc(bob, "pulses", "p1", "pulseMembers", "bob"), { role: "editor" }));
  });

  // Subtask-Move-Spec SM10/SM14: a move between tasks is one writeBatch over
  // both children arrays, and the rules are NOT changed for it. The claim that
  // it can never duplicate or lose a subtask rests on the batch failing whole
  // when either doc is refused — pinned here, both the allow and the deny.
  describe("subtask move — one batch over two tasks", () => {
    const sub = { id: "s1", title: "Draft copy", status: "planned", resources: [] };
    async function seedMoveFixture() {
      await seedLeadFixture();
      await seed(async (db) => {
        await setDoc(doc(db, "pulses", "p1", "features", "f_led"), { title: "led", x: 0, y: 0, duration: 1, status: "planned", resources: [], leadUid: "lee", assignedUids: ["lee"], children: [sub] });
        await setDoc(doc(db, "pulses", "p1", "features", "f_led2"), { title: "led2", x: 0, y: 0, duration: 1, status: "planned", resources: [], leadUid: "lee", assignedUids: ["lee"], children: [] });
        await setDoc(doc(db, "pulses", "p1", "pulseMembers", "ed"), { uid: "ed", email: "ed@example.com", role: "editor", joinedAt: Date.now(), caps: { ...leadCaps, editScope: "all" } });
      });
    }
    const move = (db: Firestore, from: string, to: string) => {
      const b = writeBatch(db);
      b.update(doc(db, "pulses", "p1", "features", from), { children: [] });
      b.update(doc(db, "pulses", "p1", "features", to), { children: [sub] });
      return b.commit();
    };
    const childrenOf = async (id: string) => {
      let out: unknown;
      await seed(async (db) => { out = (await getDoc(doc(db, "pulses", "p1", "features", id))).data()?.children; });
      return out;
    };

    it("an editor may move a subtask between any two tasks", async () => {
      await seedMoveFixture();
      await assertSucceeds(move(dbAs("ed", "ed@example.com"), "f_led", "f_other"));
      expect(await childrenOf("f_other")).toEqual([sub]);
    });

    it("a Task Lead may move between two tasks they lead", async () => {
      await seedMoveFixture();
      await assertSucceeds(move(dbAs("lee", "lee@example.com"), "f_led", "f_led2"));
    });

    it("a Task Lead moving into a task they don't lead is refused WHOLE — the source keeps it", async () => {
      await seedMoveFixture();
      await assertFails(move(dbAs("lee", "lee@example.com"), "f_led", "f_other"));
      expect(await childrenOf("f_led")).toEqual([sub]);
      expect(await childrenOf("f_other")).toBeUndefined();
    });
  });

  const beatCaps = { readScope: "beat", editScope: "none", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false };

  async function seedBeatFixture() {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "mo"), { uid: "mo", email: "mo@example.com", role: "myBeatViewer", joinedAt: Date.now(), caps: beatCaps });
      await setDoc(doc(db, "pulses", "p1", "features", "f_mine"), { title: "mine", x: 0, y: 0, duration: 1, status: "planned", resources: [], assignedUids: ["mo"], leadUid: null });
      await setDoc(doc(db, "pulses", "p1", "features", "f_not"), { title: "not", x: 0, y: 0, duration: 1, status: "planned", resources: [], assignedUids: ["zed"], leadUid: null });
    });
  }

  it("My-Beat Viewer reads a feature they're assigned to, not one they aren't", async () => {
    await seedBeatFixture();
    const mo = dbAs("mo", "mo@example.com");
    await assertSucceeds(getDoc(doc(mo, "pulses", "p1", "features", "f_mine")));
    await assertFails(getDoc(doc(mo, "pulses", "p1", "features", "f_not")));
  });

  it("My-Beat Viewer's array-contains query succeeds; an unconstrained list is rejected", async () => {
    await seedBeatFixture();
    const mo = dbAs("mo", "mo@example.com");
    await assertSucceeds(getDocs(query(collection(mo, "pulses", "p1", "features"), where("assignedUids", "array-contains", "mo"))));
    await assertFails(getDocs(collection(mo, "pulses", "p1", "features")));
  });

  it("My-Beat Viewer cannot write features", async () => {
    await seedBeatFixture();
    const mo = dbAs("mo", "mo@example.com");
    await assertFails(updateDoc(doc(mo, "pulses", "p1", "features", "f_mine"), { title: "hax" }));
  });

  it("a full viewer (legacy, no caps) can list all features", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      viv: { email: "viv@example.com", role: "viewer" },
    });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "features", "f1"), { title: "x", x: 0, y: 0, duration: 1, status: "planned", resources: [] });
    });
    const viv = dbAs("viv", "viv@example.com");
    await assertSucceeds(getDocs(collection(viv, "pulses", "p1", "features")));
  });

  it("a join link may grant the scoped roles, but never owner", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(updateDoc(doc(alice, "pulses", "p1"), { invite: { token: "t1", role: "taskLead" } }));
    await assertSucceeds(updateDoc(doc(alice, "pulses", "p1"), { invite: { token: "t2", role: "myBeatViewer" } }));
    await assertFails(updateDoc(doc(alice, "pulses", "p1"), { invite: { token: "t3", role: "owner" } }));
  });

  it("scope is role-derived: no-caps and forged-caps scoped members are still enforced", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seed(async (db) => {
      // As a link-join creates it: role only, no caps.
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "mo"), { uid: "mo", email: "mo@example.com", role: "myBeatViewer", joinedAt: Date.now() });
      // Forged escalated caps — must be IGNORED (scope comes from the role).
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "hax"), { uid: "hax", email: "hax@example.com", role: "myBeatViewer", joinedAt: Date.now(), caps: { readScope: "all", editScope: "all" } });
      await setDoc(doc(db, "pulses", "p1", "features", "f_mine"), { title: "m", x: 0, y: 0, duration: 1, status: "planned", resources: [], assignedUids: ["mo"] });
      await setDoc(doc(db, "pulses", "p1", "features", "f_theirs"), { title: "t", x: 0, y: 0, duration: 1, status: "planned", resources: [], assignedUids: ["zed"] });
    });
    const mo = dbAs("mo", "mo@example.com");
    await assertSucceeds(getDoc(doc(mo, "pulses", "p1", "features", "f_mine")));
    await assertFails(getDocs(collection(mo, "pulses", "p1", "features")));
    const hax = dbAs("hax", "hax@example.com");
    await assertFails(getDocs(collection(hax, "pulses", "p1", "features"))); // caps ignored → still beat-scoped
    await assertFails(getDoc(doc(hax, "pulses", "p1", "features", "f_theirs")));
    await assertFails(updateDoc(doc(hax, "pulses", "p1", "features", "f_theirs"), { title: "x" })); // caps ignored → no edit
  });
});

describe("activity log (Changelog-Spec)", () => {
  const entry = (actorUid: string, extra: Record<string, unknown> = {}) => ({
    actorUid, actorEmail: `${actorUid}@example.com`, at: Date.now(),
    entityKind: "feature", entityId: "f1", entityName: "Login", verb: "edit",
    summary: "edited Login", source: "client", ...extra,
  });

  it("a member may append an entry about their own action, but not forge the actor or mutate it", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "editor" }, bob: { email: "bob@example.com", role: "editor" } });
    const bob = dbAs("bob", "bob@example.com");
    await assertSucceeds(setDoc(doc(bob, "pulses", "p1", "activity", "a1"), entry("bob", { scopeUids: ["bob"] })));
    await assertFails(setDoc(doc(bob, "pulses", "p1", "activity", "a2"), entry("alice"))); // forged actor
    await assertFails(setDoc(doc(bob, "pulses", "p1", "activity", "a3"), entry("bob", { source: "server" }))); // client can't claim server
    await assertFails(updateDoc(doc(bob, "pulses", "p1", "activity", "a1"), { summary: "tampered" }));
    await assertFails(deleteDoc(doc(bob, "pulses", "p1", "activity", "a1")));
  });

  it("full readers see all activity; a My-Beat Viewer sees only their-beat entries via array-contains", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "mo"), { uid: "mo", email: "mo@example.com", role: "myBeatViewer", joinedAt: Date.now() });
      await setDoc(doc(db, "pulses", "p1", "activity", "a_mine"), { ...entry("alice", { scopeUids: ["mo"] }), entityId: "fm" });
      await setDoc(doc(db, "pulses", "p1", "activity", "a_admin"), { ...entry("alice"), entityKind: "member", entityId: "x", verb: "role-change" }); // no scopeUids
    });
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(getDocs(collection(alice, "pulses", "p1", "activity"))); // full read
    const mo = dbAs("mo", "mo@example.com");
    await assertSucceeds(getDoc(doc(mo, "pulses", "p1", "activity", "a_mine")));
    await assertFails(getDoc(doc(mo, "pulses", "p1", "activity", "a_admin"))); // admin entry hidden
    await assertSucceeds(getDocs(query(collection(mo, "pulses", "p1", "activity"), where("scopeUids", "array-contains", "mo"))));
    await assertFails(getDocs(collection(mo, "pulses", "p1", "activity"))); // unconstrained rejected
  });
});

describe("Pulse creation", () => {
  it("lets a signed-in user create a Pulse, grant themselves owner, and index it in their own dashboard list", async () => {
    // The Pulse-create rule now requires membership of the target workspace and
    // reads its quota counter, so the org has to exist for this to be a
    // realistic create (Plans-Spec §5, PL5).
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", "w1"), { id: "w1", name: "Alice", isPersonal: true, ownerId: "alice", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", "w1", "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: Date.now() });
    });
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(
      setDoc(doc(alice, "pulses", "new1"), {
        workspaceId: "w1",
        name: "New",
        createdBy: "alice",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        graphConfig: { stepPx: 16, workPerStep: 1 },
      }),
    );
    await assertSucceeds(
      setDoc(doc(alice, "pulses", "new1", "pulseMembers", "alice"), {
        uid: "alice",
        email: "alice@example.com",
        role: "owner",
        joinedAt: Date.now(),
      }),
    );
    await assertSucceeds(
      setDoc(doc(alice, "users", "alice", "myPulses", "new1"), { pulseId: "new1", role: "owner", name: "New" }),
    );
  });

  it("regression: batching the pulse doc and its own pulseMembers grant in one writeBatch fails (must be sequential)", async () => {
    // Documents a real gotcha hit in services/firestore/pulses.ts: within a
    // single writeBatch, every operation's rules are evaluated against the
    // PRE-COMMIT state, so pulseMembers.create's get() on the pulse doc
    // can't see the same batch's not-yet-committed pulse write. The app
    // code must do these as two separate awaited setDoc() calls.
    const alice = dbAs("alice", "alice@example.com");
    const batch = writeBatch(alice);
    batch.set(doc(alice, "pulses", "batched1"), {
      workspaceId: "w1",
      name: "Batched",
      createdBy: "alice",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      graphConfig: { stepPx: 16, workPerStep: 1 },
    });
    batch.set(doc(alice, "pulses", "batched1", "pulseMembers", "alice"), {
      uid: "alice",
      email: "alice@example.com",
      role: "owner",
      joinedAt: Date.now(),
    });
    await assertFails(batch.commit());
  });

  it("denies someone else granting themselves owner on a Pulse they didn't create", async () => {
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1"), {
        workspaceId: "w1",
        name: "Test",
        createdBy: "alice",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        graphConfig: { stepPx: 16, workPerStep: 1 },
      });
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(
      setDoc(doc(bob, "pulses", "p1", "pulseMembers", "bob"), {
        uid: "bob",
        email: "bob@example.com",
        role: "owner",
        joinedAt: Date.now(),
      }),
    );
  });
});

describe("dashboard index (users/{uid}/myPulses)", () => {
  it("lets a user read and manage only their own myPulses index", async () => {
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(setDoc(doc(alice, "users", "alice", "myPulses", "p1"), { pulseId: "p1", role: "owner" }));
    await assertSucceeds(getDocs(collection(alice, "users", "alice", "myPulses")));
  });

  it("denies reading or writing someone else's myPulses index", async () => {
    await seed(async (db) => {
      await setDoc(doc(db, "users", "alice", "myPulses", "p1"), { pulseId: "p1", role: "owner" });
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(getDocs(collection(bob, "users", "alice", "myPulses")));
    await assertFails(setDoc(doc(bob, "users", "alice", "myPulses", "p2"), { pulseId: "p2", role: "owner" }));
  });
});

describe("invite acceptance", () => {
  async function seedInvite(pulseId: string, email: string, role: string, invitedBy: string) {
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", pulseId, "invites", email), { email, role, invitedBy, createdAt: Date.now() });
      await setDoc(doc(db, "inviteIndex", email, "pending", pulseId), { role, invitedBy, createdAt: Date.now() });
    });
  }

  it("lets an invited user create their own membership matching the invite's role", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seedInvite("p1", "dave@example.com", "editor", "alice");

    const dave = dbAs("dave", "dave@example.com");
    await assertSucceeds(
      setDoc(doc(dave, "pulses", "p1", "pulseMembers", "dave"), {
        uid: "dave",
        email: "dave@example.com",
        role: "editor",
        joinedAt: Date.now(),
      }),
    );
  });

  it("denies self-granting membership with no matching invite", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    const eve = dbAs("eve", "eve@example.com");
    await assertFails(
      setDoc(doc(eve, "pulses", "p1", "pulseMembers", "eve"), {
        uid: "eve",
        email: "eve@example.com",
        role: "editor",
        joinedAt: Date.now(),
      }),
    );
  });

  it("denies escalating to a role higher than the invite granted", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seedInvite("p1", "dave@example.com", "viewer", "alice");

    const dave = dbAs("dave", "dave@example.com");
    await assertFails(
      setDoc(doc(dave, "pulses", "p1", "pulseMembers", "dave"), {
        uid: "dave",
        email: "dave@example.com",
        role: "owner", // invite only grants viewer
        joinedAt: Date.now(),
      }),
    );
  });

  it("denies creating an invite whose document id doesn't match its email field", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    const alice = dbAs("alice", "alice@example.com");
    await assertFails(
      setDoc(doc(alice, "pulses", "p1", "invites", "dave@example.com"), {
        email: "someone-else@example.com",
        role: "editor",
        invitedBy: "alice",
        createdAt: Date.now(),
      }),
    );
  });

  it("lets an invited (not-yet-member) user discover their own pending invites via the inviteIndex, but not anyone else's", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seedInvite("p1", "dave@example.com", "editor", "alice");
    await seedInvite("p1", "eve@example.com", "viewer", "alice");

    const dave = dbAs("dave", "dave@example.com");
    const mine = await assertSucceeds(getDocs(collection(dave, "inviteIndex", "dave@example.com", "pending")));
    expect(mine.docs.map((d) => d.id)).toEqual(["p1"]);

    await assertFails(getDocs(collection(dave, "inviteIndex", "eve@example.com", "pending")));
    // a direct get() on someone else's underlying invite doc is denied too
    await assertFails(getDoc(doc(dave, "pulses", "p1", "invites", "eve@example.com")));
  });

  it("lets an invited user clear their own invite index entries and invite doc after accepting", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seedInvite("p1", "dave@example.com", "editor", "alice");
    const dave = dbAs("dave", "dave@example.com");
    await assertSucceeds(deleteDoc(doc(dave, "pulses", "p1", "invites", "dave@example.com")));
    await assertSucceeds(deleteDoc(doc(dave, "inviteIndex", "dave@example.com", "pending", "p1")));
  });

  it("lets an owner/editor list this Pulse's pending invites, but denies a viewer and non-members", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      bob: { email: "bob@example.com", role: "editor" },
      carol: { email: "carol@example.com", role: "viewer" },
    });
    await seedInvite("p1", "dave@example.com", "editor", "alice");
    await seedInvite("p1", "eve@example.com", "viewer", "alice");

    const alice = dbAs("alice", "alice@example.com");
    const owned = await assertSucceeds(getDocs(collection(alice, "pulses", "p1", "invites")));
    expect(owned.docs.map((d) => d.id).sort()).toEqual(["dave@example.com", "eve@example.com"]);

    const bob = dbAs("bob", "bob@example.com");
    await assertSucceeds(getDocs(collection(bob, "pulses", "p1", "invites")));

    const carol = dbAs("carol", "carol@example.com");
    await assertFails(getDocs(collection(carol, "pulses", "p1", "invites")));

    const frank = dbAs("frank", "frank@example.com"); // not a member at all
    await assertFails(getDocs(collection(frank, "pulses", "p1", "invites")));
  });

  it("lets only the owner change a member's role", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      bob: { email: "bob@example.com", role: "editor" },
      carol: { email: "carol@example.com", role: "viewer" },
    });
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(updateDoc(doc(alice, "pulses", "p1", "pulseMembers", "bob"), { role: "viewer" }));

    // an editor (non-owner) can't re-permission anyone
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(updateDoc(doc(bob, "pulses", "p1", "pulseMembers", "carol"), { role: "editor" }));
  });

  it("lets a user read their OWN membership doc even when not a member (dashboard self-heal relies on this)", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    // Frank was never (or is no longer) a member: reading his own member doc
    // must still be permitted and simply come back missing, so the dashboard
    // can prune the stale myPulses entry.
    const frank = dbAs("frank", "frank@example.com");
    const snap = await assertSucceeds(getDoc(doc(frank, "pulses", "p1", "pulseMembers", "frank")));
    expect(snap.exists()).toBe(false);
    // ...but he cannot read anyone else's membership doc.
    await assertFails(getDoc(doc(frank, "pulses", "p1", "pulseMembers", "alice")));
  });

  it("denies a viewer creating invites (only owner/editor can invite)", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      bob: { email: "bob@example.com", role: "viewer" },
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(
      setDoc(doc(bob, "pulses", "p1", "invites", "dave@example.com"), {
        email: "dave@example.com",
        role: "editor",
        invitedBy: "bob",
        createdAt: Date.now(),
      }),
    );
  });
});

describe("Pulse deletion ordering (regression)", () => {
  // Documents a real gotcha hit in services/firestore/pulses.ts's
  // deletePulse(): every subcollection's write rule (canEditPulse) and the
  // pulse doc's own delete rule (isPulseOwner) check the CALLER's own
  // pulseMembers doc. Delete that first and every subsequent cleanup step
  // denies itself — pulseMembers must be deleted last.
  // The owner's half of that hazard is now closed structurally: since HA10 no
  // owner may delete their own membership while the Pulse still exists, so
  // they can't lock themselves out of their own cascade. An EDITOR still can.
  it("an owner can't delete their own membership first — the lockout is unreachable", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    const alice = dbAs("alice", "alice@example.com");
    await assertFails(deleteDoc(doc(alice, "pulses", "p1", "pulseMembers", "alice")));
  });

  it("deleting your own pulseMembers doc first locks you out of deleting the rest", async () => {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      bob: { email: "bob@example.com", role: "editor" },
    });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "features", "f1"), { title: "x", x: 0, y: 0, duration: 1, status: "planned", resources: [] });
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertSucceeds(deleteDoc(doc(bob, "pulses", "p1", "pulseMembers", "bob")));
    // bob is no longer a recognized member -> denied, even though he
    // could edit moments ago
    await assertFails(deleteDoc(doc(bob, "pulses", "p1", "features", "f1")));
    await assertFails(deleteDoc(doc(bob, "pulses", "p1")));
  });

  it("deleting other subcollections and the pulse doc BEFORE pulseMembers succeeds all the way through", async () => {
    await seedPulse("p1", "alice", { alice: { email: "alice@example.com", role: "owner" } });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "features", "f1"), { title: "x", x: 0, y: 0, duration: 1, status: "planned", resources: [] });
    });
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "features", "f1")));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1")));
    // pulseMembers deletion doesn't depend on the parent pulse doc existing
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "pulseMembers", "alice")));
  });
});

describe("workspaces", () => {
  it("lets a user create their own personal workspace and owner membership", async () => {
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(
      setDoc(doc(alice, "workspaces", "ws1"), { name: "Alice", isPersonal: true, ownerId: "alice", createdAt: Date.now() }),
    );
    await assertSucceeds(
      setDoc(doc(alice, "workspaces", "ws1", "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: Date.now() }),
    );
  });

  it("denies reading a workspace you don't belong to", async () => {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", "ws1"), { name: "Alice", isPersonal: true, ownerId: "alice", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", "ws1", "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: Date.now() });
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(getDoc(doc(bob, "workspaces", "ws1")));
  });

  it("denies granting yourself ownership of a workspace you didn't create", async () => {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", "ws1"), { name: "Alice", isPersonal: true, ownerId: "alice", createdAt: Date.now() });
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(
      setDoc(doc(bob, "workspaces", "ws1", "workspaceMembers", "bob"), { uid: "bob", role: "owner", joinedAt: Date.now() }),
    );
  });
});

describe("costs (Costs-Spec §7)", () => {
  const beatCaps = { readScope: "beat", editScope: "none", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false };
  const leadCaps = { readScope: "all", editScope: "lead", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false };

  const costDoc = (over: Record<string, unknown> = {}) => ({
    typeId: "ai",
    featureId: "f_led",
    quantities: { tokens: 1_000_000 },
    basis: "amount",
    amountMicros: 412_000_000,
    currency: "USD",
    attrs: { brand: "anthropic", model: "claude-opus-5", resourceId: null },
    createdBy: "lee",
    createdAt: Date.now(),
    scopeUids: ["lee"],
    ...over,
  });

  async function seedCostFixture() {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      eve: { email: "eve@example.com", role: "editor" },
    });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "lee"), { uid: "lee", email: "lee@example.com", role: "taskLead", joinedAt: Date.now(), caps: leadCaps });
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "bea"), { uid: "bea", email: "bea@example.com", role: "myBeatViewer", joinedAt: Date.now(), caps: beatCaps });
      await setDoc(doc(db, "pulses", "p1", "features", "f_led"), { title: "led", x: 0, y: 0, duration: 1, status: "planned", resources: [], leadUid: "lee", assignedUids: ["lee", "bea"] });
      await setDoc(doc(db, "pulses", "p1", "features", "f_other"), { title: "other", x: 0, y: 0, duration: 1, status: "planned", resources: [], leadUid: "zed", assignedUids: ["zed"] });
      await setDoc(doc(db, "pulses", "p1", "costs", "c_mine"), costDoc({ scopeUids: ["lee", "bea"] }));
      await setDoc(doc(db, "pulses", "p1", "costs", "c_theirs"), costDoc({ featureId: "f_other", scopeUids: ["zed"] }));
    });
  }

  it("denies a non-member reading or writing costs", async () => {
    await seedCostFixture();
    const mallory = dbAs("mallory", "mallory@example.com");
    await assertFails(getDoc(doc(mallory, "pulses", "p1", "costs", "c_mine")));
    await assertFails(setDoc(doc(mallory, "pulses", "p1", "costs", "c_evil"), costDoc()));
  });

  it("lets an editor create, update and delete a cost on any task", async () => {
    await seedCostFixture();
    const eve = dbAs("eve", "eve@example.com");
    await assertSucceeds(setDoc(doc(eve, "pulses", "p1", "costs", "c_new"), costDoc({ createdBy: "eve" })));
    await assertSucceeds(updateDoc(doc(eve, "pulses", "p1", "costs", "c_theirs"), { amountMicros: 1 }));
    await assertSucceeds(deleteDoc(doc(eve, "pulses", "p1", "costs", "c_mine")));
  });

  it("rejects a cost with no featureId (CO5 — every cost hangs off a task)", async () => {
    await seedCostFixture();
    const eve = dbAs("eve", "eve@example.com");
    await assertFails(setDoc(doc(eve, "pulses", "p1", "costs", "c_orphan"), costDoc({ featureId: null })));
  });

  it("lets a Task Lead write costs on a task they lead, but not on one they don't", async () => {
    await seedCostFixture();
    const lee = dbAs("lee", "lee@example.com");
    await assertSucceeds(setDoc(doc(lee, "pulses", "p1", "costs", "c_lee"), costDoc()));
    await assertSucceeds(updateDoc(doc(lee, "pulses", "p1", "costs", "c_mine"), { amountMicros: 5 }));
    await assertSucceeds(deleteDoc(doc(lee, "pulses", "p1", "costs", "c_mine")));
    await assertFails(setDoc(doc(lee, "pulses", "p1", "costs", "c_sneak"), costDoc({ featureId: "f_other" })));
    await assertFails(updateDoc(doc(lee, "pulses", "p1", "costs", "c_theirs"), { amountMicros: 5 }));
    await assertFails(deleteDoc(doc(lee, "pulses", "p1", "costs", "c_theirs")));
  });

  it("stops a Task Lead re-parenting a cost onto a task outside their scope", async () => {
    await seedCostFixture();
    const lee = dbAs("lee", "lee@example.com");
    await assertFails(updateDoc(doc(lee, "pulses", "p1", "costs", "c_mine"), { featureId: "f_other" }));
  });

  it("scopes a My-Beat Viewer to costs on their own tasks", async () => {
    await seedCostFixture();
    const bea = dbAs("bea", "bea@example.com");
    await assertSucceeds(getDoc(doc(bea, "pulses", "p1", "costs", "c_mine")));
    await assertFails(getDoc(doc(bea, "pulses", "p1", "costs", "c_theirs")));
    // The unconstrained list is rejected wholesale; the scoped query is required.
    await assertFails(getDocs(collection(bea, "pulses", "p1", "costs")));
    await assertSucceeds(getDocs(query(collection(bea, "pulses", "p1", "costs"), where("scopeUids", "array-contains", "bea"))));
  });

  it("denies a My-Beat Viewer writing costs at all (editScope none)", async () => {
    await seedCostFixture();
    const bea = dbAs("bea", "bea@example.com");
    await assertFails(setDoc(doc(bea, "pulses", "p1", "costs", "c_bea"), costDoc({ createdBy: "bea" })));
    await assertFails(deleteDoc(doc(bea, "pulses", "p1", "costs", "c_mine")));
  });
});

describe("hourly rates (Costs-Spec §8.7)", () => {
  const adminCaps = { readScope: "all", editScope: "all", editEpics: true, editResources: true, editConfig: true, comment: true, invite: true, manageMembers: true, deletePulse: false, viewPeopleCost: true };
  const editorCaps = { ...adminCaps, manageMembers: false, viewPeopleCost: false };

  const rateDoc = (over: Record<string, unknown> = {}) => ({
    resourceId: "res1",
    hourlyCost: 95,
    currency: "USD",
    updatedAt: Date.now(),
    updatedBy: "alice",
    ...over,
  });

  async function seedRateFixture() {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      eve: { email: "eve@example.com", role: "editor" },
      viv: { email: "viv@example.com", role: "viewer" },
    });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "resources", "res1"), { id: "res1", initials: "AA", name: "Ana", capacity: 100, type: null });
      await setDoc(doc(db, "pulses", "p1", "rates", "res1"), rateDoc());
    });
  }

  it("lets an owner read and write a rate", async () => {
    await seedRateFixture();
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(getDoc(doc(alice, "pulses", "p1", "rates", "res1")));
    await assertSucceeds(setDoc(doc(alice, "pulses", "p1", "rates", "res2"), rateDoc({ resourceId: "res2" })));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "rates", "res1")));
  });

  it("denies an EDITOR — pay is narrower than editResources", async () => {
    await seedRateFixture();
    const eve = dbAs("eve", "eve@example.com");
    await assertFails(getDoc(doc(eve, "pulses", "p1", "rates", "res1")));
    await assertFails(getDocs(collection(eve, "pulses", "p1", "rates")));
    await assertFails(setDoc(doc(eve, "pulses", "p1", "rates", "res1"), rateDoc({ hourlyCost: 1 })));
    await assertFails(deleteDoc(doc(eve, "pulses", "p1", "rates", "res1")));
  });

  it("denies a viewer and a non-member", async () => {
    await seedRateFixture();
    await assertFails(getDoc(doc(dbAs("viv", "viv@example.com"), "pulses", "p1", "rates", "res1")));
    await assertFails(getDoc(doc(dbAs("mallory", "m@example.com"), "pulses", "p1", "rates", "res1")));
  });

  it("still lets a non-admin read the resource itself — only the rate is protected", async () => {
    await seedRateFixture();
    const eve = dbAs("eve", "eve@example.com");
    await assertSucceeds(getDoc(doc(eve, "pulses", "p1", "resources", "res1")));
  });

  it("grants a custom role only when viewPeopleCost is set", async () => {
    await seedRateFixture();
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "cfo"), { uid: "cfo", email: "cfo@example.com", role: "custom", joinedAt: Date.now(), caps: adminCaps });
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "pm"), { uid: "pm", email: "pm@example.com", role: "custom", joinedAt: Date.now(), caps: editorCaps });
    });
    await assertSucceeds(getDoc(doc(dbAs("cfo", "cfo@example.com"), "pulses", "p1", "rates", "res1")));
    await assertFails(getDoc(doc(dbAs("pm", "pm@example.com"), "pulses", "p1", "rates", "res1")));
  });
});

describe("billing / plan doc (Plans-Spec §4)", () => {
  const WS = "ws1";
  async function seedWorkspace() {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), { id: WS, name: "Acme", isPersonal: false, ownerId: "owner", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "owner"), { uid: "owner", role: "owner", joinedAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "member"), { uid: "member", role: "member", joinedAt: Date.now() });
      await setDoc(doc(db, "billing", WS), { tier: "pro", status: "active", source: "stripe", updatedAt: Date.now() });
    });
  }

  it("only the org admin (workspace owner) may read the billing doc", async () => {
    await seedWorkspace();
    await assertSucceeds(getDoc(doc(dbAs("owner"), "billing", WS)));
    await assertFails(getDoc(doc(dbAs("member"), "billing", WS))); // non-owner member
    await assertFails(getDoc(doc(dbAs("stranger"), "billing", WS))); // non-member
    await assertFails(getDoc(doc(dbAs(null), "billing", WS))); // unauthenticated
  });

  it("no client may ever write the billing doc — Stripe/SF3 only", async () => {
    await seedWorkspace();
    const asOwner = dbAs("owner");
    await assertFails(setDoc(doc(asOwner, "billing", WS), { tier: "team", status: "active", source: "stripe", updatedAt: Date.now() }));
    await assertFails(updateDoc(doc(asOwner, "billing", WS), { tier: "team" }));
    await assertFails(deleteDoc(doc(asOwner, "billing", WS)));
    // Even minting a fresh billing doc for a workspace you own is denied.
    await assertFails(setDoc(doc(asOwner, "billing", "ws-new"), { tier: "pro", status: "active", source: "stripe", updatedAt: Date.now() }));
  });
});

describe("free month and referrals (Trials-and-Referrals-Spec TR1, TR8–TR13)", () => {
  const WS = "ws1";
  async function seedOwned(extra: Record<string, unknown> = {}) {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), { id: WS, name: "Acme", isPersonal: true, ownerId: "owner", createdAt: Date.now(), ...extra });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "owner"), { uid: "owner", role: "owner", joinedAt: Date.now() });
    });
  }

  it("the owner still renames their workspace — the allow side", async () => {
    await seedOwned({ stripeCustomerId: "cus_1", country: "MX" });
    await assertSucceeds(updateDoc(doc(dbAs("owner"), "workspaces", WS), { name: "Acme 2" }));
  });

  it("the owner may not write the workspace's Stripe fields — a cleared customer would be a second free month", async () => {
    await seedOwned({ stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", country: "MX" });
    const owner = dbAs("owner");
    await assertFails(updateDoc(doc(owner, "workspaces", WS), { stripeCustomerId: "cus_other" }));
    await assertFails(updateDoc(doc(owner, "workspaces", WS), { stripeSubscriptionId: "sub_other" }));
    await assertFails(updateDoc(doc(owner, "workspaces", WS), { country: "US" }));
    await assertFails(setDoc(doc(owner, "workspaces", WS), { id: WS, name: "Acme", isPersonal: true, ownerId: "owner", createdAt: 1 }));
  });

  it("nor be born with them", async () => {
    await assertFails(
      setDoc(doc(dbAs("alice"), "workspaces", "ws-new"), { name: "A", isPersonal: true, ownerId: "alice", createdAt: Date.now(), stripeCustomerId: "cus_x" }),
    );
  });

  it("every trial and referral collection is closed to every client, its owner included", async () => {
    await seedOwned();
    await seed(async (db) => {
      await setDoc(doc(db, "trialPeople", "owner"), { workspaceId: WS, subscriptionId: "sub_1", at: 1 });
      await setDoc(doc(db, "trialCards", "live_fp"), { workspaceId: WS, subscriptionId: "sub_1", at: 1 });
      await setDoc(doc(db, "referralCodes", "abcdefgh"), { workspaceId: WS, createdBy: "owner", createdAt: 1 });
      await setDoc(doc(db, "referrals", WS), { code: "abcdefgh", banked: 1 });
      await setDoc(doc(db, "referrals", WS, "friends", "ws2"), { status: "signed-up" });
    });
    const owner = dbAs("owner");
    for (const path of [["trialPeople", "owner"], ["trialCards", "live_fp"], ["referralCodes", "abcdefgh"], ["referrals", WS], ["referrals", WS, "friends", "ws2"]]) {
      const ref = doc(owner, path[0], ...path.slice(1));
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { anything: true }));
      await assertFails(deleteDoc(ref));
    }
  });
});

describe("hide & archive (Hide-and-Archive-Spec)", () => {
  /** Seed a Pulse with alice as owner + bob as editor, optionally archived. */
  async function seedArchivable(archived: boolean) {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      bob: { email: "bob@example.com", role: "editor" },
    });
    await seed(async (db) => {
      if (archived) {
        await updateDoc(doc(db, "pulses", "p1"), { archivedAt: Date.now(), archivedBy: "alice" });
      }
      await setDoc(doc(db, "pulses", "p1", "epics", "e1"), { id: "e1", name: "Epic" });
      await setDoc(doc(db, "pulses", "p1", "features", "f1"), { id: "f1", title: "Task", assignedUids: [] });
      await setDoc(doc(db, "pulses", "p1", "resources", "r1"), { id: "r1", name: "Ana" });
      await setDoc(doc(db, "pulses", "p1", "comments", "c1"), { id: "c1", authorUid: "bob", body: "hi", targetId: null });
      await setDoc(doc(db, "pulses", "p1", "costs", "k1"), { id: "k1", featureId: "f1", amountMicros: 1, scopeUids: [] });
      await setDoc(doc(db, "pulses", "p1", "rates", "r1"), { hourlyMicros: 1 });
    });
  }

  it("an owner may archive; an editor may not (HA1)", async () => {
    await seedArchivable(false);
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(updateDoc(doc(bob, "pulses", "p1"), { archivedAt: Date.now(), archivedBy: "bob", updatedAt: Date.now() }));
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(updateDoc(doc(alice, "pulses", "p1"), { archivedAt: Date.now(), archivedBy: "alice", updatedAt: Date.now() }));
  });

  it("freezes every content write path for an editor, and thaws on unarchive", async () => {
    await seedArchivable(true);
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(setDoc(doc(bob, "pulses", "p1", "epics", "e2"), { id: "e2", name: "New" }));
    await assertFails(updateDoc(doc(bob, "pulses", "p1", "epics", "e1"), { name: "Renamed" }));
    await assertFails(setDoc(doc(bob, "pulses", "p1", "features", "f2"), { id: "f2", title: "New", assignedUids: [] }));
    await assertFails(updateDoc(doc(bob, "pulses", "p1", "features", "f1"), { title: "Renamed" }));
    await assertFails(updateDoc(doc(bob, "pulses", "p1", "resources", "r1"), { name: "Bea" }));
    await assertFails(setDoc(doc(bob, "pulses", "p1", "costs", "k2"), { id: "k2", featureId: "f1", amountMicros: 2, scopeUids: [] }));
    await assertFails(updateDoc(doc(bob, "pulses", "p1"), { name: "Renamed" }));
    // …and all of it works again once an owner unarchives.
    await seed(async (db) => updateDoc(doc(db, "pulses", "p1"), { archivedAt: null, archivedBy: null }));
    await assertSucceeds(updateDoc(doc(bob, "pulses", "p1", "features", "f1"), { title: "Renamed" }));
    await assertSucceeds(updateDoc(doc(bob, "pulses", "p1", "epics", "e1"), { name: "Renamed" }));
  });

  it("comments freeze too, while staying readable (HA2)", async () => {
    await seedArchivable(true);
    const bob = dbAs("bob", "bob@example.com");
    await assertSucceeds(getDoc(doc(bob, "pulses", "p1", "comments", "c1")));
    await assertFails(setDoc(doc(bob, "pulses", "p1", "comments", "c2"), { id: "c2", authorUid: "bob", body: "again", targetId: null }));
    await assertFails(updateDoc(doc(bob, "pulses", "p1", "comments", "c1"), { body: "edited" }));
  });

  it("an owner can still delete content while archived, so deletePulse's cascade works (HA4)", async () => {
    await seedArchivable(true);
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "epics", "e1")));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "features", "f1")));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "resources", "r1")));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "costs", "k1")));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "comments", "c1")));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1")));
    // An editor gets no such exemption — the freeze still holds for them.
    await seedArchivable(true);
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(deleteDoc(doc(bob, "pulses", "p1", "epics", "e1")));
  });

  it("rates stay READABLE while archived, but not writable", async () => {
    await seedArchivable(true);
    const alice = dbAs("alice", "alice@example.com"); // owner = canViewPeopleCost
    await assertSucceeds(getDoc(doc(alice, "pulses", "p1", "rates", "r1")));
    await assertFails(updateDoc(doc(alice, "pulses", "p1", "rates", "r1"), { hourlyMicros: 2 }));
  });

  it("the archive write may not carry anything else, and can't forge archivedBy", async () => {
    await seedArchivable(false);
    const alice = dbAs("alice", "alice@example.com");
    await assertFails(updateDoc(doc(alice, "pulses", "p1"), { archivedAt: Date.now(), archivedBy: "alice", name: "Sneaky", updatedAt: Date.now() }));
    await assertFails(updateDoc(doc(alice, "pulses", "p1"), { archivedAt: Date.now(), archivedBy: "bob", updatedAt: Date.now() }));
    await assertFails(updateDoc(doc(alice, "pulses", "p1"), { archivedAt: Date.now(), updatedAt: Date.now() })); // archivedBy missing
    // Unarchive must clear archivedBy, not leave it dangling.
    await seed(async (db) => updateDoc(doc(db, "pulses", "p1"), { archivedAt: Date.now(), archivedBy: "alice" }));
    await assertFails(updateDoc(doc(alice, "pulses", "p1"), { archivedAt: null, updatedAt: Date.now() }));
    await assertSucceeds(updateDoc(doc(alice, "pulses", "p1"), { archivedAt: null, archivedBy: null, updatedAt: Date.now() }));
  });

  it("an editor can't set the archive fields through the ordinary update path", async () => {
    await seedArchivable(false);
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(updateDoc(doc(bob, "pulses", "p1"), { name: "Renamed", archivedAt: Date.now(), updatedAt: Date.now() }));
    await assertSucceeds(updateDoc(doc(bob, "pulses", "p1"), { name: "Renamed", updatedAt: Date.now() }));
  });

  it("a Pulse may not be created already archived", async () => {
    const alice = dbAs("alice", "alice@example.com");
    await assertFails(setDoc(doc(alice, "pulses", "born"), {
      workspaceId: "w1", name: "Born archived", createdBy: "alice", createdAt: Date.now(),
      updatedAt: Date.now(), graphConfig: { stepPx: 16, workPerStep: 1 }, archivedAt: Date.now(),
    }));
  });

  it("a join link goes inert while archived, and works again after unarchive (HA3)", async () => {
    await seedArchivable(true);
    await seed(async (db) => updateDoc(doc(db, "pulses", "p1"), { invite: { token: "tok", role: "editor" } }));
    const carol = dbAs("carol", "carol@example.com");
    const join = () => setDoc(doc(carol, "pulses", "p1", "pulseMembers", "carol"), {
      uid: "carol", email: "carol@example.com", role: "editor", joinedAt: Date.now(), joinToken: "tok",
    });
    await assertFails(join());
    await seed(async (db) => updateDoc(doc(db, "pulses", "p1"), { archivedAt: null, archivedBy: null }));
    await assertSucceeds(join());
  });

  it("presence, own-member self-update, activity and the myPulses index stay writable while archived", async () => {
    await seedArchivable(true);
    const bob = dbAs("bob", "bob@example.com");
    await assertSucceeds(setDoc(doc(bob, "pulses", "p1", "presence", "bob"), { uid: "bob", email: "bob@example.com", lastSeen: Date.now() }));
    await assertSucceeds(updateDoc(doc(bob, "pulses", "p1", "pulseMembers", "bob"), { photoURL: "https://x/y.png" }));
    await assertSucceeds(setDoc(doc(bob, "pulses", "p1", "activity", "a1"), {
      actorUid: "bob", actorEmail: "bob@example.com", at: Date.now(), entityKind: "pulse",
      entityId: "p1", entityName: "Test Pulse", verb: "archive", summary: "archived the Pulse", source: "client",
    }));
    await assertSucceeds(setDoc(doc(bob, "users", "bob", "myPulses", "p1"), {
      pulseId: "p1", name: "Test Pulse", workspaceId: "w1", role: "editor", joinedAt: Date.now(), hidden: true,
    }));
  });

  it("reads are untouched by the freeze, including a My-Beat Viewer's scoped query", async () => {
    await seedArchivable(true);
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "mo"), { uid: "mo", email: "mo@example.com", role: "myBeatViewer", joinedAt: Date.now() });
      await setDoc(doc(db, "pulses", "p1", "features", "fm"), { id: "fm", title: "Mine", assignedUids: ["mo"] });
    });
    const bob = dbAs("bob", "bob@example.com");
    await assertSucceeds(getDoc(doc(bob, "pulses", "p1")));
    await assertSucceeds(getDocs(collection(bob, "pulses", "p1", "features")));
    const mo = dbAs("mo", "mo@example.com");
    await assertSucceeds(getDocs(query(collection(mo, "pulses", "p1", "features"), where("assignedUids", "array-contains", "mo"))));
  });

  it("no owner may remove themselves, archived or not — the always-an-owner invariant (HA10)", async () => {
    await seedArchivable(false);
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "carol"), { uid: "carol", email: "carol@example.com", role: "owner", joinedAt: Date.now() });
    });
    // Sole-ness is irrelevant to the rule: even with two owners, self-delete is denied.
    await assertFails(deleteDoc(doc(dbAs("alice", "alice@example.com"), "pulses", "p1", "pulseMembers", "alice")));
    // Non-owners may still leave.
    await assertSucceeds(deleteDoc(doc(dbAs("bob", "bob@example.com"), "pulses", "p1", "pulseMembers", "bob")));
    // A co-owner may remove an owner…
    await assertSucceeds(deleteDoc(doc(dbAs("carol", "carol@example.com"), "pulses", "p1", "pulseMembers", "alice")));
  });

  it("an owner who steps down to editor may then leave", async () => {
    await seedArchivable(false);
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "carol"), { uid: "carol", email: "carol@example.com", role: "owner", joinedAt: Date.now() });
    });
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(updateDoc(doc(alice, "pulses", "p1", "pulseMembers", "alice"), { role: "editor" }));
    await assertSucceeds(deleteDoc(doc(alice, "pulses", "p1", "pulseMembers", "alice")));
  });
});

describe("plan quotas — Pulse count (Plans-Spec §3.2/§5, PL5)", () => {
  const WS = "wq";

  /** An org with `pulseCount` already materialized by SF11, optionally on a paid
   * plan. `pulseCount` is seeded directly because only the server may write it. */
  async function seedOrg(pulseCount: number | undefined, billing?: { tier: string; status: string }) {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), {
        id: WS, name: "Acme", isPersonal: false, ownerId: "owner", createdAt: Date.now(),
        ...(pulseCount === undefined ? {} : { pulseCount }),
      });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "owner"), { uid: "owner", role: "owner", joinedAt: Date.now() });
      if (billing) await setDoc(doc(db, "billing", WS), { ...billing, source: "stripe", updatedAt: Date.now() });
    });
  }

  const newPulse = (db: Firestore, id: string) =>
    setDoc(doc(db, "pulses", id), {
      workspaceId: WS, name: "New", createdBy: "owner", createdAt: Date.now(), updatedAt: Date.now(),
      graphConfig: { stepPx: 16, workPerStep: 1 },
    });

  // ── the allow side — where a quota gate is most likely to break something ──
  it("allows creating under the Starter cap", async () => {
    await seedOrg(2); // 2 of 3
    await assertSucceeds(newPulse(dbAs("owner"), "pnew"));
  });

  it("blocks the create that would exceed the Starter cap", async () => {
    await seedOrg(3); // at 3 of 3
    await assertFails(newPulse(dbAs("owner"), "pnew"));
  });

  it("lets a paid org past the Starter cap, up to its own", async () => {
    await seedOrg(3, { tier: "pro", status: "active" }); // Starter would block; Pro allows 5
    await assertSucceeds(newPulse(dbAs("owner"), "pnew"));
  });

  it("blocks a Pro org at its own cap of 5", async () => {
    await seedOrg(5, { tier: "pro", status: "active" });
    await assertFails(newPulse(dbAs("owner"), "pnew"));
  });

  it("never blocks Business (unlimited)", async () => {
    await seedOrg(999, { tier: "business", status: "active" });
    await assertSucceeds(newPulse(dbAs("owner"), "pnew"));
  });

  it("treats a cancelled subscription as Starter", async () => {
    await seedOrg(3, { tier: "pro", status: "canceled" });
    await assertFails(newPulse(dbAs("owner"), "pnew"));
  });

  it("keeps the paid tier while past_due — dunning decides, not the quota", async () => {
    await seedOrg(4, { tier: "pro", status: "past_due" });
    await assertSucceeds(newPulse(dbAs("owner"), "pnew"));
  });

  // Deleting is how an over-quota org gets back under its cap, so the gate must
  // not touch it (CLAUDE.md — check every new write gate against the cascade).
  it("still allows deleting a Pulse while over quota", async () => {
    await seedOrg(9, { tier: "pro", status: "active" }); // 9 > 5, well over
    // Belongs to the over-quota org specifically — seedPulse would pin it to
    // "w1" and quietly test nothing.
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "pdel"), {
        workspaceId: WS, name: "Doomed", createdBy: "alice", createdAt: Date.now(), updatedAt: Date.now(),
        graphConfig: { stepPx: 16, workPerStep: 1 },
      });
      await setDoc(doc(db, "pulses", "pdel", "pulseMembers", "alice"), { uid: "alice", email: "alice@example.com", role: "owner", joinedAt: Date.now() });
    });
    // Deleting is how an org gets back under its cap, so it must stay ungated.
    await assertSucceeds(deleteDoc(doc(dbAs("alice", "alice@example.com"), "pulses", "pdel")));
  });

  it("denies creating a Pulse in an org you don't belong to", async () => {
    await seedOrg(0); // room to spare — membership is what fails, not the count
    await assertFails(newPulse(dbAs("outsider"), "psneak"));
  });

  it("an org with no counter yet is not locked out", async () => {
    await seedOrg(undefined); // pre-SF11 workspace: field absent ⇒ 0
    await assertSucceeds(newPulse(dbAs("owner"), "pnew"));
  });

  // ── the counter itself must be server-only, or the gate is decoration ──
  it("denies a workspace owner writing pulseCount", async () => {
    await seedOrg(3);
    await assertFails(updateDoc(doc(dbAs("owner"), "workspaces", WS), { pulseCount: 0 }));
  });

  it("denies smuggling pulseCount alongside a legitimate field", async () => {
    await seedOrg(3);
    await assertFails(updateDoc(doc(dbAs("owner"), "workspaces", WS), { name: "Renamed", pulseCount: 0 }));
  });

  it("still allows an ordinary workspace update", async () => {
    await seedOrg(3);
    await assertSucceeds(updateDoc(doc(dbAs("owner"), "workspaces", WS), { name: "Renamed" }));
  });

  it("denies creating a workspace with a forged counter", async () => {
    await assertFails(
      setDoc(doc(dbAs("mallory"), "workspaces", "wforge"), {
        name: "Mine", isPersonal: true, ownerId: "mallory", createdAt: Date.now(), pulseCount: 0,
      }),
    );
  });
});

describe("MCP connections (MCP-Spec §3)", () => {
  const CONN = "conn1";

  async function seedConnection(over: Record<string, unknown> = {}) {
    await seed(async (db) => {
      await setDoc(doc(db, "users", "alice", "connections", CONN), {
        id: CONN, name: "Ana's Claude", scope: "read", createdAt: Date.now(), revokedAt: null, ...over,
      });
    });
  }

  it("only the owner can see their connected assistants", async () => {
    await seedConnection();
    await assertSucceeds(getDoc(doc(dbAs("alice", "alice@example.com"), "users", "alice", "connections", CONN)));
    await assertFails(getDoc(doc(dbAs("bob", "bob@example.com"), "users", "alice", "connections", CONN)));
    await assertFails(getDoc(doc(dbAs(null), "users", "alice", "connections", CONN)));
  });

  it("the owner can revoke", async () => {
    await seedConnection();
    await assertSucceeds(
      updateDoc(doc(dbAs("alice", "alice@example.com"), "users", "alice", "connections", CONN), { revokedAt: Date.now() }),
    );
  });

  it("nobody else can revoke", async () => {
    await seedConnection();
    await assertFails(
      updateDoc(doc(dbAs("bob", "bob@example.com"), "users", "alice", "connections", CONN), { revokedAt: Date.now() }),
    );
  });

  // The whole reason revoking is a narrow update rather than `allow write`:
  // these two fields decide what the assistant may do and whether it looks idle.
  it("denies escalating scope, with or without a revoke riding along", async () => {
    await seedConnection();
    const alice = dbAs("alice", "alice@example.com");
    await assertFails(updateDoc(doc(alice, "users", "alice", "connections", CONN), { scope: "write" }));
    await assertFails(
      updateDoc(doc(alice, "users", "alice", "connections", CONN), { revokedAt: Date.now(), scope: "write" }),
    );
  });

  it("denies forging lastUsedAt", async () => {
    await seedConnection();
    await assertFails(
      updateDoc(doc(dbAs("alice", "alice@example.com"), "users", "alice", "connections", CONN), { lastUsedAt: 0 }),
    );
  });

  it("denies un-revoking — turning it back on means consenting again", async () => {
    await seedConnection({ revokedAt: Date.now() });
    await assertFails(
      updateDoc(doc(dbAs("alice", "alice@example.com"), "users", "alice", "connections", CONN), { revokedAt: null }),
    );
  });

  it("the owner can remove a connection they have already revoked", async () => {
    await seedConnection({ revokedAt: Date.now() });
    await assertSucceeds(deleteDoc(doc(dbAs("alice", "alice@example.com"), "users", "alice", "connections", CONN)));
  });

  // The allow side is not the interesting half here — this is. Deleting a live
  // connection would read as a disconnect and only half be one.
  it("denies removing a connection that is still live", async () => {
    await seedConnection();
    await assertFails(deleteDoc(doc(dbAs("alice", "alice@example.com"), "users", "alice", "connections", CONN)));
  });

  it("nobody else can remove a revoked connection", async () => {
    await seedConnection({ revokedAt: Date.now() });
    await assertFails(deleteDoc(doc(dbAs("bob", "bob@example.com"), "users", "alice", "connections", CONN)));
    await assertFails(deleteDoc(doc(dbAs(null), "users", "alice", "connections", CONN)));
  });

  it("denies creating a connection from the client", async () => {
    await assertFails(
      setDoc(doc(dbAs("alice", "alice@example.com"), "users", "alice", "connections", "forged"), {
        id: "forged", name: "mine", scope: "write", createdAt: Date.now(), revokedAt: null,
      }),
    );
  });

  it("keeps the OAuth server's own collections unreadable", async () => {
    await seed(async (db) => {
      await setDoc(doc(db, "mcpRefreshTokens", "hash1"), { uid: "alice", connectionId: CONN, scope: "read" });
      await setDoc(doc(db, "mcpAuthCodes", "hash2"), { uid: "alice", connectionId: CONN, scope: "read" });
      // Registered OAuth clients (MCP-Publishing-Spec MP3). No user data in it,
      // but it decides where an authorization code may be sent — so a client
      // that could add its own redirect URI could redirect a code to itself.
      await setDoc(doc(db, "mcpClients", "c1"), { clientId: "c1", redirectUris: ["https://claude.ai/x"] });
    });
    const alice = dbAs("alice", "alice@example.com");
    await assertFails(getDoc(doc(alice, "mcpRefreshTokens", "hash1")));
    await assertFails(getDoc(doc(alice, "mcpAuthCodes", "hash2")));
    await assertFails(getDoc(doc(alice, "mcpClients", "c1")));
    await assertFails(
      setDoc(doc(alice, "mcpClients", "mine"), { clientId: "mine", redirectUris: ["https://evil.test/cb"] }),
    );
  });
});

describe("plan quotas — resources per Pulse (Resource-Master-Spec §8, RM10)", () => {
  const WS = "wrq";
  const P = "prq";

  /** A Pulse whose `resourceCount` is already materialized, in an org on a given
   * plan. The counter is seeded directly because only the server may write it. */
  async function seedPulseWithCount(resourceCount: number | undefined, billing?: { tier: string; status: string }) {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), { id: WS, name: "Acme", isPersonal: false, ownerId: "alice", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: Date.now() });
      if (billing) await setDoc(doc(db, "billing", WS), { ...billing, source: "stripe", updatedAt: Date.now() });
      await setDoc(doc(db, "pulses", P), {
        id: P, workspaceId: WS, name: "Quota", createdBy: "alice", createdAt: Date.now(), updatedAt: Date.now(),
        graphConfig: { stepPx: 16, workPerStep: 1 },
        ...(resourceCount === undefined ? {} : { resourceCount }),
      });
      await setDoc(doc(db, "pulses", P, "pulseMembers", "alice"), { uid: "alice", email: "alice@example.com", role: "owner", joinedAt: Date.now() });
      await setDoc(doc(db, "pulses", P, "resources", "existing"), { id: "existing", name: "Ana", capacity: 100 });
    });
  }

  const newResource = (db: Firestore, id: string) =>
    setDoc(doc(db, "pulses", P, "resources", id), { id, name: "New", capacity: 100 });

  const alice = () => dbAs("alice", "alice@example.com");

  // ── the allow side, which is where a quota gate breaks things ──────────────
  it("allows creating under the Starter cap", async () => {
    await seedPulseWithCount(19); // 19 of 20
    await assertSucceeds(newResource(alice(), "r_new"));
  });

  it("blocks the create that would exceed the Starter cap", async () => {
    await seedPulseWithCount(20);
    await assertFails(newResource(alice(), "r_new"));
  });

  it("uses the paid cap on Pro", async () => {
    await seedPulseWithCount(20, { tier: "pro", status: "active" });
    await assertSucceeds(newResource(alice(), "r_new"));
  });

  it("never caps Business", async () => {
    await seedPulseWithCount(9999, { tier: "business", status: "active" });
    await assertSucceeds(newResource(alice(), "r_new"));
  });

  // At the cap you must still be able to fix what you have, and to get back
  // under it. Gating either is how a Pulse becomes unusable rather than capped.
  it("still allows EDITING a resource while at the cap", async () => {
    await seedPulseWithCount(20);
    await assertSucceeds(updateDoc(doc(alice(), "pulses", P, "resources", "existing"), { name: "Ana Renamed" }));
  });

  it("still allows DELETING a resource while at the cap", async () => {
    await seedPulseWithCount(20);
    await assertSucceeds(deleteDoc(doc(alice(), "pulses", P, "resources", "existing")));
  });

  // An absent counter reads as 0 — the documented backfill window. Asserted so
  // the behaviour is a decision on the record rather than a surprise.
  it("treats an absent counter as 0, leaving a pre-counter Pulse uncapped", async () => {
    await seedPulseWithCount(undefined);
    await assertSucceeds(newResource(alice(), "r_new"));
  });

  // ── the counter itself is server-owned ────────────────────────────────────
  it("denies a Pulse owner writing resourceCount", async () => {
    await seedPulseWithCount(20);
    await assertFails(updateDoc(doc(alice(), "pulses", P), { resourceCount: 0 }));
  });

  it("denies creating a Pulse that exempts itself with a negative count", async () => {
    await seedPulseWithCount(0);
    await assertFails(
      setDoc(doc(alice(), "pulses", "p_cheat"), {
        workspaceId: WS, name: "Cheat", createdBy: "alice", createdAt: Date.now(), updatedAt: Date.now(),
        graphConfig: { stepPx: 16, workPerStep: 1 }, resourceCount: -999,
      }),
    );
  });
});

describe("resource master — the workspace roster (Resource-Master-Spec §1, RM1/RM6/RM16)", () => {
  const WS = "wsr";
  const RID = "m_ana";

  async function seedRoster(over: Record<string, unknown> = {}) {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), { id: WS, name: "Acme", isPersonal: false, ownerId: "alice", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: Date.now(), email: "alice@example.com" });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "bob"), { uid: "bob", role: "member", joinedAt: Date.now(), email: "bob@example.com" });
      await setDoc(doc(db, "workspaces", WS, "resources", RID), {
        id: RID, name: "Ana", initials: "AN", type: "dev", capacity: 100,
        linkedEmail: "ana@example.com", linkedUid: null, createdAt: Date.now(), ...over,
      });
    });
  }

  const alice = () => dbAs("alice", "alice@example.com"); // workspace owner
  const bob = () => dbAs("bob", "bob@example.com");       // workspace member
  const carol = () => dbAs("carol", "carol@example.com"); // outside the workspace

  it("lets any workspace member read the roster — they need it to staff a Pulse", async () => {
    await seedRoster();
    await assertSucceeds(getDoc(doc(alice(), "workspaces", WS, "resources", RID)));
    await assertSucceeds(getDoc(doc(bob(), "workspaces", WS, "resources", RID)));
  });

  it("keeps the roster invisible outside the workspace", async () => {
    await seedRoster();
    await assertFails(getDoc(doc(carol(), "workspaces", WS, "resources", RID)));
    await assertFails(getDoc(doc(dbAs(null), "workspaces", WS, "resources", RID)));
  });

  it("lets an owner curate it", async () => {
    await seedRoster();
    await assertSucceeds(updateDoc(doc(alice(), "workspaces", WS, "resources", RID), { name: "Ana Torres" }));
    await assertSucceeds(deleteDoc(doc(alice(), "workspaces", WS, "resources", RID)));
  });

  it("denies a plain member curating it", async () => {
    await seedRoster();
    await assertFails(updateDoc(doc(bob(), "workspaces", WS, "resources", RID), { name: "Hijacked" }));
    await assertFails(deleteDoc(doc(bob(), "workspaces", WS, "resources", RID)));
  });

  // The point of RM16: the email is the intent and a client writes it, but the
  // uid is resolved server-side against real membership. A client that could
  // write the uid could forge the "live" half of RM20's live/waiting badge —
  // claiming someone is on the roster who never joined.
  it("lets an owner set the linked EMAIL", async () => {
    await seedRoster();
    await assertSucceeds(updateDoc(doc(alice(), "workspaces", WS, "resources", RID), { linkedEmail: "someone@example.com" }));
  });

  it("denies even an owner writing the resolved linkedUid", async () => {
    await seedRoster();
    await assertFails(updateDoc(doc(alice(), "workspaces", WS, "resources", RID), { linkedUid: "bob" }));
  });

  it("denies creating a roster entry that arrives pre-resolved", async () => {
    await seedRoster();
    await assertFails(
      setDoc(doc(alice(), "workspaces", WS, "resources", "m_forged"), {
        id: "m_forged", name: "Forged", initials: "FG", type: null, capacity: 100,
        linkedEmail: "bob@example.com", linkedUid: "bob", createdAt: Date.now(),
      }),
    );
  });

  it("allows an unrelated edit to a resource that is already resolved", async () => {
    await seedRoster({ linkedUid: "bob" });
    // The rule pins linkedUid to its current value rather than forbidding the
    // field, or a resolved resource could never be renamed again.
    await assertSucceeds(updateDoc(doc(alice(), "workspaces", WS, "resources", RID), { name: "Bob B" }));
  });
});

describe("pulse resource links — email is the intent, uid is resolved (RM6/RM16/RM20)", () => {
  const P = "p_link";

  async function seedLinkable(over: Record<string, unknown> = {}) {
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", P), {
        id: P, workspaceId: "ws_link", name: "Linking", createdBy: "alice",
        createdAt: Date.now(), updatedAt: Date.now(), graphConfig: { stepPx: 16, workPerStep: 1 },
      });
      await setDoc(doc(db, "pulses", P, "pulseMembers", "alice"), { uid: "alice", email: "alice@example.com", role: "owner", joinedAt: Date.now() });
      await setDoc(doc(db, "pulses", P, "resources", "r1"), { id: "r1", name: "Ana", capacity: 100, linkedEmail: null, linkedUid: null, ...over });
    });
  }

  const alice = () => dbAs("alice", "alice@example.com");

  it("lets an editor set the linked EMAIL", async () => {
    await seedLinkable();
    await assertSucceeds(updateDoc(doc(alice(), "pulses", P, "resources", "r1"), { linkedEmail: "ana@example.com" }));
  });

  // The forgery this prevents: showing someone as a live collaborator who was
  // never invited to the Pulse.
  it("denies writing the resolved linkedUid", async () => {
    await seedLinkable();
    await assertFails(updateDoc(doc(alice(), "pulses", P, "resources", "r1"), { linkedUid: "alice" }));
  });

  it("denies creating a resource that arrives pre-resolved", async () => {
    await seedLinkable();
    await assertFails(
      setDoc(doc(alice(), "pulses", P, "resources", "r_forged"), { id: "r_forged", name: "Forged", capacity: 100, linkedUid: "alice" }),
    );
  });

  // An explicit unlink must be able to drop both in one write (RM17), or the
  // email would survive and the trigger would re-resolve what the user cleared.
  it("allows an explicit unlink to clear both fields at once", async () => {
    await seedLinkable({ linkedEmail: "alice@example.com", linkedUid: "alice" });
    await assertSucceeds(updateDoc(doc(alice(), "pulses", P, "resources", "r1"), { linkedEmail: null, linkedUid: null }));
  });

  it("allows unrelated edits to an already-resolved resource", async () => {
    await seedLinkable({ linkedEmail: "alice@example.com", linkedUid: "alice" });
    await assertSucceeds(updateDoc(doc(alice(), "pulses", P, "resources", "r1"), { name: "Ana T" }));
  });
});

describe("teams (Resource-Master-Spec RM4)", () => {
  const WS = "wt";

  async function seedTeam() {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), { id: WS, name: "Acme", isPersonal: false, ownerId: "alice", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: Date.now(), email: "alice@example.com" });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "bob"), { uid: "bob", role: "member", joinedAt: Date.now(), email: "bob@example.com" });
      await setDoc(doc(db, "workspaces", WS, "teams", "t1"), { id: "t1", name: "Platform", color: "#D85A28", createdAt: Date.now() });
    });
  }

  it("lets any workspace member read teams — they group the roster everyone reads", async () => {
    await seedTeam();
    await assertSucceeds(getDoc(doc(dbAs("bob", "bob@example.com"), "workspaces", WS, "teams", "t1")));
  });

  it("keeps teams invisible outside the workspace", async () => {
    await seedTeam();
    await assertFails(getDoc(doc(dbAs("carol", "carol@example.com"), "workspaces", WS, "teams", "t1")));
  });

  it("lets an owner create, rename and delete a team", async () => {
    await seedTeam();
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(setDoc(doc(alice, "workspaces", WS, "teams", "t2"), { id: "t2", name: "Design", color: "#0F766E", createdAt: Date.now() }));
    await assertSucceeds(updateDoc(doc(alice, "workspaces", WS, "teams", "t1"), { name: "Core" }));
    await assertSucceeds(deleteDoc(doc(alice, "workspaces", WS, "teams", "t1")));
  });

  it("denies a plain member changing teams", async () => {
    await seedTeam();
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(updateDoc(doc(bob, "workspaces", WS, "teams", "t1"), { name: "Hijacked" }));
    await assertFails(deleteDoc(doc(bob, "workspaces", WS, "teams", "t1")));
  });
});

describe("workspace member self-update (avatar only)", () => {
  const WS = "wsu";

  async function seedMembers() {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), { id: WS, name: "Acme", isPersonal: false, ownerId: "alice", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: 1, email: "alice@example.com" });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "bob"), { uid: "bob", role: "member", joinedAt: 1, email: "bob@example.com" });
    });
  }

  const bob = () => dbAs("bob", "bob@example.com");

  it("lets a member self-sync their avatar", async () => {
    await seedMembers();
    await assertSucceeds(updateDoc(doc(bob(), "workspaces", WS, "workspaceMembers", "bob"), { photoURL: "data:image/png;base64,xx" }));
  });

  it("denies self-promotion", async () => {
    await seedMembers();
    await assertFails(updateDoc(doc(bob(), "workspaces", WS, "workspaceMembers", "bob"), { role: "owner" }));
  });

  // The forgery this closes: the roster resolves a linked EMAIL to a uid (RM16),
  // so a member who could rewrite their own email could make someone else's
  // roster entry resolve to them.
  it("denies rewriting your own email", async () => {
    await seedMembers();
    await assertFails(updateDoc(doc(bob(), "workspaces", WS, "workspaceMembers", "bob"), { email: "alice@example.com" }));
  });

  it("denies touching someone else's membership", async () => {
    await seedMembers();
    await assertFails(updateDoc(doc(bob(), "workspaces", WS, "workspaceMembers", "alice"), { photoURL: "x" }));
  });

  it("still lets the owner change a member's role", async () => {
    await seedMembers();
    await assertSucceeds(updateDoc(doc(dbAs("alice", "alice@example.com"), "workspaces", WS, "workspaceMembers", "bob"), { role: "owner" }));
  });
});

describe("team membership writes (RM4) — arrayUnion/arrayRemove on a roster entry", () => {
  const WS = "wtm";

  async function seedFor(over: Record<string, unknown> = {}) {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), { id: WS, name: "Acme", isPersonal: false, ownerId: "alice", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: 1, email: "alice@example.com" });
      await setDoc(doc(db, "workspaces", WS, "resources", "m1"), {
        id: "m1", name: "Ana", initials: "AN", type: null, capacity: 100, createdAt: Date.now(), ...over,
      });
    });
  }

  const alice = () => dbAs("alice", "alice@example.com");

  it("allows adding a team to a resource that has no teamIds field yet", async () => {
    await seedFor();
    await assertSucceeds(updateDoc(doc(alice(), "workspaces", WS, "resources", "m1"), { teamIds: arrayUnion("t1") }));
  });

  it("allows removing a team", async () => {
    await seedFor({ teamIds: ["t1", "t2"] });
    await assertSucceeds(updateDoc(doc(alice(), "workspaces", WS, "resources", "m1"), { teamIds: arrayRemove("t1") }));
  });

  // The case the linkedUid pin could plausibly break: a RESOLVED resource being
  // regrouped. The rule pins the uid to its current value rather than forbidding
  // the field, so this must still pass.
  it("allows regrouping a resource whose link has resolved", async () => {
    await seedFor({ linkedEmail: "ana@example.com", linkedUid: "alice", teamIds: ["t1"] });
    await assertSucceeds(updateDoc(doc(alice(), "workspaces", WS, "resources", "m1"), { teamIds: arrayRemove("t1") }));
  });
});

describe("roster usage index (RM7)", () => {
  const WS = "wu";

  async function seedUsage() {
    await seed(async (db) => {
      await setDoc(doc(db, "workspaces", WS), { id: WS, name: "Acme", isPersonal: false, ownerId: "alice", createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "alice"), { uid: "alice", role: "owner", joinedAt: 1, email: "alice@example.com" });
      await setDoc(doc(db, "workspaces", WS, "workspaceMembers", "bob"), { uid: "bob", role: "member", joinedAt: 1, email: "bob@example.com" });
      await setDoc(doc(db, "workspaces", WS, "resources", "m1"), { id: "m1", name: "Ana", capacity: 100, createdAt: Date.now() });
      await setDoc(doc(db, "workspaces", WS, "resources", "m1", "usage", "p_secret"), {
        pulseId: "p_secret", pulseName: "Project Falcon", workspaceId: WS, updatedAt: Date.now(),
      });
    });
  }

  // The accepted disclosure, asserted so it is a decision on the record rather
  // than a behaviour someone later "fixes" without knowing it was chosen.
  it("lets any workspace member read usage, including Pulses they cannot open", async () => {
    await seedUsage();
    const bob = dbAs("bob", "bob@example.com");
    await assertFails(getDoc(doc(bob, "pulses", "p_secret")));
    await assertSucceeds(getDoc(doc(bob, "workspaces", WS, "resources", "m1", "usage", "p_secret")));
  });

  it("keeps it inside the workspace", async () => {
    await seedUsage();
    await assertFails(getDoc(doc(dbAs("carol", "carol@example.com"), "workspaces", WS, "resources", "m1", "usage", "p_secret")));
  });

  // Server-owned: a client that could write this could invent a Pulse or hide one.
  it("denies every client write, owner included", async () => {
    await seedUsage();
    const alice = dbAs("alice", "alice@example.com");
    await assertFails(setDoc(doc(alice, "workspaces", WS, "resources", "m1", "usage", "p_forged"), { pulseId: "p_forged", pulseName: "Invented" }));
    await assertFails(updateDoc(doc(alice, "workspaces", WS, "resources", "m1", "usage", "p_secret"), { pulseName: "Renamed" }));
    await assertFails(deleteDoc(doc(alice, "workspaces", WS, "resources", "m1", "usage", "p_secret")));
  });
});

describe("an emailed invite needs a CONFIRMED address", () => {
  const P = "p_verify";

  async function seedInvited() {
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", P), {
        id: P, workspaceId: "w1", name: "Target", createdBy: "alice",
        createdAt: Date.now(), updatedAt: Date.now(), graphConfig: { stepPx: 16, workPerStep: 1 },
      });
      await setDoc(doc(db, "pulses", P, "pulseMembers", "alice"), { uid: "alice", email: "alice@example.com", role: "owner", joinedAt: Date.now() });
      await setDoc(doc(db, "pulses", P, "invites", "victim@example.com"), {
        email: "victim@example.com", role: "editor", invitedBy: "alice", createdAt: Date.now(),
      });
      await setDoc(doc(db, "inviteIndex", "victim@example.com", "pending", P), {
        pulseId: P, role: "editor", invitedBy: "alice", createdAt: Date.now(),
      });
    });
  }

  const accept = (db: Firestore, uid: string, email: string) =>
    setDoc(doc(db, "pulses", P, "pulseMembers", uid), { uid, email, role: "editor", joinedAt: Date.now() });

  it("lets the real invitee in once their address is confirmed", async () => {
    await seedInvited();
    await assertSucceeds(accept(dbAs("victim", "victim@example.com"), "victim", "victim@example.com"));
  });

  // The whole point. Password signup lets anyone register any address without
  // confirming it, so before this rule an invitation addressed to someone who
  // had not signed up yet went to whoever registered it first.
  it("refuses a squatter who registered the address but never confirmed it", async () => {
    await seedInvited();
    await assertFails(accept(dbAsUnverified("squatter", "victim@example.com"), "squatter", "victim@example.com"));
  });

  it("refuses an unconfirmed address even reading the invitation", async () => {
    await seedInvited();
    const squatter = dbAsUnverified("squatter", "victim@example.com");
    await assertFails(getDoc(doc(squatter, "inviteIndex", "victim@example.com", "pending", P)));
    await assertFails(getDoc(doc(squatter, "pulses", P, "invites", "victim@example.com")));
  });

  it("still lets a confirmed invitee find their own pending invitations", async () => {
    await seedInvited();
    await assertSucceeds(getDoc(doc(dbAs("victim", "victim@example.com"), "inviteIndex", "victim@example.com", "pending", P)));
  });
});

describe("an editor cannot mint an owner through an invite", () => {
  const P = "p_escalate";

  async function seedPulse2() {
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", P), {
        id: P, workspaceId: "w1", name: "Target", createdBy: "alice",
        createdAt: Date.now(), updatedAt: Date.now(), graphConfig: { stepPx: 16, workPerStep: 1 },
      });
      await setDoc(doc(db, "pulses", P, "pulseMembers", "alice"), { uid: "alice", email: "alice@example.com", role: "owner", joinedAt: Date.now() });
      await setDoc(doc(db, "pulses", P, "pulseMembers", "eve"), { uid: "eve", email: "eve@example.com", role: "editor", joinedAt: Date.now() });
    });
  }

  const invite = (db: Firestore, email: string, role: string) =>
    setDoc(doc(db, "pulses", P, "invites", email), { email, role, invitedBy: "eve", createdAt: Date.now() });

  it("lets an editor invite at the ordinary roles", async () => {
    await seedPulse2();
    const eve = dbAs("eve", "eve@example.com");
    await assertSucceeds(invite(eve, "a@example.com", "viewer"));
    await assertSucceeds(invite(eve, "b@example.com", "editor"));
    await assertSucceeds(invite(eve, "c@example.com", "taskLead"));
    await assertSucceeds(invite(eve, "d@example.com", "myBeatViewer"));
  });

  // Case 2 grants exactly the role on the invite doc, so an owner-roled invite
  // is an owner grant. Without this an editor could seat an account they
  // control as owner and have it remove the real one.
  it("refuses an editor writing an owner-roled invite", async () => {
    await seedPulse2();
    await assertFails(invite(dbAs("eve", "eve@example.com"), "mine@example.com", "owner"));
  });

  it("still lets an OWNER invite straight to owner — a handover", async () => {
    await seedPulse2();
    await assertSucceeds(invite(dbAs("alice", "alice@example.com"), "successor@example.com", "owner"));
  });
});


// Ownership-Spec §3–§4: the Scoped Editor (stored `taskLead`) reaches tasks they
// lead or co-own, and everything inside an epic they own or co-own. Naming a
// viewer grants nothing (OW2). Both the deny side and the allow side are here —
// the allow side is where an over-broad gate breaks the deletePulse cascade.
describe("ownership scope (Ownership-Spec §3)", () => {
  const scopedCaps = { readScope: "all", editScope: "lead", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false };
  const task = (over: Record<string, unknown> = {}) => ({ title: "t", x: 0, y: 0, duration: 1, status: "planned", resources: [], leadUid: null, coOwnerUids: [], epicId: null, ...over });
  const epic = (over: Record<string, unknown> = {}) => ({ name: "e", color: "#000", y0: 0, y1: 1, ownerUid: null, coOwnerUids: [], ...over });

  async function seedOwnership() {
    await seedPulse("p1", "alice", {
      alice: { email: "alice@example.com", role: "owner" },
      eve: { email: "eve@example.com", role: "editor" },
      vic: { email: "vic@example.com", role: "viewer" },
    });
    await seed(async (db) => {
      await setDoc(doc(db, "pulses", "p1", "pulseMembers", "sam"), { uid: "sam", email: "sam@example.com", role: "taskLead", joinedAt: Date.now(), caps: scopedCaps });
      const e = (id: string, over: Record<string, unknown>) => setDoc(doc(db, "pulses", "p1", "epics", id), epic(over));
      const f = (id: string, over: Record<string, unknown>) => setDoc(doc(db, "pulses", "p1", "features", id), task(over));
      await e("e_mine", { ownerUid: "sam" });
      await e("e_co", { coOwnerUids: ["sam"] });
      await e("e_other", { ownerUid: "zed" });
      await e("e_vic", { ownerUid: "vic", coOwnerUids: ["vic"] });
      await f("t_lead", { leadUid: "sam", epicId: "e_other" });
      await f("t_co", { coOwnerUids: ["sam"] });
      await f("t_inEpic", { leadUid: "zed", epicId: "e_mine" });
      await f("t_inCo", { epicId: "e_co" });
      await f("t_out", { leadUid: "zed", epicId: "e_other" });
      await f("t_vic", { leadUid: "vic", coOwnerUids: ["vic"], epicId: "e_vic" });
    });
  }
  const sam = () => dbAs("sam", "sam@example.com");
  const F = (db: Firestore, id: string) => doc(db, "pulses", "p1", "features", id);
  const E = (db: Firestore, id: string) => doc(db, "pulses", "p1", "epics", id);

  it("updates a task they co-own, or one inside an epic they own or co-own", async () => {
    await seedOwnership();
    await assertSucceeds(updateDoc(F(sam(), "t_co"), { title: "x" }));
    await assertSucceeds(updateDoc(F(sam(), "t_inEpic"), { title: "x" }));
    await assertSucceeds(updateDoc(F(sam(), "t_inCo"), { title: "x" }));
    await assertSucceeds(updateDoc(F(sam(), "t_lead"), { title: "x" }));
  });

  it("does not reach a task outside their tasks and epics", async () => {
    await seedOwnership();
    await assertFails(updateDoc(F(sam(), "t_out"), { title: "x" }));
  });

  it("OW2: a viewer named lead, co-owner and epic owner still cannot edit", async () => {
    await seedOwnership();
    const vic = dbAs("vic", "vic@example.com");
    await assertFails(updateDoc(F(vic, "t_vic"), { title: "x" }));
    await assertFails(updateDoc(E(vic, "e_vic"), { name: "x" }));
    await assertFails(setDoc(F(vic, "t_new"), task({ epicId: "e_vic" })));
  });

  it("a forged coOwnerUids cannot widen reach (checked against the current doc)", async () => {
    await seedOwnership();
    await assertFails(updateDoc(F(sam(), "t_out"), { coOwnerUids: ["sam"] }));
  });

  it("OW5: task-scoped only → cannot change who leads or co-owns the task", async () => {
    await seedOwnership();
    await assertFails(updateDoc(F(sam(), "t_co"), { coOwners: ["r9"] }));
    await assertFails(updateDoc(F(sam(), "t_co"), { lead: "r9" }));
    await assertFails(updateDoc(F(sam(), "t_lead"), { leadUid: "zed" }));
  });

  it("OW5: epic-scoped → may set a task's lead and co-owners", async () => {
    await seedOwnership();
    await assertSucceeds(updateDoc(F(sam(), "t_inEpic"), { lead: "r9", coOwners: ["r8"] }));
  });

  it("OW4: creates and deletes tasks only inside an epic they own or co-own", async () => {
    await seedOwnership();
    await assertSucceeds(setDoc(F(sam(), "t_new1"), task({ epicId: "e_mine" })));
    await assertSucceeds(setDoc(F(sam(), "t_new2"), task({ epicId: "e_co" })));
    await assertFails(setDoc(F(sam(), "t_new3"), task({ epicId: "e_other" })));
    await assertFails(setDoc(F(sam(), "t_new4"), task()));
    await assertSucceeds(deleteDoc(F(sam(), "t_inEpic")));
    await assertFails(deleteDoc(F(sam(), "t_lead"))); // task-scoped only: no delete
    await assertFails(deleteDoc(F(sam(), "t_out")));
  });

  it("OW6: must stay in scope after the move", async () => {
    await seedOwnership();
    await assertFails(updateDoc(F(sam(), "t_inEpic"), { epicId: "e_other" }));
    await assertSucceeds(updateDoc(F(sam(), "t_inCo"), { epicId: "e_mine" }));
    // Still their lead after the move, so it stays in reach.
    await assertSucceeds(updateDoc(F(sam(), "t_lead"), { epicId: "e_mine" }));
  });

  it("updates an epic they own or co-own, but not who owns it; no create/delete (OW7)", async () => {
    await seedOwnership();
    await assertSucceeds(updateDoc(E(sam(), "e_mine"), { name: "renamed", color: "#111" }));
    await assertSucceeds(updateDoc(E(sam(), "e_co"), { name: "renamed" }));
    await assertFails(updateDoc(E(sam(), "e_other"), { name: "x" }));
    await assertFails(updateDoc(E(sam(), "e_mine"), { coOwners: ["r9"] }));
    await assertFails(updateDoc(E(sam(), "e_co"), { owner: "r9" }));
    await assertFails(updateDoc(E(sam(), "e_co"), { coOwnerUids: ["sam", "pal"] }));
    await assertFails(setDoc(E(sam(), "e_new"), epic({ ownerUid: "sam" })));
    await assertFails(deleteDoc(E(sam(), "e_mine")));
  });

  it("logs costs on tasks in reach only", async () => {
    await seedOwnership();
    const cost = (featureId: string) => ({ typeId: "ai", featureId, quantities: { tokens: 1 }, basis: "amount", amountMicros: 1, currency: "USD", attrs: { brand: "x", model: "y", resourceId: null }, createdBy: "sam", createdAt: Date.now(), scopeUids: [] });
    await assertSucceeds(setDoc(doc(sam(), "pulses", "p1", "costs", "c1"), cost("t_inEpic")));
    await assertSucceeds(setDoc(doc(sam(), "pulses", "p1", "costs", "c2"), cost("t_co")));
    await assertFails(setDoc(doc(sam(), "pulses", "p1", "costs", "c3"), cost("t_out")));
  });

  it("archive freezes the Scoped Editor's reach too", async () => {
    await seedOwnership();
    await seed(async (db) => { await updateDoc(doc(db, "pulses", "p1"), { archivedAt: Date.now(), archivedBy: "alice" }); });
    await assertFails(updateDoc(F(sam(), "t_inEpic"), { title: "x" }));
    await assertFails(updateDoc(E(sam(), "e_mine"), { name: "x" }));
  });

  it("allow side: editors still set ownership; the owner still deletes everything (cascade)", async () => {
    await seedOwnership();
    const eve = dbAs("eve", "eve@example.com");
    await assertSucceeds(updateDoc(E(eve, "e_other"), { owner: "r1", coOwners: ["r2"] }));
    await assertSucceeds(updateDoc(F(eve, "t_out"), { lead: "r1", coOwners: ["r2"] }));
    const alice = dbAs("alice", "alice@example.com");
    await assertSucceeds(deleteDoc(F(alice, "t_inEpic")));
    await assertSucceeds(deleteDoc(E(alice, "e_mine")));
  });
});
