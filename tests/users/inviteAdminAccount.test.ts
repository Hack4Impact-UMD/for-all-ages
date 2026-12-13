// @vitest-environment node
// inviteAdminAccount must not leave an orphan Auth account behind when writing
// the profile fails, or every retry hits auth/email-already-in-use with no
// profile to promote.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  setDoc: vi.fn(),
  createUser: vi.fn(),
  sendReset: vi.fn(),
  signOut: vi.fn(),
  deleteApp: vi.fn(),
  userDelete: vi.fn(),
}));

vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, ...path: string[]) => ({ path: path.join("/") }),
  serverTimestamp: () => "TS",
  setDoc: (...a: unknown[]) => h.setDoc(...a),
}));
vi.mock("firebase/app", () => ({
  initializeApp: () => ({ name: "secondary" }),
  deleteApp: (...a: unknown[]) => h.deleteApp(...a),
}));
vi.mock("firebase/auth", () => ({
  createUserWithEmailAndPassword: (...a: unknown[]) => h.createUser(...a),
  getAuth: () => ({ secondary: true }),
  sendPasswordResetEmail: (...a: unknown[]) => h.sendReset(...a),
  signOut: (...a: unknown[]) => h.signOut(...a),
}));
vi.mock("../../src/firebase", () => ({
  auth: { app: { options: {} } },
  db: {},
  changeUserRole: vi.fn(),
}));

import { inviteAdminAccount } from "../../src/services/adminAccounts";

const params = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: " Ada@X.org ",
  role: "Admin" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.userDelete.mockResolvedValue(undefined);
  h.createUser.mockResolvedValue({ user: { uid: "new1", delete: h.userDelete } });
  h.setDoc.mockResolvedValue(undefined);
  h.sendReset.mockResolvedValue(undefined);
  h.signOut.mockResolvedValue(undefined);
  h.deleteApp.mockResolvedValue(undefined);
});

describe("inviteAdminAccount", () => {
  it("creates the account, writes the lower-cased profile and sends the reset email", async () => {
    await inviteAdminAccount(params);
    expect(h.createUser.mock.calls[0][1]).toBe("ada@x.org");
    expect(h.setDoc).toHaveBeenCalledWith(
      { path: "participants/new1" },
      expect.objectContaining({ email: "ada@x.org", role: "Admin", status: "Invited" }),
      { merge: true },
    );
    expect(h.sendReset).toHaveBeenCalledWith({ secondary: true }, "ada@x.org");
    expect(h.userDelete).not.toHaveBeenCalled();
    expect(h.deleteApp).toHaveBeenCalled();
  });

  it("deletes the new Auth account and rethrows when the profile write fails", async () => {
    const boom = new Error("permission-denied");
    h.setDoc.mockRejectedValue(boom);
    await expect(inviteAdminAccount(params)).rejects.toBe(boom);
    expect(h.userDelete).toHaveBeenCalledTimes(1);
    expect(h.sendReset).not.toHaveBeenCalled();
    expect(h.deleteApp).toHaveBeenCalled();
  });

  it("still rethrows the original error if deleting the new account also fails", async () => {
    const boom = new Error("permission-denied");
    h.setDoc.mockRejectedValue(boom);
    h.userDelete.mockRejectedValue(new Error("network"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(inviteAdminAccount(params)).rejects.toBe(boom);
    expect(h.deleteApp).toHaveBeenCalled();
  });

  it("keeps the account and profile when only the reset email fails", async () => {
    const boom = new Error("auth/too-many-requests");
    h.sendReset.mockRejectedValue(boom);
    await expect(inviteAdminAccount(params)).rejects.toBe(boom);
    expect(h.setDoc).toHaveBeenCalled();
    expect(h.userDelete).not.toHaveBeenCalled();
  });

  it("does not try to delete anything when the account could not be created", async () => {
    const boom = new Error("auth/email-already-in-use");
    h.createUser.mockRejectedValue(boom);
    await expect(inviteAdminAccount(params)).rejects.toBe(boom);
    expect(h.setDoc).not.toHaveBeenCalled();
    expect(h.userDelete).not.toHaveBeenCalled();
  });
});
