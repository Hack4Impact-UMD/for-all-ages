// Program Settings popup (D7): a programState snapshot that changes nothing
// the admin is editing (e.g. currentParticipants bumping) must not wipe their
// unsaved edits or close an open confirm dialog.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, screen, cleanup } from "@testing-library/react";
import type { ComponentProps } from "react";

vi.mock("../../src/firebase", () => ({ db: {} }));
vi.mock("../../src/services/programState", () => ({ openRegistration: vi.fn() }));
vi.mock("firebase/firestore", () => ({ doc: vi.fn(), updateDoc: vi.fn() }));

import SettingsPopup from "../../src/pages/PreProgram/SettingsPopup";
import type { ProgramState } from "../../src/types";

const P: ProgramState = {
  started: false,
  matches_final: false,
  maxParticipants: 20,
  currentParticipants: 5,
  numWeeks: 8,
  autoApprovalThreshold: 80,
  accepting_registrations: true,
};

function props(overrides: Partial<ComponentProps<typeof SettingsPopup>> = {}) {
  return {
    isOpened: true,
    close: vi.fn(),
    program: P,
    setProgram: vi.fn(),
    onThresholdChange: vi.fn(async () => {}),
    programStateLoading: false,
    startingProgram: false,
    finalizing: false,
    endingProgram: false,
    confirmAction: null,
    setConfirmAction: vi.fn(),
    endConfirmText: "",
    setEndConfirmText: vi.fn(),
    endProgramError: null,
    setEndProgramError: vi.fn(),
    onStartProgram: vi.fn(async () => {}),
    onFinalizeMatches: vi.fn(async () => {}),
    onUnfinalizeMatches: vi.fn(async () => {}),
    onEndProgram: vi.fn(async () => {}),
    onExportData: vi.fn(async () => {}),
    ...overrides,
  } as ComponentProps<typeof SettingsPopup>;
}

const thresholdInput = () => screen.getAllByRole("spinbutton")[2] as HTMLInputElement;
const saveButton = () => screen.getByText("Save") as HTMLButtonElement;

afterEach(cleanup);

describe("SettingsPopup keeps unsaved edits across unrelated snapshots", () => {
  it("keeps an edited threshold when only currentParticipants changes", () => {
    const p = props();
    const { rerender } = render(<SettingsPopup {...p} />);
    fireEvent.change(thresholdInput(), { target: { value: "70" } });
    expect(thresholdInput().value).toBe("70");

    rerender(<SettingsPopup {...p} program={{ ...P, currentParticipants: P.currentParticipants + 1 }} />);

    expect(thresholdInput().value).toBe("70");
    expect(saveButton().disabled).toBe(false);
  });

  it("does not close an open confirm dialog on an unrelated snapshot", () => {
    const setConfirmAction = vi.fn();
    const p = props({ confirmAction: "start", setConfirmAction });
    const { rerender } = render(<SettingsPopup {...p} />);
    setConfirmAction.mockClear();

    rerender(<SettingsPopup {...p} program={{ ...P, currentParticipants: 6 }} />);

    expect(setConfirmAction).not.toHaveBeenCalledWith(null);
  });

  it("picks up a saved value that changed elsewhere when the field wasn't edited", () => {
    const p = props();
    const { rerender } = render(<SettingsPopup {...p} />);
    rerender(<SettingsPopup {...p} program={{ ...P, autoApprovalThreshold: 75 }} />);
    expect(thresholdInput().value).toBe("75");
    expect(saveButton().disabled).toBe(true);
  });

  it("fills the fields once the program state loads", () => {
    const p = props({ program: null });
    const { rerender } = render(<SettingsPopup {...p} />);
    rerender(<SettingsPopup {...p} program={P} />);
    expect(thresholdInput().value).toBe("80");
    expect((screen.getAllByRole("spinbutton")[0] as HTMLInputElement).value).toBe("8");
  });

  it("discards unsaved edits when the popup is closed and reopened", () => {
    const p = props();
    const { rerender } = render(<SettingsPopup {...p} />);
    fireEvent.change(thresholdInput(), { target: { value: "70" } });
    rerender(<SettingsPopup {...p} isOpened={false} />);
    rerender(<SettingsPopup {...p} isOpened={true} />);
    expect(thresholdInput().value).toBe("80");
  });
});
