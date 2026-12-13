// AuthProvider: refreshUser must surface a changed emailVerified, and a failed
// claims fetch must not leave the app on the loader forever.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, cleanup, waitFor } from "@testing-library/react";

type AuthCb = (u: unknown) => unknown;

const h = vi.hoisted(() => ({
  authCb: null as null | ((u: unknown) => unknown),
  auth: { currentUser: null as unknown },
  getIdTokenResult: vi.fn(),
  snapshotPaths: [] as string[],
}));

vi.mock("firebase/auth", () => ({
  onAuthStateChanged: (_auth: unknown, cb: AuthCb) => {
    h.authCb = cb;
    return () => {};
  },
  getIdTokenResult: (...a: unknown[]) => h.getIdTokenResult(...a),
}));
vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, ...path: string[]) => ({ path: path.join("/") }),
  onSnapshot: (ref: { path: string }) => {
    h.snapshotPaths.push(ref.path);
    return () => {};
  },
}));
vi.mock("../../src/firebase", () => ({ auth: h.auth, db: {} }));

import { AuthProvider, useAuth } from "../../src/auth/AuthProvider";

let refresh: () => Promise<void> = async () => {};
// Every (emailVerified, participantLoading) pair a consumer rendered with.
let seen: Array<{ verified: boolean; participantLoading: boolean }> = [];

function Probe() {
  const { emailVerified, loading, refreshUser, participantLoading } = useAuth();
  refresh = refreshUser;
  seen.push({ verified: emailVerified, participantLoading });
  return (
    <div>
      <span data-testid="verified">{String(emailVerified)}</span>
      <span data-testid="loading">{String(loading)}</span>
    </div>
  );
}

function renderProvider() {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

beforeEach(() => {
  h.authCb = null;
  h.auth.currentUser = null;
  h.snapshotPaths = [];
  seen = [];
  h.getIdTokenResult = vi.fn().mockResolvedValue({ claims: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AuthProvider", () => {
  it("refreshUser exposes emailVerified flipping to true after reload()", async () => {
    renderProvider();
    const u = {
      uid: "u1",
      emailVerified: false,
      reload: async () => {
        u.emailVerified = true;
      },
      getIdToken: vi.fn().mockResolvedValue("token"),
    };
    h.auth.currentUser = u;
    await act(async () => {
      await h.authCb!(u);
    });
    expect(screen.getByTestId("verified").textContent).toBe("false");

    await act(async () => {
      await refresh();
    });
    expect(screen.getByTestId("verified").textContent).toBe("true");
  });

  it("starts the participant subscription once refreshUser sees the verification", async () => {
    renderProvider();
    const u = {
      uid: "u1",
      emailVerified: false,
      reload: async () => {
        u.emailVerified = true;
      },
      getIdToken: vi.fn().mockResolvedValue("token"),
    };
    h.auth.currentUser = u;
    await act(async () => {
      await h.authCb!(u);
    });
    expect(h.snapshotPaths).not.toContain("participants/u1");

    await act(async () => {
      await refresh();
    });
    expect(h.snapshotPaths).toContain("participants/u1");
  });

  it("refreshUser forces a new ID token once the email is verified", async () => {
    renderProvider();
    const u = {
      uid: "u1",
      emailVerified: false,
      reload: async () => {
        u.emailVerified = true;
      },
      getIdToken: vi.fn().mockResolvedValue("token"),
    };
    h.auth.currentUser = u;
    await act(async () => {
      await h.authCb!(u);
    });
    await act(async () => {
      await refresh();
    });
    expect(u.getIdToken).toHaveBeenCalledWith(true);
  });

  it("refreshUser does nothing if the user signs out during reload()", async () => {
    renderProvider();
    const u = {
      uid: "u1",
      emailVerified: false,
      reload: async () => {
        u.emailVerified = true;
        h.auth.currentUser = null;
      },
      getIdToken: vi.fn().mockResolvedValue("token"),
    };
    h.auth.currentUser = u;
    await act(async () => {
      await h.authCb!(u);
    });
    await act(async () => {
      await refresh();
    });
    expect(screen.getByTestId("verified").textContent).toBe("false");
    expect(u.getIdToken).not.toHaveBeenCalled();
  });

  it("never renders verified with the participant marked loaded before it loads", async () => {
    renderProvider();
    const u = {
      uid: "u1",
      emailVerified: false,
      reload: async () => {
        u.emailVerified = true;
      },
      getIdToken: vi.fn().mockResolvedValue("token"),
    };
    h.auth.currentUser = u;
    await act(async () => {
      await h.authCb!(u);
    });
    await act(async () => {
      await refresh();
    });
    // The snapshot never fires here, so the participant is never loaded:
    // a consumer that saw loading=false would redirect on a null participant.
    expect(seen.some((r) => r.verified && !r.participantLoading)).toBe(false);
    expect(seen.some((r) => r.verified)).toBe(true);
  });

  it("clears loading even when the claims fetch rejects", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.getIdTokenResult = vi.fn().mockRejectedValue(new Error("auth/network-request-failed"));
    renderProvider();
    const u = { uid: "u1", emailVerified: true, reload: async () => {} };
    h.auth.currentUser = u;
    await act(async () => {
      try {
        await h.authCb!(u);
      } catch {
        // the unfixed callback rejects; the assertion below is what matters
      }
    });
    await waitFor(() => expect(screen.getByTestId("loading").textContent).toBe("false"));
  });
});
