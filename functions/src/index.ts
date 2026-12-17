import * as admin from "firebase-admin";
import busboy from "busboy";
// import * as functions from "firebase-functions";
import { onRequest, onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";

import { MatchingConfig } from "./types";
import { MatchingInputError, MatchingService } from "./matching/src/services/matchingService";

import { upsertFreeResponse } from "./matching/src/services/upsertUser.js";
import computeMatchScoreService from "./matching/src/services/calculateMatchScore.js";
import {
  deleteUserFromPinecone,
  deleteAllUsersFromPinecone,
} from "./matching/src/services/deleteUser.js";

import { buildMatchablePayload } from "./matchablePayload";
import { assignNumericKeys, getFormQuestions } from "./numericKeys";
import {
  canManageParticipants,
  getCallerRole,
  isAdminRole,
  isFullAdminRole,
  normalizeRole,
} from "./roles";
import { computeAge, isPlausibleAge, userTypeForAge } from "./age";
import {
  ASSIGNABLE_ROLES,
  currentAssignableRole,
  normalizeUniversityName,
  planCapacityRelease,
  planRoleChange,
  planSubadminSettings,
  type AssignableRole,
  type CapacityRelease,
} from "./roleChange";

import { buildInviteEmail, recipientEmail } from "./returningParticipants";
import { BedrockError, sendMail } from "./bedrock";

import { Readable } from "stream";

admin.initializeApp();

// Bedrock API key for sending email. Set with:
//   npx firebase-tools functions:secrets:set BEDROCK_API_KEY
const BEDROCK_API_KEY = defineSecret("BEDROCK_API_KEY");

const CORS_ORIGIN = process.env.CORS_ORIGIN || "http://localhost:5173";
const PARTICIPANTS = "participants";

type Caller = { uid: string; isAdmin: boolean; isFullAdmin: boolean };

/**
 * Verifies the Firebase ID token in the Authorization header and looks up the
 * caller's role. Sends a 401 and returns null if the token is missing or
 * invalid. CORS only restricts browsers, so every HTTP function must call this.
 */
async function authenticate(
  req: { headers: Record<string, string | string[] | undefined> },
  res: { status: (code: number) => { json: (body: unknown) => void } },
): Promise<Caller | null> {
  const header = req.headers.authorization;
  const match =
    typeof header === "string" ? header.match(/^Bearer (.+)$/) : null;
  if (!match) {
    res.status(401).json({ error: "Missing Authorization bearer token." });
    return null;
  }

  let uid: string;
  try {
    uid = (await admin.auth().verifyIdToken(match[1])).uid;
  } catch {
    res.status(401).json({ error: "Invalid or expired ID token." });
    return null;
  }

  const role = await getCallerRole(uid);
  return {
    uid,
    isFullAdmin: isFullAdminRole(role),
    isAdmin: isAdminRole(role),
  };
}

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_PROFILE_PICTURE_BYTES = 5 * 1024 * 1024;

function buildNumericScoreRanges(form: any): Record<string, { min: number; max: number }> {
  const scoreRanges: Record<string, { min: number; max: number }> = {};
  assignNumericKeys(getFormQuestions(form)).forEach((key, q) => {
    scoreRanges[key] = {
      min: q.min ?? 1,
      max: q.max ?? 5,
    };
  });
  return scoreRanges;
}

// Helper to fetch dynamic score ranges from the creator's form config
async function getDynamicMatchingConfig(): Promise<Partial<MatchingConfig>> {
  const formSnap = await admin.firestore().doc("config/registrationForm").get();
  let scoreRanges: Record<string, { min: number; max: number }> = {};
  
  if (formSnap.exists) {
    const form = formSnap.data();
    scoreRanges = buildNumericScoreRanges(form);
  }

  return {
    frqWeight: 0.7,
    quantWeight: 0.3,
    scoreRanges
  };
}

export const matchAll = onRequest(async (req, res) => {
  // CORS headers
  res.set("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");

  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  const caller = await authenticate(req, res);
  if (!caller) return;
  if (!caller.isFullAdmin) {
    res.status(403).json({ error: "Admins only." });
    return;
  }

  try {
    // Fetch the dynamically constructed config with the creator's min/max ranges
    const config = await getDynamicMatchingConfig();
    const service = new MatchingService(config as MatchingConfig);
    const excludeIds: string[] = Array.isArray(req.body?.excludeIds)
      ? req.body.excludeIds.filter((id: unknown) => typeof id === "string")
      : [];
    const result = await service.runMatching(excludeIds);

    res.status(200).json({
      result: result,
    });
  } catch (err) {
    console.error("Error creating matches:", err);
    if (err instanceof MatchingInputError) {
      res.status(409).json({ error: err.message });
    } else {
      res.status(500).json({ error: "Failed to create matches. Please try again." });
    }
  }
});

export const upsertUser = onRequest(async (req, res) => {
  // CORS headers
  res.set("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");

  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed. Use POST." });
    return;
  }

  const caller = await authenticate(req, res);
  if (!caller) return;

  try {
    const { uid, textResponses, numericResponses, user_type, pronouns } = req.body;

    if (!uid || (uid !== caller.uid && !caller.isAdmin)) {
      res.status(403).json({ error: "You can only update your own profile." });
      return;
    }

    // Validate using Object.keys since numericResponses is now a Record/Object
    const hasText = textResponses && textResponses.length > 0;
    const hasNumeric = numericResponses && Object.keys(numericResponses).length > 0;

    // If there are no matchable responses, just return success
    if (!hasText && !hasNumeric) {
      res.status(200).json({ message: "No responses to upsert." });
      return;
    }

    // Participants can't pick their own user_type: derive it from the date of
    // birth they saved. Admins may set it directly (manual entry, 36-54s).
    let userType = user_type;
    if (!caller.isAdmin) {
      const participantSnap = await admin.firestore().collection(PARTICIPANTS).doc(uid).get();
      const age = computeAge(participantSnap.get("dateOfBirth"));
      if (age === null || !isPlausibleAge(age)) {
        res.status(400).json({ error: "Please check your date of birth." });
        return;
      }
      userType = userTypeForAge(age);
      if (userType === null) {
        res.status(400).json({ error: "An admin must assign your participant type." });
        return;
      }
    }

    await upsertFreeResponse(
      uid,
      textResponses || [],
      numericResponses || {},
      userType,
      pronouns
    );

    res.status(200).json({ message: "Responses upserted successfully." });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

export const addToWaitlist = onRequest(async (req, res) => {
  // CORS headers
  res.set("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");

  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed. Use POST." });
    return;
  }

  const caller = await authenticate(req, res);
  if (!caller) return;
  if (!caller.isAdmin) {
    res.status(403).json({ error: "Admins only." });
    return;
  }

  try {
    const { uid, textResponses, numericResponses, user_type, pronouns } = req.body;

    if (!uid) {
      res.status(400).json({ error: "Missing required field: uid" });
      return;
    }

    const db = admin.firestore();

    // Add to waitlist collection
    await db.collection("waitlist").doc(uid).set({
      uid: uid,
      addedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // Upsert their data to Pinecone for potential matching
    if ((textResponses && textResponses.length > 0) || 
        (numericResponses && numericResponses.length > 0)) {
      await upsertFreeResponse(
        uid,
        textResponses || [],
        numericResponses || [],
        user_type,
        pronouns
      );
    }

    res.status(200).json({ message: "Participant added to waitlist successfully." });
  } catch (err) {
    console.error("Error adding to waitlist:", err);
    res.status(500).json({ error: String(err) });
  }
});

export const computeMatchScore = onRequest(async (req, res) => {
  // CORS headers
  res.set("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed. Use POST." });
    return;
  }

  const caller = await authenticate(req, res);
  if (!caller) return;
  if (!caller.isFullAdmin) {
    res.status(403).json({ error: "Admins only." });
    return;
  }

  try {
    const { uid1, uid2 } = req.body;

    if (!uid1 || !uid2) {
      res.status(400).json({ error: "Missing required fields: uid1, uid2" });
      return;
    }

    // Fetch the dynamically constructed config with the creator's min/max ranges
    const config = await getDynamicMatchingConfig();
    const result = await computeMatchScoreService(uid1, uid2, config); // Pass config dynamically

    res.status(200).json(result);
  } catch (err) {
    console.error("Error computing match score:", err);
    res.status(500).json({ error: String(err) });
  }
});

export const deleteUser = onCall(async (request) => {
  const callerUserId = request.auth?.uid;
  if (!callerUserId) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }

  const targetUserId = request.data?.targetUserId;
  if (typeof targetUserId !== "string" || targetUserId.trim() === "") {
    throw new HttpsError(
      "invalid-argument",
      "Missing required field: targetUserId.",
    );
  }

  const trimmedTargetId = targetUserId.trim();
  if (callerUserId === trimmedTargetId) {
    throw new HttpsError("invalid-argument", "Cannot delete your own account.");
  }

  const db = admin.firestore();
  const callerDocRef = db.collection(PARTICIPANTS).doc(callerUserId);
  const callerDoc = await callerDocRef.get();

  if (!callerDoc.exists) {
    throw new HttpsError("permission-denied", "Profile not found.");
  }

  const callerRole = normalizeRole(callerDoc.data()?.role);

  if (!canManageParticipants(callerRole)) {
    throw new HttpsError("permission-denied", "Admins only.");
  }

  // Only full admins may delete admin or sub-admin accounts.
  if (!isFullAdminRole(callerRole)) {
    const targetSnap = await db.collection(PARTICIPANTS).doc(trimmedTargetId).get();
    const targetData = targetSnap.data();
    if (targetData?.type === "Admin" || isAdminRole(targetData?.role)) {
      throw new HttpsError(
        "permission-denied",
        "Only admins can delete admin or sub-admin accounts.",
      );
    }
  }

  const errors: string[] = [];

  try {
    await admin.auth().deleteUser(trimmedTargetId);
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === "auth/user-not-found") {
      console.warn(`Auth user ${trimmedTargetId} already deleted, continuing.`);
    } else {
      console.error("Error deleteUser (auth):", err);
      errors.push(`Auth: ${err}`);
    }
  }

  // Check if user is on waitlist before deleting
  let isOnWaitlist = false;
  let waitlistLookupFailed = false;
  try {
    const waitlistDocRef = db.collection("waitlist").doc(trimmedTargetId);
    const waitlistSnap = await waitlistDocRef.get();
    isOnWaitlist = waitlistSnap.exists;
    if (isOnWaitlist) {
      await waitlistDocRef.delete();
    }
  } catch (err) {
    console.error("Error deleteUser (waitlist):", err);
    errors.push(`Waitlist: ${err}`);
    waitlistLookupFailed = true;
  }

  try {
    const targetDocRef = db.collection(PARTICIPANTS).doc(trimmedTargetId);
    const targetSnap = await targetDocRef.get();
    const targetData = targetSnap.data();
    // Decide from the doc rather than the role, since a sub-admin can also be
    // a counted participant. Older docs have no capacityDecision.
    const wasCounted =
      targetData?.capacityDecision === "counted" ||
      (targetData?.capacityDecision == null && targetData?.type === "Participant");

    await targetDocRef.delete();

    // Decrement currentParticipants if they were counted and not waitlisted.
    // Skip decrement if waitlist lookup failed to avoid corrupting the count.
    // Use a transaction to guard against going below 0.
    if (!waitlistLookupFailed && !isOnWaitlist && wasCounted && targetSnap.exists) {
      const configRef = db.doc("config/programState");
      await db.runTransaction(async (txn) => {
        const configSnap = await txn.get(configRef);
        const current = (configSnap.data()?.currentParticipants ?? 0) as number;
        if (current > 0) {
          txn.update(configRef, {
            currentParticipants: admin.firestore.FieldValue.increment(-1),
          });
        }
      });
    }
  } catch (err) {
    console.error("Error deleteUser (firestore):", err);
    errors.push(`Firestore: ${err}`);
  }

  try {
    // Delete every match the user is in, on either side, so none is left
    // pointing at a deleted participant.
    const matchesRef = db.collection("matches");
    const snapshots = await Promise.all([
      matchesRef.where("participant1_id", "==", trimmedTargetId).get(),
      matchesRef.where("participant2_id", "==", trimmedTargetId).get(),
    ]);
    await Promise.all(
      snapshots.flatMap((snap) => snap.docs.map((d) => d.ref.delete())),
    );
  } catch (err) {
    console.error("Error deleteUser (matches):", err);
    errors.push(`Matches: ${err}`);
  }

  try {
    await deleteUserFromPinecone(trimmedTargetId);
  } catch (err) {
    console.error("Error deleteUser (pinecone):", err);
    errors.push(`Pinecone: ${err}`);
  }

  if (errors.length > 0) {
    throw new HttpsError(
      "internal",
      `Partial deletion failure: ${errors.join("; ")}`,
    );
  }

  return { success: true };
});

// Lets an admin place a participant who registered without a group (ages
// 36-54, or no date of birth) as a student or older adult, and adds them to
// Pinecone so they can be matched.
export const assignUserType = onCall(async (request) => {
  const callerUserId = request.auth?.uid;
  if (!callerUserId) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }

  if (!canManageParticipants(await getCallerRole(callerUserId))) {
    throw new HttpsError("permission-denied", "Admins only.");
  }

  const db = admin.firestore();

  const targetUserId = request.data?.targetUserId;
  const userType = request.data?.userType;
  if (typeof targetUserId !== "string" || targetUserId.trim() === "") {
    throw new HttpsError("invalid-argument", "Missing required field: targetUserId.");
  }
  if (userType !== "student" && userType !== "adult") {
    throw new HttpsError("invalid-argument", "userType must be 'student' or 'adult'.");
  }

  const targetRef = db.collection(PARTICIPANTS).doc(targetUserId);
  const targetSnap = await targetRef.get();
  if (targetSnap.data()?.type !== "Participant") {
    throw new HttpsError("not-found", "Participant not found.");
  }

  const [formSnap, responseSnap] = await Promise.all([
    db.doc("config/registrationForm").get(),
    db.collection("FormResponse").doc(targetUserId).get(),
  ]);
  const { textResponses, numericResponses, pronouns } = buildMatchablePayload(
    formSnap.data(),
    responseSnap.data()?.questions ?? [],
  );

  // Upsert before setting user_type so a failure doesn't leave someone who
  // looks placed but can't be matched. Like registration, this upserts even
  // with no matchable answers (upsertFreeResponse embeds a placeholder).
  await upsertFreeResponse(targetUserId, textResponses, numericResponses, userType, pronouns);

  await targetRef.update({
    user_type: userType,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { success: true };
});

// The campuses a sub-admin can be assigned to: the options of the locked
// "school" question. Mirrors getUniversityOptions in the client.
async function getUniversityOptions(): Promise<string[]> {
  const snap = await admin.firestore().doc("config/registrationForm").get();
  const sections: Array<{ questions?: Array<{ lockedKey?: string; options?: unknown }> }> =
    snap.data()?.sections ?? [];
  for (const section of sections) {
    for (const question of section.questions ?? []) {
      if (question.lockedKey === "school") {
        return Array.isArray(question.options)
          ? question.options.filter((o): o is string => typeof o === "string")
          : [];
      }
    }
  }
  return [];
}

// Lets a full admin move an existing user between Admin, Subadmin and
// Participant without recreating their account. Participant data, matches and
// the type / user_type / school fields are left alone (see planRoleChange).
export const changeUserRole = onCall(async (request) => {
  const callerUserId = request.auth?.uid;
  if (!callerUserId) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }

  const rawTarget = request.data?.targetUserId;
  const newRole = request.data?.newRole as AssignableRole;
  const rawUniversity = request.data?.university;
  const rawOptIn = request.data?.participantOptIn;
  if (typeof rawTarget !== "string" || rawTarget.trim() === "" || rawTarget.includes("/")) {
    throw new HttpsError("invalid-argument", "Missing required field: targetUserId.");
  }
  if (!ASSIGNABLE_ROLES.includes(newRole)) {
    throw new HttpsError("invalid-argument", "newRole must be Admin, Subadmin or Participant.");
  }
  let university: string | undefined;
  let participantOptIn: boolean | undefined;
  if (newRole === "Subadmin") {
    university = normalizeUniversityName(rawUniversity);
    if (!university) {
      throw new HttpsError("invalid-argument", "A university is required for a Sub-admin.");
    }
    if (rawOptIn !== undefined && rawOptIn !== null && typeof rawOptIn !== "boolean") {
      throw new HttpsError("invalid-argument", "participantOptIn must be true or false.");
    }
    participantOptIn = rawOptIn ?? undefined;
  } else if (
    (rawUniversity !== undefined && rawUniversity !== null) ||
    (rawOptIn !== undefined && rawOptIn !== null)
  ) {
    throw new HttpsError(
      "invalid-argument",
      "university and participantOptIn only apply to a Sub-admin.",
    );
  }

  const targetUserId = rawTarget.trim();
  if (callerUserId === targetUserId) {
    throw new HttpsError("invalid-argument", "Cannot change your own role.");
  }

  // Only full admins, whatever SUBADMIN_CAN_MANAGE_PARTICIPANTS says. Checked
  // here to avoid the lookups below for anyone else, and again in the
  // transaction.
  if (!isFullAdminRole(await getCallerRole(callerUserId))) {
    throw new HttpsError("permission-denied", "Admins only.");
  }

  if (university) {
    // Compare normalized, but store the option exactly as the form lists it.
    const options = await getUniversityOptions();
    const match = options.find((o) => normalizeUniversityName(o) === university);
    if (match === undefined) {
      throw new HttpsError(
        "invalid-argument",
        "That university isn't one of the current options.",
      );
    }
    university = match;
  }

  // Manual-entry participants have no login, so they can't be made an admin.
  // The Auth user is the source of truth; the flags on the doc are checked too.
  if (newRole !== "Participant") {
    try {
      await admin.auth().getUser(targetUserId);
    } catch (err: unknown) {
      if ((err as { code?: string }).code === "auth/user-not-found") {
        throw new HttpsError(
          "failed-precondition",
          "This person doesn't have a login account, so they can't be an admin.",
        );
      }
      console.error("Error changeUserRole (auth lookup):", err);
      throw new HttpsError("internal", "Could not verify the account. Please try again.");
    }
  }

  const db = admin.firestore();
  const callerRef = db.collection(PARTICIPANTS).doc(callerUserId);
  const targetRef = db.collection(PARTICIPANTS).doc(targetUserId);
  const waitlistRef = db.collection("waitlist").doc(targetUserId);
  const programStateRef = db.doc("config/programState");
  const { FieldValue } = admin.firestore;

  const result = await db.runTransaction(async (txn) => {
    const [callerSnap, targetSnap, waitlistSnap] = await Promise.all([
      txn.get(callerRef),
      txn.get(targetRef),
      txn.get(waitlistRef),
    ]);

    // Re-checked here so two admins demoting each other at once can't leave
    // the app with no admin: the second transaction sees the changed role.
    if (!callerSnap.exists || !isFullAdminRole(callerSnap.data()?.role)) {
      throw new HttpsError("permission-denied", "Admins only.");
    }
    if (!targetSnap.exists) {
      throw new HttpsError("not-found", "User not found.");
    }
    const target = targetSnap.data() ?? {};
    const from = currentAssignableRole(target.role);

    // Already a Sub-admin (e.g. Add User with their email): apply the campus
    // and opt-in asked for instead of ignoring them. Opting out goes through
    // the same release as the opt-out button, waitlist entry included.
    if (from === newRole && newRole === "Subadmin" && university) {
      const settings = planSubadminSettings({ university, participantOptIn, target });
      if (!settings) return { changed: false, from };
      const release = settings.release;
      await stageCapacityRelease(txn, release, { programStateRef, waitlistRef });
      const update: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
      if (settings.university !== undefined) update.university = settings.university;
      if (settings.participantOptIn !== undefined) {
        update.participantOptIn = settings.participantOptIn;
      }
      if (release?.clearCapacityDecision) update.capacityDecision = FieldValue.delete();
      txn.set(targetRef, update, { merge: true });
      return { changed: true, from };
    }
    if (from === newRole) {
      return { changed: false, from };
    }

    if (waitlistSnap.exists) {
      throw new HttpsError(
        "failed-precondition",
        "Waitlisted users can't have their role changed.",
      );
    }
    if (
      newRole !== "Participant" &&
      (target.isManualEntry === true || target.hasAuthAccount === false)
    ) {
      throw new HttpsError(
        "failed-precondition",
        "This person doesn't have a login account, so they can't be an admin.",
      );
    }

    const plan = planRoleChange({ to: newRole, university, participantOptIn, target });

    // A real waitlist entry was refused above, so there's none to delete.
    await stageCapacityRelease(
      txn,
      {
        clearCapacityDecision: plan.clearCapacityDecision,
        releaseCountedSlot: plan.releaseCountedSlot,
        deleteWaitlistEntry: false,
      },
      { programStateRef, waitlistRef },
    );

    const update: Record<string, unknown> = {
      role: plan.role,
      university: plan.university ?? FieldValue.delete(),
      participantOptIn: plan.participantOptIn ?? FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (plan.clearCapacityDecision) {
      update.capacityDecision = FieldValue.delete();
    }
    txn.set(targetRef, update, { merge: true });
    return { changed: true, from };
  });

  if (result.changed) {
    console.info(
      result.from === newRole
        ? `changeUserRole: ${callerUserId} updated sub-admin settings for ${targetUserId}`
        : `changeUserRole: ${callerUserId} changed ${targetUserId} from ${result.from} to ${newRole}`,
    );
  }
  return { success: true, changed: result.changed, role: newRole };
});

// Gives back what an unfinished registration took (see planCapacityRelease).
// Reads before it writes, so call it before any other write in the transaction.
async function stageCapacityRelease(
  txn: admin.firestore.Transaction,
  release: CapacityRelease | null,
  refs: {
    programStateRef: admin.firestore.DocumentReference;
    waitlistRef: admin.firestore.DocumentReference;
  },
): Promise<void> {
  if (!release) return;
  let currentParticipants = 0;
  if (release.releaseCountedSlot) {
    const programSnap = await txn.get(refs.programStateRef);
    currentParticipants = (programSnap.data()?.currentParticipants ?? 0) as number;
  }
  if (release.releaseCountedSlot && currentParticipants > 0) {
    txn.update(refs.programStateRef, {
      currentParticipants: admin.firestore.FieldValue.increment(-1),
    });
  }
  if (release.deleteWaitlistEntry) {
    txn.delete(refs.waitlistRef);
  }
}

// Lets a full admin invite a sub-admin who hasn't registered to take part, or
// undo that. Opting out gives back any spot or waitlist place an unfinished
// registration took, using the same rule as changeUserRole.
export const setSubadminParticipantOptIn = onCall(async (request) => {
  const callerUserId = request.auth?.uid;
  if (!callerUserId) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }
  const rawTarget = request.data?.targetUserId;
  const enabled = request.data?.enabled;
  if (typeof rawTarget !== "string" || rawTarget.trim() === "" || rawTarget.includes("/")) {
    throw new HttpsError("invalid-argument", "Missing required field: targetUserId.");
  }
  if (typeof enabled !== "boolean") {
    throw new HttpsError("invalid-argument", "enabled must be true or false.");
  }
  const targetUserId = rawTarget.trim();

  const db = admin.firestore();
  const callerRef = db.collection(PARTICIPANTS).doc(callerUserId);
  const targetRef = db.collection(PARTICIPANTS).doc(targetUserId);
  const waitlistRef = db.collection("waitlist").doc(targetUserId);
  const programStateRef = db.doc("config/programState");
  const { FieldValue } = admin.firestore;

  await db.runTransaction(async (txn) => {
    const [callerSnap, targetSnap] = await Promise.all([
      txn.get(callerRef),
      txn.get(targetRef),
    ]);
    if (!callerSnap.exists || !isFullAdminRole(callerSnap.data()?.role)) {
      throw new HttpsError("permission-denied", "Admins only.");
    }
    if (!targetSnap.exists) {
      throw new HttpsError("not-found", "User not found.");
    }
    const target = targetSnap.data() ?? {};
    if (currentAssignableRole(target.role) !== "Subadmin") {
      throw new HttpsError("failed-precondition", "This person isn't a Sub-admin.");
    }

    if (enabled) {
      txn.set(
        targetRef,
        { participantOptIn: true, updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
      return;
    }

    if (target.type === "Participant") {
      throw new HttpsError("failed-precondition", "This sub-admin has already registered.");
    }
    const release = planCapacityRelease(target);
    await stageCapacityRelease(txn, release, { programStateRef, waitlistRef });
    txn.set(
      targetRef,
      {
        participantOptIn: false,
        capacityDecision: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  });

  return { success: true };
});

// Mirrors getCurrentWeek in src/utils/programWeek.ts; keep the two in sync.
function currentProgramWeek(startDate: unknown, numWeeks: number): number {
  if (typeof startDate !== "string" || !startDate) return 1;
  const MS_PER_WEEK = 1000 * 60 * 60 * 24 * 7;
  const elapsed = Math.floor((Date.now() - new Date(startDate).getTime()) / MS_PER_WEEK);
  if (!Number.isFinite(elapsed)) return 1;
  return Math.min(Math.max(elapsed + 1, 1), numWeeks);
}

// Read-only list of the student participants at one campus, for sub-admins
// (campus connectors). Returns only contact fields and a summary of each
// student's activity (matched or not, which weeks they logged a call), so a
// sub-admin never sees other participants' data. Log ratings and concerns are
// deliberately left out.
export const getCampusRoster = onCall(async (request) => {
  const callerUserId = request.auth?.uid;
  if (!callerUserId) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }

  const db = admin.firestore();
  const callerSnap = await db.collection(PARTICIPANTS).doc(callerUserId).get();
  const callerData = callerSnap.data();
  if (!isAdminRole(callerData?.role)) {
    throw new HttpsError("permission-denied", "Admins only.");
  }

  // Sub-admins only ever see their own campus.
  const requested = request.data?.university;
  const campusSource =
    isFullAdminRole(callerData?.role) && typeof requested === "string"
      ? requested
      : callerData?.university;
  const university = typeof campusSource === "string" ? campusSource.trim() : "";
  if (!university) {
    return { university: null, matchesFinal: false, currentWeek: 0, roster: [] };
  }

  const program = (await db.doc("config/programState").get()).data() ?? {};
  const matchesFinal = program.matches_final === true;
  // 0 until the program starts, so no weeks count as due before then.
  const currentWeek =
    program.started === true
      ? currentProgramWeek(program.startDate, Math.max(1, Number(program.numWeeks) || 20))
      : 0;

  const campusKey = university.toLowerCase();
  const asText = (value: unknown) => (typeof value === "string" ? value.trim() : "");

  // School and user_type aren't stored normalized, so they're matched in code;
  // logs, matches and the waitlist are then read only for these students.
  const registeredSnap = await db
    .collection(PARTICIPANTS)
    .where("type", "==", "Participant")
    .get();
  const students = registeredSnap.docs.filter((d) => {
    const data = d.data();
    return (
      asText(data.user_type).toLowerCase() === "student" &&
      asText(data.school).toLowerCase() === campusKey
    );
  });
  const ids = students.map((d) => d.id);

  // Firestore "in" queries take at most 30 values.
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
  const queryChunks = (collection: string, field: string) =>
    Promise.all(
      chunks.map((chunk) => db.collection(collection).where(field, "in", chunk).get()),
    ).then((snaps) => snaps.flatMap((snap) => snap.docs));

  const [waitlistDocs, matchDocs, logDocs] = await Promise.all([
    ids.length > 0
      ? db.getAll(...ids.map((id) => db.collection("waitlist").doc(id)))
      : Promise.resolve([]),
    // Students only learn their match once matches are final, so the roster
    // follows the same rule.
    matchesFinal
      ? Promise.all([
        queryChunks("matches", "participant1_id"),
        queryChunks("matches", "participant2_id"),
      ]).then(([a, b]) => [...a, ...b])
      : Promise.resolve([]),
    currentWeek > 0 ? queryChunks("logs", "uid") : Promise.resolve([]),
  ]);
  const waitlisted = new Set(waitlistDocs.filter((d) => d.exists).map((d) => d.id));

  const matchedIds = new Set<string>();
  matchDocs.forEach((d) => {
    const { participant1_id, participant2_id } = d.data();
    if (typeof participant1_id === "string") matchedIds.add(participant1_id);
    if (typeof participant2_id === "string") matchedIds.add(participant2_id);
  });

  const loggedWeeks = new Map<string, Set<number>>();
  logDocs.forEach((d) => {
    const { uid, week } = d.data();
    if (typeof uid !== "string" || typeof week !== "number") return;
    if (week < 1 || week > currentWeek) return;
    if (!loggedWeeks.has(uid)) loggedWeeks.set(uid, new Set());
    loggedWeeks.get(uid)?.add(week);
  });

  const roster = students
    .map((d) => {
      const data = d.data();
      const email = asText(data.email);
      const fullName = [asText(data.firstName), asText(data.lastName)]
        .filter(Boolean)
        .join(" ");
      const weeks = loggedWeeks.get(d.id);
      return {
        id: d.id,
        name: asText(data.displayName) || fullName || email,
        email,
        phoneNumber: asText(data.phoneNumber),
        waitlisted: waitlisted.has(d.id),
        matched: matchedIds.has(d.id),
        weeksLogged: weeks ? weeks.size : 0,
        lastLoggedWeek: weeks && weeks.size > 0 ? Math.max(...weeks) : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return { university, matchesFinal, currentWeek, roster };
});

// Clears every participant vector from Pinecone. Called by End Program so the
// next cohort's matching run doesn't return last cohort's (deleted) users.
export const clearMatchingIndex = onCall(async (request) => {
  const callerUserId = request.auth?.uid;
  if (!callerUserId) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }

  if (!isFullAdminRole(await getCallerRole(callerUserId))) {
    throw new HttpsError("permission-denied", "Admins only.");
  }

  try {
    await deleteAllUsersFromPinecone();
  } catch (err) {
    console.error("Error clearMatchingIndex:", err);
    throw new HttpsError("internal", `Failed to clear matching index: ${err}`);
  }

  return { success: true };
});

// Emails retained profiles that registration is open, through Bedrock (see
// bedrock.ts). dryRun only counts and returns a sample, so an admin can preview
// before sending.
//
// Each recipient gets a "mail" doc keyed by the moment registration opened and
// their uid. It is created ("sending") before the email goes out, and is the
// only thing that stops a repeat call (a retry, a double click, two admins at
// once) from emailing anyone twice in the same cohort. So once a send may have
// happened, the doc is never deleted. Its status ends up:
//   sent     Bedrock accepted the email.
//   failed   Bedrock refused this address (400/422). Not retried.
//   sending  The run died mid-send, or the "sent" write failed.
//   unknown  The request failed in a way that leaves the outcome unclear.
// sending/unknown are reported as "unconfirmed": check Bedrock's mail log
// (GET /v1/courier/mail) and delete the doc to resend.
// A test run (MAIL_MODE=test) uses its own doc ids, so it never blocks the
// live send.
const INVITE_TIME_BUDGET_MS = 480_000; // stop early, under the 540s timeout

export const sendReturningParticipantInvites = onCall(
  { secrets: [BEDROCK_API_KEY], timeoutSeconds: 540 },
  async (request) => {
    const startedAt = Date.now();
    const callerUserId = request.auth?.uid;
    if (!callerUserId) {
      throw new HttpsError("unauthenticated", "Sign in required.");
    }
    if (!isFullAdminRole(await getCallerRole(callerUserId))) {
      throw new HttpsError("permission-denied", "Admins only.");
    }

    const dryRun = request.data?.dryRun !== false;
    const db = admin.firestore();

    const programState = (
      await db.collection("config").doc("programState").get()
    ).data();
    const openedAt: admin.firestore.Timestamp | undefined =
      programState?.registrationOpenedAt;
    if (!dryRun && (programState?.accepting_registrations !== true || !openedAt)) {
      throw new HttpsError(
        "failed-precondition",
        "Open registration before sending invitations.",
      );
    }

    const appUrl = process.env.APP_URL;
    if (!appUrl) {
      throw new HttpsError("failed-precondition", "APP_URL is not configured.");
    }
    // Must be on a domain verified for our Bedrock project.
    const fromEmail = process.env.MAIL_FROM || "info@forallages.org";
    // MAIL_MODE=test makes Bedrock record emails without delivering them.
    const mode = process.env.MAIL_MODE === "test" ? "test" : "live";

    const snap = await db.collection(PARTICIPANTS).get();
    const recipients = snap.docs.flatMap((d) => {
      const to = recipientEmail(d.data());
      return to ? [{ uid: d.id, to, data: d.data() }] : [];
    });

    const idPrefix = `returning-invite-${mode === "test" ? "test-" : ""}`;
    const mailRef = (uid: string) =>
      db
        .collection("mail")
        .doc(`${idPrefix}${openedAt?.toMillis() ?? "preview"}-${uid}`);
    const existing =
      openedAt && recipients.length > 0
        ? await db.getAll(...recipients.map((r) => mailRef(r.uid)))
        : [];
    const done = existing.filter((m) => m.exists);
    const unconfirmed = done.filter((m) => {
      const status = m.data()?.status;
      return status === "sending" || status === "unknown";
    }).length;
    const doneIds = new Set(done.map((m) => m.id));
    const pending = recipients.filter((r) => !doneIds.has(mailRef(r.uid).id));

    if (dryRun) {
      return {
        recipientCount: recipients.length,
        alreadySent: done.length - unconfirmed,
        unconfirmed,
        sample: buildInviteEmail(pending[0]?.data ?? {}, appUrl, fromEmail),
      };
    }

    const apiKey = BEDROCK_API_KEY.value();
    const deadline = startedAt + INVITE_TIME_BUDGET_MS;
    const ALREADY_EXISTS = 6;
    let sent = 0;
    let failed = 0;
    let newlyUnconfirmed = 0;

    // Firestore writes after a send are best effort: if one fails the doc stays
    // as it was, which still blocks a resend.
    const record = async (ref: admin.firestore.DocumentReference, data: object) => {
      try {
        await ref.update(data);
      } catch (err) {
        console.error(`Could not record ${ref.id}:`, err);
      }
    };
    const result = (remaining: number) => ({
      recipientCount: recipients.length,
      sent,
      failed,
      unconfirmed: unconfirmed + newlyUnconfirmed,
      remaining,
    });

    // One at a time: Bedrock rate-limits per project, and each email has one
    // recipient so nobody sees anyone else's address.
    for (const [i, r] of pending.entries()) {
      if (Date.now() >= deadline) return result(pending.length - i);

      const ref = mailRef(r.uid);
      const message = buildInviteEmail(r.data, appUrl, fromEmail);
      try {
        await ref.create({
          to: r.to,
          from: fromEmail,
          subject: message.subject,
          mode,
          status: "sending",
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } catch (err) {
        // Another call claimed this recipient since the check above.
        if ((err as { code?: unknown })?.code === ALREADY_EXISTS) continue;
        throw err;
      }

      let bedrockId: string;
      try {
        bedrockId = (
          await sendMail(apiKey, { from: fromEmail, to: r.to, ...message }, { mode, deadline })
        ).id;
      } catch (err) {
        const status = err instanceof BedrockError ? err.status : 0;
        const uncertain = !(err instanceof BedrockError) || err.uncertain;
        const reason = err instanceof Error ? err.message : String(err);

        // A bad address (400) or a provider rejection (422) only affects this
        // recipient: record it and go on.
        if (!uncertain && (status === 400 || status === 422)) {
          console.error(`Invite to ${r.uid} failed: ${reason}`);
          await record(ref, { status: "failed", error: reason });
          failed += 1;
          continue;
        }

        // Anything else affects every send, so stop. If Bedrock definitely did
        // not send (bad key, unknown domain, quota), release the claim so the
        // next run retries this recipient. If it may have sent, keep the claim.
        let note: string;
        if (uncertain) {
          await record(ref, { status: "unknown", error: reason });
          newlyUnconfirmed += 1;
          note = " This person's email may or may not have gone out, so it won't be resent automatically.";
        } else {
          try {
            await ref.delete();
            note = "";
          } catch (deleteErr) {
            console.error(`Could not release ${ref.id}:`, deleteErr);
            newlyUnconfirmed += 1;
            note = " One recipient is left marked as unconfirmed.";
          }
        }
        console.error(`Stopped sending invites after ${sent}: ${reason}`);
        throw new HttpsError(
          status === 429 ? "resource-exhausted" : uncertain ? "unavailable" : "failed-precondition",
          `Sent ${sent} email${sent === 1 ? "" : "s"}, then the mail service ` +
            `failed: ${reason}.${note} Sending again continues with everyone not yet emailed.`,
          result(pending.length - i - 1),
        );
      }

      await record(ref, { status: "sent", bedrockId });
      sent += 1;
    }

    return result(0);
  },
);

export const removeProfilePicture = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  try {
    console.log("removeProfilePicture body:", req.body);

    const caller = await authenticate(req, res);
    if (!caller) return;

    const { uid } = req.body;

    if (!uid) {
      res.status(400).send("Missing uid");
      return;
    }

    if (uid !== caller.uid && !caller.isAdmin) {
      res.status(403).send("You can only change your own profile picture.");
      return;
    }

    const bucket = admin.storage().bucket("for-all-ages-cdn");
    const filePath = `profile-pictures/${uid}`;
    const file = bucket.file(filePath);

    const [exists] = await file.exists();
    console.log("exists:", exists, "path:", filePath);

    if (!exists) {
      res.status(404).send("Profile picture not found");
      return;
    }

    await file.delete();

    res.status(200).json({ message: "Profile picture removed" });
  } catch (err) {
    console.error("Remove error:", err);
    res.status(500).send(`Remove failed: ${err}`);
  }
});

export const uploadProfilePicture = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  const caller = await authenticate(req, res);
  if (!caller) return;

  const bb = busboy({
    headers: req.headers,
    limits: { files: 1, fileSize: MAX_PROFILE_PICTURE_BYTES },
  });
  let uid: string | null = null;
  let fileBuffer: Buffer | null = null;
  let fileMimeType = "image/jpeg";
  let fileTooLarge = false;

  bb.on("field", (name: any, value: any) => {
    if (name === "uid") uid = value;
  });

  bb.on("file", (_: any, file: any, info: any) => {
    fileMimeType = info.mimeType;
    const chunks: Buffer[] = [];
    file.on("data", (chunk: any) => chunks.push(chunk));
    file.on("limit", () => {
      fileTooLarge = true;
    });
    file.on("end", () => {
      fileBuffer = Buffer.concat(chunks);
    });
  });

  bb.on("finish", async () => {
    console.log(
      "busboy finished, uid=",
      uid,
      "buffer length=",
      fileBuffer?.length,
    );
    if (!uid || !fileBuffer) {
      console.warn("missing uid or fileBuffer", { uid, fileBuffer });
      res.status(400).send("Missing uid or file.");
      return;
    }

    if (uid !== caller.uid && !caller.isAdmin) {
      res.status(403).send("You can only change your own profile picture.");
      return;
    }

    if (fileTooLarge) {
      res.status(413).send("File is too large (max 5 MB).");
      return;
    }

    if (!ALLOWED_IMAGE_TYPES.includes(fileMimeType)) {
      res.status(415).send("Only JPEG, PNG, WebP or GIF images are allowed.");
      return;
    }

    try {
      const bucket = admin.storage().bucket("for-all-ages-cdn");
      const file = bucket.file(`profile-pictures/${uid}`);

      // uniform bucket-level access is enabled for this bucket, which
      // prohibits setting per-object ACLs (the `public: true` flag you
      // were previously using).
      //
      // Instead, ensure that the bucket's IAM policy grants
      // `roles/storage.objectViewer` to `allUsers` (or whatever principal
      // you need) so that objects are publicly readable. If you want to
      // make a single object public programmatically you can still call
      // `await file.makePublic();` after saving, but it may be unnecessary
      // if the bucket is already globally readable.
      await file.save(fileBuffer, {
        metadata: { contentType: fileMimeType },
        // no `public: true` option when uniform access is on
      });
      // if you do need to ensure the specific object is publicly readable,
      // uncomment the next line. it will succeed under uniform access.
      // await file.makePublic();

      res.status(200).json({
        url: `https://storage.googleapis.com/for-all-ages-cdn/profile-pictures/${uid}`,
      });
    } catch (err) {
      console.error("Upload error:", err);
      // send the full error message back so the client can inspect it
      res.status(500).send(`Upload failed: ${err}`);
    }
  });

  const readable = new Readable();
  readable.push(req.rawBody);
  readable.push(null);
  readable.pipe(bb);
});
