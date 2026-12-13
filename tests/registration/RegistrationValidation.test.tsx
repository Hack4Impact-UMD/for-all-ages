// RegistrationNew-level checks: a required phone can't be skipped (neither by
// Continue nor at submit), text blocks render their title cleanly, and the
// date-of-birth question still rejects future dates.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Form } from "../../src/types";

const h = vi.hoisted(() => ({
  docs: {} as Record<string, Record<string, unknown> | undefined>,
  auth: {} as Record<string, unknown>,
  setDoc: vi.fn(),
}));

vi.mock("../../src/auth/AuthProvider", () => ({ useAuth: () => h.auth }));
vi.mock("../../src/firebase", () => ({ db: {}, upsertUser: vi.fn() }));
vi.mock("firebase/firestore", () => ({
  collection: () => ({}),
  doc: (_db: unknown, col?: string, id?: string) => ({ path: `${col}/${id}`, id: "new-id" }),
  getDoc: async (ref: { path: string }) => {
    const data = h.docs[ref.path];
    return { exists: () => data !== undefined, data: () => data };
  },
  setDoc: h.setDoc,
  serverTimestamp: () => null,
  runTransaction: vi.fn(async () => false),
  increment: () => null,
}));

import RegistrationNew from "../../src/pages/Registration/RegistrationNew";

const renderWith = (form: Form, path = "/registration") => {
  h.docs["config/registrationForm"] = form as unknown as Record<string, unknown>;
  return render(
    <MemoryRouter initialEntries={[path]}>
      <RegistrationNew />
    </MemoryRouter>,
  );
};

const phoneQ = { type: "phoneNumber", title: "Phone", required: true, matchable: false } as const;
const nameQ = { type: "short_input", title: "Name", required: false, matchable: false } as const;

beforeEach(() => {
  h.auth = {
    user: { uid: "u1", email: "ada@example.com", displayName: "Ada" },
    loading: false,
    programState: { matches_final: false, accepting_registrations: true },
    programStateLoading: false,
  };
  h.docs = {};
  h.setDoc.mockReset();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(cleanup);

describe("required phone number", () => {
  it("Continue does not advance past a blank required phone", async () => {
    renderWith({
      sections: [
        { title: "One", questions: [phoneQ] },
        { title: "Two", questions: [nameQ] },
      ],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(screen.getByText("Step 1 of 2")).toBeTruthy();
  });

  it("submit with a blank required phone shows an error and saves nothing", async () => {
    const { container } = renderWith({ sections: [{ title: "One", questions: [nameQ, phoneQ] }] });
    await screen.findByRole("button", { name: "Submit" });
    fireEvent.submit(container.querySelector("form")!);
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toMatch(/phone/i);
    expect(h.setDoc).not.toHaveBeenCalled();
  });

  it("an optional blank phone still submits", async () => {
    const { container } = renderWith({
      sections: [{ title: "One", questions: [nameQ, { ...phoneQ, required: false }] }],
    });
    await screen.findByRole("button", { name: "Submit" });
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(h.setDoc).toHaveBeenCalled());
  });
});

describe("text block title", () => {
  const preview = (required: boolean) =>
    render(
      <MemoryRouter>
        <RegistrationNew
          previewMode
          previewForm={{
            sections: [
              {
                title: "Intro",
                questions: [{ type: "text", title: "Welcome", required, matchable: false }],
              },
            ],
          }}
        />
      </MemoryRouter>,
    );

  it("renders a non-required text block title without 'null'", () => {
    const { container } = preview(false);
    const title = container.querySelector(".infoBoxTitle")!;
    expect(title.textContent).toBe("Welcome");
  });

  it("renders a required text block title without '[object Object]'", () => {
    const { container } = preview(true);
    const title = container.querySelector(".infoBoxTitle")!;
    expect(title.textContent).not.toContain("[object Object]");
    expect(title.textContent?.startsWith("Welcome")).toBe(true);
  });
});

describe("date of birth max", () => {
  const dobQ = {
    type: "Date",
    title: "Date of Birth",
    lockedKey: "date of birth",
    required: true,
    matchable: false,
  } as const;
  // The day after New York's today: the DOB max and computeAge both count
  // from the New York date, whatever the machine's zone.
  const tomorrow = () => {
    const nyToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
    const [y, m, d] = nyToday.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  };

  // Age 10, under MIN_AGE (14).
  const tenYearsAgo = () => `${new Date().getFullYear() - 10}-01-01`;

  it("self-registration rejects a future date of birth", async () => {
    const { container } = renderWith({ sections: [{ title: "One", questions: [dobQ] }] });
    await screen.findByRole("button", { name: "Submit" });
    const input = container.querySelector<HTMLInputElement>('input[name="s0_q0"]')!;
    input.value = tomorrow();
    expect(input.checkValidity()).toBe(false);
    input.value = tenYearsAgo(); // under the minimum age
    expect(input.checkValidity()).toBe(false);
  });

  it("admin manual entry still rejects a future date of birth", async () => {
    const { container } = renderWith(
      { sections: [{ title: "One", questions: [dobQ] }] },
      "/admin/add-participant",
    );
    await screen.findByRole("button", { name: "Submit" });
    const input = container.querySelector<HTMLInputElement>('input[name="s0_q0"]')!;
    input.value = tomorrow();
    expect(input.checkValidity()).toBe(false);
    input.value = tenYearsAgo(); // under the self-registration minimum age is fine here
    expect(input.checkValidity()).toBe(true);
  });

  it("a non-DOB Date question accepts a future date", async () => {
    const { container } = renderWith({
      sections: [{ title: "One", questions: [{ type: "Date", title: "Start date", required: false, matchable: false }] }],
    });
    await screen.findByRole("button", { name: "Submit" });
    const input = container.querySelector<HTMLInputElement>('input[name="s0_q0"]')!;
    input.value = tomorrow();
    expect(input.checkValidity()).toBe(true);
  });
});
