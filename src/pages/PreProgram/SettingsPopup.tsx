import Dialog from "@mui/material/Dialog";
import styles from "./PreProgram.module.css";
import type { ProgramState } from "../../types";
import React, { useEffect, useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../../firebase";
import { openRegistration } from "../../services/programState";
import { previewReturningParticipantInvites, sendReturningParticipantInvites, type ReturningInvitePreview } from "../../firebase";
import SendIcon from "@mui/icons-material/Send";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";

type ConfirmAction = "start" | "finalize" | "unfinalize" | "endProgram" | null;

interface SettingsPopupProps {
  isOpened: boolean;
  close: () => void;
  program: ProgramState | null;
  setProgram: React.Dispatch<React.SetStateAction<ProgramState | null>>;
  onThresholdChange?: (newThreshold: number) => Promise<void>;

  // Program lifecycle controls (Start/End Program, Lock Matches), moved in
  // from the Matching page's main panel. The underlying state/handlers still
  // live in PreProgram.tsx since they touch match data owned by that page.
  programStateLoading: boolean;
  startingProgram: boolean;
  finalizing: boolean;
  endingProgram: boolean;
  confirmAction: ConfirmAction;
  setConfirmAction: React.Dispatch<React.SetStateAction<ConfirmAction>>;
  endConfirmText: string;
  setEndConfirmText: React.Dispatch<React.SetStateAction<string>>;
  endProgramError: string | null;
  setEndProgramError: React.Dispatch<React.SetStateAction<string | null>>;
  onStartProgram: () => Promise<void>;
  onFinalizeMatches: () => Promise<void>;
  onUnfinalizeMatches: () => Promise<void>;
  onEndProgram: () => Promise<void>;
  onExportData: () => Promise<void>;
}

export default function SettingsPopup({
  isOpened,
  close,
  program,
  setProgram,
  onThresholdChange,
  programStateLoading,
  startingProgram,
  finalizing,
  endingProgram,
  confirmAction,
  setConfirmAction,
  endConfirmText,
  setEndConfirmText,
  endProgramError,
  setEndProgramError,
  onStartProgram,
  onFinalizeMatches,
  onUnfinalizeMatches,
  onEndProgram,
  onExportData,
}: SettingsPopupProps) {
  const [numWeeks, setNumWeeks] = useState(program?.numWeeks ?? 1);
  const [maxParticipants, setMaxParticipants] = useState(program?.maxParticipants ?? 2);
  const [autoApprovalThreshold, setAutoApprovalThreshold] = useState(program?.autoApprovalThreshold ?? 80);
  const [originalThreshold, setOriginalThreshold] = useState(program?.autoApprovalThreshold ?? 80);
  const [changed, setChanged] = useState(false);
  const [openingRegistration, setOpeningRegistration] = useState(false);
  const [confirmingOpenRegistration, setConfirmingOpenRegistration] = useState(false);
  const [openRegistrationError, setOpenRegistrationError] = useState<string | null>(null);
  const [invitePreview, setInvitePreview] = useState<ReturningInvitePreview | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMessage, setInviteMessage] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  useEffect(() => {
    const threshold = program?.autoApprovalThreshold ?? 80;
    setNumWeeks(program?.numWeeks ?? 1);
    setMaxParticipants(program?.maxParticipants ?? 2);
    setAutoApprovalThreshold(threshold);
    setOriginalThreshold(threshold);
    setChanged(false);
    setConfirmAction(null);
    setConfirmingOpenRegistration(false);
    setOpenRegistrationError(null);
    setInvitePreview(null);
    setInviteMessage(null);
    setInviteError(null);
  }, [program, isOpened]);

  useEffect(() => {
    if (!program) {
      setChanged(false);
      return;
    }

    if (numWeeks != program.numWeeks || maxParticipants != program.maxParticipants || autoApprovalThreshold != (program.autoApprovalThreshold ?? 80)) {
      setChanged(true);
    } else {
      setChanged(false);
    }
  }, [numWeeks, maxParticipants, autoApprovalThreshold, program]);

  // Editable only during the registration "edit period": program not
  // running, and registration not yet reopened to the public.
  const inEditPeriod = !program?.started && !program?.accepting_registrations;

  const programStarted = Boolean(program?.started);
  const matchesFinalized = Boolean(program?.matches_final);

  const handleProgramToggleClick = () => {
    if (programStarted) {
      setEndConfirmText("");
      setEndProgramError(null);
      setConfirmAction("endProgram");
    } else {
      setConfirmAction("start");
    }
  };

  const handleLockMatchesClick = () => {
    setConfirmAction(matchesFinalized ? "unfinalize" : "finalize");
  };

  const handleOpenRegistration = async () => {
    if (!program || !inEditPeriod) return;

    try {
      setOpenRegistrationError(null);
      setOpeningRegistration(true);
      await openRegistration();
      setProgram((prev: ProgramState | null) => (prev ? { ...prev, accepting_registrations: true } : prev));
      setConfirmingOpenRegistration(false);
    } catch (error) {
      console.error("Failed to open registration:", error);
      setOpenRegistrationError("Failed to open registration. Please try again.");
    } finally {
      setOpeningRegistration(false);
    }
  };

  const handlePreviewInvites = async () => {
    try {
      setInviteError(null);
      setInviteMessage(null);
      setInviteBusy(true);
      setInvitePreview(await previewReturningParticipantInvites());
    } catch (error) {
      console.error("Failed to preview invitation emails:", error);
      setInviteError("Failed to load the invitation preview. Please try again.");
    } finally {
      setInviteBusy(false);
    }
  };

  const handleSendInvites = async () => {
    try {
      setInviteError(null);
      setInviteBusy(true);
      const { sent, failed, unconfirmed, remaining } = await sendReturningParticipantInvites();
      setInvitePreview(null);
      setInviteMessage(
        [
          `Sent ${sent} invitation email${sent === 1 ? "" : "s"}.`,
          failed > 0 ? `${failed} could not be delivered (invalid or rejected address).` : "",
          unconfirmed > 0
            ? `${unconfirmed} may or may not have been emailed; check the mail log before resending to them.`
            : "",
          remaining > 0 ? `${remaining} not reached yet: click Preview and Send again to continue.` : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    } catch (error) {
      console.error("Failed to send invitation emails:", error);
      const detail = error instanceof Error && error.message ? ` ${error.message}` : "";
      setInviteError(`Failed to send invitation emails.${detail}`);
    } finally {
      setInviteBusy(false);
    }
  };

  const handleSave = async () => {
    if (!program) return;

    try {
      const programRef = doc(db, "config", "programState");

      const clampedThreshold = Math.min(100, Math.max(0, Number(autoApprovalThreshold)));

      await updateDoc(programRef, {
        numWeeks: Number(numWeeks),
        maxParticipants: Number(maxParticipants),
        autoApprovalThreshold: clampedThreshold,
      });

      setProgram((prev: ProgramState | null) =>
        prev
          ? {
              ...prev,
              numWeeks: Number(numWeeks),
              maxParticipants: Number(maxParticipants),
              autoApprovalThreshold: clampedThreshold,
            }
          : prev,
      );

      // Check if threshold changed and update match statuses
      if (onThresholdChange && clampedThreshold !== originalThreshold) {
        await onThresholdChange(clampedThreshold);
      }

      close();
    } catch (error) {
      console.error("Failed to update program settings:", error);
    }
  };

  return (
    <Dialog open={isOpened} onClose={close} classes={{ paper: styles.dialogPaper }}>
      <div className={styles.settingsContainer}>
        <h3>Program Settings</h3>

        <div className={`${styles.settingsRow} ${styles.settingsButtonRow}`}>
          <button
            onClick={handleProgramToggleClick}
            className={`${styles.adminBtn} ${programStarted ? styles.programToggleBtnActive : ""}`}
            disabled={programStateLoading || startingProgram || endingProgram}
          >
            <SendIcon className={styles.icon} />
            {programStarted ? (endingProgram ? "Ending..." : "End Program") : startingProgram ? "Starting..." : "Start Program"}
          </button>
          <button onClick={handleLockMatchesClick} className={styles.adminBtn} disabled={programStateLoading || finalizing}>
            <LockOutlinedIcon className={styles.icon} />
            {matchesFinalized ? (finalizing ? "Unlocking..." : "Matches Locked") : finalizing ? "Locking..." : "Lock In All Matches"}
          </button>
        </div>

        <h4 className={styles.sectionHeading}>Program Details</h4>

        <div className={styles.settingsRow}>
          <p>Number of Weeks: </p>
          <input
            className={styles.settingsInput}
            max={99}
            min={1}
            type="number"
            value={numWeeks}
            disabled={program?.started}
            onChange={(e) => {
              const value = Number(e.target.value);
              if (e.target.value !== "" && Number.isFinite(value)) {
                setNumWeeks(value);
              }
            }}
          ></input>
        </div>

        <div className={styles.settingsRow}>
          <p>Current Participants: </p>
          <span>{program?.currentParticipants ?? 0}</span>
        </div>

        <div className={styles.settingsRow}>
          <p>Maximum Number of Participants: </p>
          <input
            className={styles.settingsInput}
            min={2}
            type="number"
            step={2}
            value={maxParticipants}
            disabled={program?.started || program?.matches_final}
            onChange={(e) => {
              const value = Number(e.target.value);
              if (e.target.value !== "" && Number.isFinite(value)) {
                setMaxParticipants(value);
              }
            }}
          ></input>
        </div>

        <div className={styles.settingsRow}>
          <p>Automatic Approval Threshold (%): </p>
          <input
            className={styles.settingsInput}
            min={0}
            max={100}
            type="number"
            value={autoApprovalThreshold}
            disabled={program?.started || program?.matches_final}
            onChange={(e) => {
              const value = Number(e.target.value);
              if (e.target.value !== "" && Number.isFinite(value)) {
                setAutoApprovalThreshold(value);
              }
            }}
          />
        </div>

        <h4 className={styles.sectionHeading}>Registration</h4>

        <div className={styles.settingsRow}>
          <p>Accepting Registrations: </p>
          <span className={`${styles.statusLabel} ${program?.accepting_registrations && !program.matches_final ? styles.statusYes : styles.statusNo}`}>
            {program?.accepting_registrations && !program.matches_final ? "Yes" : "No"}
          </span>
        </div>

        <div className={styles.settingsRow}>
          <p>Registration Form: </p>
          <button
            className={styles.openRegistrationBtn}
            onClick={() => setConfirmingOpenRegistration(true)}
            disabled={!inEditPeriod || openingRegistration}
            title={!inEditPeriod ? (program?.accepting_registrations ? "Registration form is locked and open to the public." : "End Program to begin the registration edit period first.") : undefined}
          >
            {program?.accepting_registrations ? "Registration Open" : openingRegistration ? "Opening Registration..." : "Open Registration"}
          </button>
        </div>

        {confirmingOpenRegistration && (
          <div className={styles.confirmRegistration}>
            <p className={styles.confirmRegistrationText}>
              This opens registration to the public and locks the registration form, so it can no longer be edited. The form stays locked until the next End Program.
            </p>
            <div className={styles.confirmRegistrationActions}>
              <button className={styles.openRegistrationBtn} onClick={handleOpenRegistration} disabled={openingRegistration}>
                {openingRegistration ? "Opening..." : "Yes, open registration"}
              </button>
              <button className={styles.openRegistrationBtn} onClick={() => setConfirmingOpenRegistration(false)} disabled={openingRegistration}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {openRegistrationError && <p className={styles.warning}>{openRegistrationError}</p>}

        {program?.accepting_registrations && (
          <>
            <div className={styles.settingsRow}>
              <p>Returning Participants: </p>
              <button className={styles.openRegistrationBtn} onClick={handlePreviewInvites} disabled={inviteBusy}>
                Email Invitations
              </button>
            </div>

            {invitePreview && (
              <div className={styles.confirmRegistration}>
                <p className={styles.confirmRegistrationText}>
                  {invitePreview.recipientCount - invitePreview.alreadySent - invitePreview.unconfirmed} returning participant(s) will be emailed that registration is open
                  {invitePreview.alreadySent > 0 ? ` (${invitePreview.alreadySent} already emailed)` : ""}.
                  {invitePreview.unconfirmed > 0
                    ? ` ${invitePreview.unconfirmed} earlier send(s) are unconfirmed and will be skipped; check the mail log for them.`
                    : ""}
                </p>
                <p className={styles.confirmRegistrationText}>
                  <strong>{invitePreview.sample.subject}</strong>
                  <br />
                  <span style={{ whiteSpace: "pre-wrap" }}>{invitePreview.sample.text}</span>
                </p>
                <div className={styles.confirmRegistrationActions}>
                  <button className={styles.openRegistrationBtn} onClick={handleSendInvites} disabled={inviteBusy || invitePreview.recipientCount === invitePreview.alreadySent + invitePreview.unconfirmed}>
                    {inviteBusy ? "Sending..." : "Send emails"}
                  </button>
                  <button className={styles.openRegistrationBtn} onClick={() => setInvitePreview(null)} disabled={inviteBusy}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {inviteMessage && <p className={styles.confirmRegistrationText}>{inviteMessage}</p>}
            {inviteError && <p className={styles.warning}>{inviteError}</p>}
          </>
        )}

        {program?.started || program?.matches_final ? <p className={styles.warning}>One or more settings may not be editable if the program has started or matches have been made final.</p> : <></>}
      </div>
      <button className={styles.saveBtn} onClick={handleSave} disabled={!changed}>
        Save
      </button>
      <button onClick={close} className={styles.closeBtn}>
        Close
      </button>

      {/* ── Confirm overlay (start / finalize / unfinalize / endProgram) — stacks on top of this dialog ── */}
      {confirmAction && (
        <div className={styles.confirmOverlay}>
          <div className={styles.confirmCard}>
            {(confirmAction === "start" || confirmAction === "finalize" || confirmAction === "unfinalize") && (
              <>
                <h3 className={styles.confirmTitle}>{confirmAction === "start" ? "Starting the Program" : confirmAction === "finalize" ? "Finalizing..." : "Unlock Matches"}</h3>
                <p className={styles.confirmText}>
                  {confirmAction === "start"
                    ? "Are you sure you want to start the program?"
                    : confirmAction === "finalize"
                      ? "Are you sure you want to lock all matches?"
                      : "Are you sure you want to unlock all matches? Participants will no longer be able to view finalized match details until matches are locked again."}
                </p>
                <div className={styles.confirmActions}>
                  <button className={styles.cancelButton} onClick={() => setConfirmAction(null)} disabled={startingProgram || finalizing}>
                    Cancel
                  </button>
                  <button
                    className={styles.confirmButton}
                    onClick={confirmAction === "start" ? onStartProgram : confirmAction === "finalize" ? onFinalizeMatches : onUnfinalizeMatches}
                    disabled={startingProgram || finalizing}
                  >
                    Yes, I'm sure
                  </button>
                </div>
              </>
            )}

            {confirmAction === "endProgram" && (
              <>
                <h3 className={styles.confirmTitle}>End Program</h3>
                <p className={styles.confirmText}>This will permanently delete all matches, logs, weeks, and the waitlist, and reset the program config. Participants entered manually by an admin are deleted too. This cannot be undone.</p>
                <p className={styles.confirmText}>Other participant profiles are kept. Participants will need to re-register for the next cohort, and their previous answers will be pre-filled.</p>
                <p className={styles.confirmText}>We recommend exporting your data first.</p>
                <div className={styles.confirmActions} style={{ marginBottom: 14 }}>
                  <button className={styles.exportBtn} onClick={onExportData} disabled={endingProgram}>
                    Export Data
                  </button>
                </div>
                <p className={styles.confirmText} style={{ marginBottom: 8 }}>
                  Type <strong>confirm</strong> to proceed:
                </p>
                <input type="text" value={endConfirmText} onChange={(e) => setEndConfirmText(e.target.value)} placeholder="confirm" className={styles.endConfirmInput} disabled={endingProgram} />
                {endProgramError && <div className={styles.stateError}>{endProgramError}</div>}
                <div className={styles.confirmActions} style={{ marginTop: 16 }}>
                  <button
                    className={styles.cancelButton}
                    onClick={() => {
                      setConfirmAction(null);
                      setEndConfirmText("");
                      setEndProgramError(null);
                    }}
                    disabled={endingProgram}
                  >
                    Cancel
                  </button>
                  <button className={styles.endProgramConfirmBtn} onClick={onEndProgram} disabled={endingProgram || endConfirmText.toLowerCase() !== "confirm"}>
                    {endingProgram ? "Ending..." : "End Program"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}