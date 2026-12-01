import { useEffect, useRef, useState } from "react";
import { ADMIN_EMAIL, buildAdminMailto } from "../utils/mailto";
import styles from "./AdminContact.module.css";

function copyWithTextarea(text: string) {
  const previousFocus = document.activeElement as HTMLElement | null;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  const copied = document.execCommand("copy");
  document.body.removeChild(textarea);
  previousFocus?.focus();
  if (!copied) throw new Error("Copy command failed");
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Missing API, denied permission, or an unfocused document: fall back.
    copyWithTextarea(text);
  }
}

export default function AdminContact({
  userEmail,
}: {
  userEmail?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const initialFocusRef = useRef<HTMLButtonElement>(null);

  const close = () => {
    setOpen(false);
    setCopyStatus("");
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    initialFocusRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setCopyStatus("");
        triggerRef.current?.focus();
        return;
      }
      // Keep Tab focus inside the dialog while it's open.
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialogRef.current.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialogRef.current.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  const handleCopy = async () => {
    try {
      await copyText(ADMIN_EMAIL);
      setCopyStatus("Email copied");
    } catch {
      setCopyStatus("Unable to copy. Please copy the address above.");
    }
  };

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className={styles.messageButton}
        onClick={() => setOpen(true)}
        aria-label="Message Admins"
      >
        <span className={styles.messageIcon} aria-hidden="true">
          <svg viewBox="0 0 24 24" focusable="false" role="presentation">
            <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v7A2.5 2.5 0 0 1 17.5 15H9.41l-4.2 3.36A.75.75 0 0 1 4 17.75z" fill="currentColor" />
          </svg>
        </span>
        <span className={styles.messageLabel}>Message Admins</span>
      </button>

      {open && (
        <div
          className={styles.modalBackdrop}
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <div
            ref={dialogRef}
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-contact-title"
          >
            <h2 id="admin-contact-title" className={styles.modalTitle}>
              Contact the Admin Team
            </h2>
            <p className={styles.modalText}>
              Email our team at{" "}
              <a className={styles.emailLink} href={`mailto:${ADMIN_EMAIL}`}>
                {ADMIN_EMAIL}
              </a>
              . You can copy the address or open your email app.
            </p>
            <div className={styles.actions}>
              <button
                ref={initialFocusRef}
                type="button"
                className={styles.secondaryButton}
                onClick={handleCopy}
              >
                Copy email
              </button>
              <a
                className={styles.primaryButton}
                href={buildAdminMailto(userEmail)}
              >
                Open email app
              </a>
            </div>
            {copyStatus && (
              <p className={styles.copyStatus} role="status">
                {copyStatus}
              </p>
            )}
            <button
              type="button"
              className={styles.closeButton}
              onClick={close}
              aria-label="Close"
            >
              ×
            </button>
          </div>
        </div>
      )}
    </>
  );
}
