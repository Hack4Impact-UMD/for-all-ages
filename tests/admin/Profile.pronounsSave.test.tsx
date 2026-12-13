// Profile page (D8): a pronoun edit must reach FormResponse even when the
// participant moves on to edit another field before pressing Save.
// Firebase is faked; nothing touches the network.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, screen, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => ({
  store: {} as Record<string, Record<string, unknown>>,
  updates: [] as Array<{ path: string; data: Record<string, unknown> }>,
}));

vi.mock("firebase/auth", () => ({
  signOut: vi.fn(),
  updatePassword: vi.fn(),
  reauthenticateWithCredential: vi.fn(),
  EmailAuthProvider: { credential: vi.fn() },
  onAuthStateChanged: (_auth: unknown, cb: (u: unknown) => void) => {
    void cb({ uid: "u1", displayName: "Pat Doe", email: "pat@example.com" });
    return () => {};
  },
}));
vi.mock("../../src/firebase", () => ({ auth: { currentUser: { uid: "u1" } }, db: {} }));
vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, ...path: string[]) => ({ path: path.join("/") }),
  getDoc: async (ref: { path: string }) => ({
    exists: () => ref.path in h.store,
    data: () => h.store[ref.path],
  }),
  updateDoc: async (ref: { path: string }, data: Record<string, unknown>) => {
    h.updates.push({ path: ref.path, data });
    h.store[ref.path] = { ...(h.store[ref.path] ?? {}), ...data };
  },
}));
vi.mock("../../src/services/matches", () => ({
  getMatchesByParticipant: async () => [],
  getPartnerId: () => "",
}));
vi.mock("../../src/auth/AuthProvider", () => ({
  useAuth: () => ({ programState: { started: false, matches_final: false } }),
}));
vi.mock("../../src/pages/Profile/components/ProfilePictureEdit/ProfilePictureEdit", () => ({ default: () => null }));
vi.mock("../../src/pages/Profile/components/ProfilePicture/ProfilePicture", () => ({ default: () => null }));
vi.mock("../../src/pages/Profile/components/MatchInterestsModal/MatchInterestsModal", () => ({ default: () => null }));

import Profile from "../../src/pages/Profile/Profile";

beforeEach(() => {
  h.updates = [];
  h.store = {
    "participants/u1": {
      displayName: "Pat Doe",
      email: "pat@example.com",
      type: "Participant",
      phoneNumber: "3015550100",
      address: { line1: "1 Main St", city: "College Park", state: "MD", postalCode: "20742", country: "US" },
    },
    "FormResponse/u1": {
      uid: "u1",
      questions: [
        { title: "What are your pronouns?", answer: "she/her" },
        { title: "Favorite food", answer: "pizza" },
      ],
    },
  };
  vi.spyOn(window, "alert").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderProfile() {
  render(
    <MemoryRouter>
      <Profile />
    </MemoryRouter>,
  );
  await screen.findByText("she/her");
}

// Editable fields in order: Name, Pronouns, Phone Number, Street Address, ...
const editIcon = (i: number) => screen.getAllByTestId("EditIcon")[i];

const pronounsAnswer = () =>
  (h.store["FormResponse/u1"].questions as Array<{ title: string; answer: string }>).find((q) =>
    q.title.includes("pronouns"),
  )!.answer;

describe("Profile pronoun edits (D8)", () => {
  it("writes a pronoun edit to FormResponse after switching to another field before Save", async () => {
    await renderProfile();
    fireEvent.click(editIcon(1));
    fireEvent.change(screen.getByDisplayValue("she/her"), { target: { value: "they/them" } });

    fireEvent.click(editIcon(2)); // now editing Phone Number
    expect(screen.getByText("they/them")).toBeTruthy();
    fireEvent.click(screen.getByText("Save"));

    await waitFor(() => expect(window.alert).toHaveBeenCalledWith("Profile updated successfully."));
    expect(pronounsAnswer()).toBe("they/them");
  });

  it("writes a pronoun edit saved directly from the pronouns field", async () => {
    await renderProfile();
    fireEvent.click(editIcon(1));
    fireEvent.change(screen.getByDisplayValue("she/her"), { target: { value: "he/him" } });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(window.alert).toHaveBeenCalled());
    expect(pronounsAnswer()).toBe("he/him");
  });

  it("does not touch FormResponse when pronouns were not changed", async () => {
    await renderProfile();
    fireEvent.click(editIcon(2));
    fireEvent.change(screen.getByDisplayValue("(301) 555-0100"), { target: { value: "3015550199" } });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(window.alert).toHaveBeenCalled());
    expect(h.updates.map((u) => u.path)).toEqual(["participants/u1"]);
  });
});
