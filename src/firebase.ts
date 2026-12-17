import { initializeApp } from "firebase/app";
import { getAnalytics, isSupported as isAnalyticsSupported } from "firebase/analytics";
import { getAuth } from "firebase/auth";
import { doc, getDoc, getFirestore } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import type { AssignableRole } from "./utils/roles";

// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyCeqsJjGwKfdlwgIl0u9GcTlEKh1vLC7J4",
  authDomain: "for-all-ages-8a4e2.firebaseapp.com",
  projectId: "for-all-ages-8a4e2",
  storageBucket: "for-all-ages-8a4e2.firebasestorage.app",
  messagingSenderId: "42404028579",
  appId: "1:42404028579:web:420352547a979fce631f16",
  measurementId: "G-122Y7GEE6Q"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

let analytics;

if (typeof window !== "undefined") {
  isAnalyticsSupported()
    .then((supported) => {
      if (supported) {
        analytics = getAnalytics(app);
      }
    })
    .catch(() => {
      // No-op if analytics not supported
    });
}

export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, "us-central1");
export { analytics };

// FUNCTIONS

// The HTTP functions verify the caller's Firebase ID token.
export async function authHeaders(): Promise<Record<string, string>> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) {
    throw new Error("You must be signed in to do that.");
  }
  return { Authorization: `Bearer ${token}` };
}

const MATCHING_URL =
  // "https://us-central1-for-all-ages-8a4e2.cloudfunctions.net/matchAllWithGender";
  "https://us-central1-for-all-ages-8a4e2.cloudfunctions.net/matchAll";
export async function matchAll(body: any = {}) {
  const res = await fetch(MATCHING_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new Error(typeof errBody?.error === "string" && errBody.error.trim() ? errBody.error : `HTTP error! Status: ${res.status}`);
  }

  return res.json();
}


const UPSERT_USER_URL =
  "https://us-central1-for-all-ages-8a4e2.cloudfunctions.net/upsertUser";
export async function upsertUser(body: {
  uid: string;
  textResponses?: string[]; 
  numericResponses?: Record<string, number>; // Updated from number[] to respect stable ID mapping
  user_type: string;
  pronouns?: string;
}) {
  const res = await fetch(UPSERT_USER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`upsertUser HTTP error ${res.status}: ${text}`);
  }

  return res.json().catch(() => ({}));
}


const COMPUTE_MATCH_SCORE_URL = 
  "https://us-central1-for-all-ages-8a4e2.cloudfunctions.net/computeMatchScore";
export async function computeMatchScore(body: { uid1: string; uid2: string }) {
  const res = await fetch(COMPUTE_MATCH_SCORE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`computeMatchScore HTTP error ${res.status}: ${text}`);
  }

  return res.json();
}

export async function deleteUser(targetUserId: string) {
  const callable = httpsCallable(functions, "deleteUser");
  const result = await callable({ targetUserId });
  return result.data;
}

export async function assignUserType(
  targetUserId: string,
  userType: "student" | "adult",
) {
  const callable = httpsCallable(functions, "assignUserType");
  const result = await callable({ targetUserId, userType });
  return result.data;
}

export async function changeUserRole(
  targetUserId: string,
  newRole: AssignableRole,
  university?: string,
  participantOptIn?: boolean,
) {
  const callable = httpsCallable(functions, "changeUserRole");
  const result = await callable({ targetUserId, newRole, university, participantOptIn });
  return result.data as { success: boolean; changed: boolean; role: AssignableRole };
}

// Full admins only; opting out also gives back any spot or waitlist place an
// unfinished registration took.
export async function setSubadminParticipantOptIn(targetUserId: string, enabled: boolean) {
  const callable = httpsCallable(functions, "setSubadminParticipantOptIn");
  await callable({ targetUserId, enabled });
}

export async function clearMatchingIndex() {
  const callable = httpsCallable(functions, "clearMatchingIndex");
  const result = await callable();
  return result.data;
}

export interface ReturningInvitePreview {
  recipientCount: number;
  /** Already emailed (or refused) for this cohort, so a send skips them. */
  alreadySent: number;
  /** Of those skipped, how many may or may not have been emailed. */
  unconfirmed: number;
  sample: { subject: string; text: string; html: string };
}

export interface ReturningInviteResult {
  recipientCount: number;
  sent: number;
  /** Addresses the mail service refused. */
  failed: number;
  /** Recipients whose email may or may not have gone out. */
  unconfirmed: number;
  /** Not reached before the time limit; sending again continues with them. */
  remaining: number;
}

// Full admins only. Counts who would be emailed that registration is open.
export async function previewReturningParticipantInvites() {
  const callable = httpsCallable<{ dryRun: true }, ReturningInvitePreview>(
    functions,
    "sendReturningParticipantInvites",
  );
  return (await callable({ dryRun: true })).data;
}

// Full admins only; registration must be open. Safe to call again. Sends one
// email at a time, so allow as long as the function may run (540s).
export async function sendReturningParticipantInvites() {
  const callable = httpsCallable<{ dryRun: false }, ReturningInviteResult>(
    functions,
    "sendReturningParticipantInvites",
    { timeout: 540_000 },
  );
  return (await callable({ dryRun: false })).data;
}

export interface CampusRosterEntry {
  id: string;
  name: string;
  email: string;
  phoneNumber: string;
  waitlisted: boolean;
  /** Only meaningful once matches are final. */
  matched: boolean;
  /** Program weeks, up to the current one, with a call log from this student. */
  weeksLogged: number;
  lastLoggedWeek: number | null;
}

export interface CampusRosterResult {
  university: string | null;
  matchesFinal: boolean;
  /** 0 until the program starts. */
  currentWeek: number;
  roster: CampusRosterEntry[];
}

// Sub-admins get their own campus; full admins may pass one.
export async function getCampusRoster(university?: string) {
  const callable = httpsCallable<{ university?: string }, CampusRosterResult>(
    functions,
    "getCampusRoster",
  );
  const result = await callable(university ? { university } : {});
  return result.data;
}

export async function getUser(uid: string) {
  const data = await getUserOrNull(uid);

  if (!data) {
    throw new Error(`User with uid ${uid} not found`);
  }

  return data;
}

// Like getUser, but returns null when the participant doc doesn't exist.
// Network and permission errors still throw.
export async function getUserOrNull(uid: string) {
  if (!uid) return null;
  const snapshot = await getDoc(doc(db, "participants", uid));
  return snapshot.exists() ? snapshot.data() : null;
}
