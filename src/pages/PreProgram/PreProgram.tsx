import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./PreProgram.module.css";
import { useNavigate } from "react-router-dom";
import SearchIcon from "@mui/icons-material/Search";
import FilterListIcon from "@mui/icons-material/FilterList";
import SettingsIcon from "@mui/icons-material/Settings";
import AutorenewIcon from "@mui/icons-material/Autorenew";
import {
  auth,
  clearMatchingIndex,
  db,
  getUser,
  getUserOrNull,
  matchAll,
} from "../../firebase";
import {
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  type QueryDocumentSnapshot,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { commitInChunks, type BatchOp } from "../../utils/firestoreBatch";
import { isAdminRole, isSubadminRole } from "../../utils/roles";
import {
  collectPastPartners,
  isPastPair,
  readPastPartners,
} from "../../utils/pastPartners";
import {
  finalizeMatches,
  startProgram,
  subscribeToProgramState,
  unfinalizeMatches,
  type ProgramState,
} from "../../services/programState";
import type {
  BackendMatch,
  UI_Match,
  MatchStatus,
  FormResponse,
  Participant,
  Questions,
} from "../../types";
import SettingsPopup from "./SettingsPopup";
import ParticipantInfoPopup from "../Dashboard/components/ParticipantInfoPopup/ParticipantInfoPopup";

const DEFAULT_APPROVAL_THRESHOLD = 0.8; // 80%
const DEV_MODE = false; // true simulates End Program without touching Firestore

// Collections to wipe on End Program
const COLLECTIONS_TO_CLEAR = [
  "participants",
  "matches",
  "logs",
  "weeks",
  "waitlist",
];

// Participants an admin entered by hand (no Auth account). They can never log
// in to re-register, so End Program deletes them instead of keeping them.
function isManualEntryProfile(data: {
  isManualEntry?: unknown;
  hasAuthAccount?: unknown;
}): boolean {
  return data.isManualEntry === true || data.hasAuthAccount === false;
}

// True for Admin/Subadmin accounts, including participants promoted to Subadmin.
function isAdminProfile(data: { type?: unknown; role?: unknown }): boolean {
  return (
    data.type === "Admin" ||
    isAdminRole(typeof data.role === "string" ? data.role : null)
  );
}

// A match whose status an admin set by hand (approved or moved to pending, in
// this table or via Rematching). The threshold and Create Matches leave these
// alone. Older docs have no `manual` flag, so a hand approval is also
// recognised by its approvedBy name.
function isManualDecision(data: {
  manual?: unknown;
  status?: unknown;
  approvedBy?: unknown;
}) {
  if (data.manual === true) return true;
  return (
    data.status === "approved" &&
    typeof data.approvedBy === "string" &&
    data.approvedBy !== "" &&
    data.approvedBy !== "Auto-Approved"
  );
}

// The automatic decision for a match, from its stored similarity (a whole
// percentage, as shown in the table) and the threshold (a percentage). Create
// Matches, the threshold save and docs with no status all use this, so a
// match shown as 80% is decided the same way on every path.
function autoMatchStatus(
  similarityPct: number,
  thresholdPct: number,
): "approved" | "pending" {
  return similarityPct >= thresholdPct ? "approved" : "pending";
}

// Every field of the Participant type, in CSV column order. This drives the
// "Users" export so a column always appears even when every document happens
// to omit that field. The type check below fails to compile if a field is
// added to/removed from Participant in types.ts without updating this list.
const PARTICIPANT_EXPORT_FIELDS = [
  "id",
  "type",
  "userUid",
  "displayName",
  "firstName",
  "lastName",
  "email",
  "phoneNumber",
  "address",
  "user_type",
  "dateOfBirth",
  "pronouns",
  "heardAbout",
  "university", // only set for Subadmin accounts: the campus they manage
  "school", // a registrant's school answer, copied from FormResponse
  "participantOptIn",
  "preferenceScores",
  "status",
  "role",
  "hasAuthAccount",
  "isManualEntry",
  // Past participants keep their profile after End Program. An empty "type"
  // column marks one who hasn't registered for the current cohort.
  "pastPartners",
  "lastCohortEndedAt",
  "createdAt",
  "updatedAt",
] as const satisfies readonly (keyof Participant)[];

type _MissingParticipantExportFields =
  Exclude<
    keyof Participant,
    (typeof PARTICIPANT_EXPORT_FIELDS)[number]
  > extends never
    ? true
    : never;
const _assertAllParticipantFieldsExported: _MissingParticipantExportFields = true;
void _assertAllParticipantFieldsExported;

const PreProgram = () => {
  const [matches, setMatches] = useState<UI_Match[]>([]);
  const [search, setSearch] = useState("");
  const [matching, setMatching] = useState(false);
  const [programState, setProgramState] = useState<ProgramState | null>(null);
  const [programStateLoading, setProgramStateLoading] = useState(true);
  const [programStateError, setProgramStateError] = useState<string | null>(
    null,
  );
  const [startingProgram, setStartingProgram] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    "start" | "finalize" | "unfinalize" | "endProgram" | null
  >(null);

  // End Program state
  const [endConfirmText, setEndConfirmText] = useState("");
  const [endingProgram, setEndingProgram] = useState(false);
  const [endProgramError, setEndProgramError] = useState<string | null>(null);

  const [settingsPopup, setSettingsPopup] = useState(false);

  // Who each participant was paired with in earlier cohorts. Matching keeps
  // past pairs apart; an admin can still approve one, with a warning.
  const [pastPartnersById, setPastPartnersById] = useState<
    Map<string, string[]>
  >(new Map());
  const isPastPairRow = (m: UI_Match) =>
    !!m.participant1_id &&
    !!m.participant2_id &&
    isPastPair(m.participant1_id, m.participant2_id, pastPartnersById);

  const [statusFilterOpen, setStatusFilterOpen] = useState(false);
  const [selectedStatuses, setSelectedStatuses] = useState<MatchStatus[]>([]);

  const statusFilterRef = useRef<HTMLDivElement | null>(null);

  const [selectedUser, setSelectedUser] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [formResponses, setFormResponses] = useState<FormResponse | null>(null);
  const [formLoading, setFormLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const navigate = useNavigate();

  useEffect(() => {
    if (!selectedUser?.id) {
      setFormResponses(null);
      setFormLoading(false);
      setFormError(null);
      return;
    }

    setFormLoading(true);
    setFormError(null);

    const q = query(
      collection(db, "FormResponse"),
      where("uid", "==", selectedUser.id),
    );

    getDocs(q)
      .then((snapshot) => {
        if (snapshot.empty) {
          setFormResponses(null);
        } else {
          const doc = snapshot.docs[0].data() as FormResponse;
          setFormResponses(doc);
        }
      })
      .catch((err) => {
        console.error("Failed to load form responses", err);
        setFormError("Could not load form responses.");
      })
      .finally(() => {
        setFormLoading(false);
      });
  }, [selectedUser]);

  const sortMatches = (list: UI_Match[]) => {
    const order: Record<MatchStatus, number> = {
      Pending: 1,
      "No Match": 2,
      Approved: 3,
    };
    return [...list].sort((a, b) => order[a.status] - order[b.status]);
  };

  useEffect(() => {
    const unsubscribe = subscribeToProgramState(
      (state) => {
        setProgramState(state);
        setProgramStateLoading(false);
      },
      (err) => {
        console.error("Failed to subscribe to program state", err);
        setProgramStateError("Unable to load program state.");
        setProgramStateLoading(false);
      },
    );

    return unsubscribe;
  }, []);

  /**
   * Convert backend match results into UI_Match pair rows. Unmatched
   * participants aren't stored, and loadMatches rebuilds their rows afterwards.
   */
  const convertMatches = async (
    rawMatches: BackendMatch[],
  ): Promise<UI_Match[]> => {
    // matchAll can return IDs whose participant doc no longer exists (e.g. a
    // stale vector in Pinecone). Skip those pairs; any other read error
    // propagates so the run fails instead of silently dropping real pairs.
    const findUser = async (uid: string) => {
      const user = await getUserOrNull(uid);
      if (!user) {
        console.warn(`Skipping match result for missing participant ${uid}`);
      }
      return user;
    };

    const approvalThreshold =
      programState?.autoApprovalThreshold ?? DEFAULT_APPROVAL_THRESHOLD * 100;

    const pairRows: UI_Match[] = [];

    await Promise.all(
      rawMatches.map(async (m) => {
        const [u1, u2] = await Promise.all([
          findUser(m.studentId),
          findUser(m.seniorId),
        ]);
        if (!u1 || !u2) return;

        const pct = Math.round(m.scores.finalScore * 100);

        // Decide from the stored, rounded score so the threshold save
        // (updateMatchStatuses) reaches the same decision later.
        const status: MatchStatus =
          autoMatchStatus(pct, approvalThreshold) === "approved"
            ? "Approved"
            : "Pending";

        pairRows.push({
          name1: u1.displayName,
          name2: u2.displayName,
          participant1_id: u1.userUid,
          participant2_id: u2.userUid,
          confidence: pct,
          status,
          score: m.scores.finalScore,
          approvedBy: status === "Approved" ? "Auto-Approved" : "",
        });
      }),
    );

    return pairRows;
  };

  // Read as a value, not from the programState object, so loadMatches is
  // rebuilt (and the table reloaded) only when the threshold itself changes.
  const savedApprovalThreshold =
    programState?.autoApprovalThreshold ?? DEFAULT_APPROVAL_THRESHOLD * 100;

  // Each load takes a number; a load that finishes after a newer one started
  // (e.g. the default-threshold load on mount, superseded once the saved
  // threshold arrives) drops its result instead of overwriting the table.
  const loadSeqRef = useRef(0);

  const loadMatches = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const isStale = () => seq !== loadSeqRef.current;
    const matchesRef = collection(db, "matches");
    const snap = await getDocs(matchesRef);

    const loadedPairs: UI_Match[] = [];
    const matchedIds = new Set<string>();

    if (!snap.empty) {
      const pairRows: UI_Match[] = await Promise.all(
        snap.docs.map(async (d) => {
          const data = d.data() as {
            participant1_id?: string;
            participant2_id?: string;
            similarity?: number;
            status?: string;
            approvedBy?: string;
          };
          const p1 = data.participant1_id ?? "";
          const p2 = data.participant2_id ?? "";
          const similarity = data.similarity ?? 0;

          matchedIds.add(p1);
          matchedIds.add(p2);

          // A match can outlive a deleted participant. Show it with a
          // placeholder name so an admin can separate it, instead of failing
          // the whole table.
          const [u1, u2] = await Promise.all([
            getUserOrNull(p1),
            getUserOrNull(p2),
          ]);

          const rawStatus = (data.status as string | undefined) || "";

          let status: MatchStatus;
          if (rawStatus === "approved") {
            status = "Approved";
          } else if (rawStatus === "pending") {
            status = "Pending";
          } else {
            status =
              autoMatchStatus(similarity, savedApprovalThreshold) ===
              "approved"
                ? "Approved"
                : similarity > 0
                  ? "Pending"
                  : "No Match";
          }

          const approvedBy = (data.approvedBy as string | undefined) ?? "";

          return {
            name1: u1?.displayName ?? "Deleted participant",
            name2: u2?.displayName ?? "Deleted participant",
            participant1_id: p1,
            participant2_id: p2,
            confidence: similarity,
            status,
            score: similarity / 100,
            matchId: d.id,
            approvedBy,
          };
        }),
      );

      loadedPairs.push(...pairRows);
    }

    // Now find any participants with NO match at all (like rematching page)
    const participantsRef = collection(db, "participants");
    const participantsSnap = await getDocs(participantsRef);

    // Fetch waitlisted IDs to exclude from unmatched rows
    const waitlistSnap = await getDocs(collection(db, "waitlist"));
    const waitlistedIds = new Set(waitlistSnap.docs.map((d) => d.id));
    if (isStale()) return;

    const unmatchedRows: UI_Match[] = [];
    const pastPartners = new Map<string, string[]>();

    participantsSnap.forEach((pDoc) => {
      const partners = readPastPartners(pDoc.data());
      if (partners.length > 0) pastPartners.set(pDoc.id, partners);
    });
    setPastPartnersById(pastPartners);

    participantsSnap.forEach((pDoc) => {
      const data = pDoc.data() as {
        displayName?: string | null;
        name?: string | null;
        fullName?: string | null;
        user_type?: string | null;
        userType?: string | null;
      };
      const id = pDoc.id;
      if (matchedIds.has(id)) return;
      if (waitlistedIds.has(id)) return;
      const displayName =
        data.displayName ?? data.name ?? data.fullName ?? "Unnamed participant";
      // Registration stores lowercase "student" / "adult"; compare
      // case-insensitively. End Program deletes user_type, so a past
      // participant who hasn't re-registered gets no row.
      const userType = String(data.user_type ?? data.userType ?? "")
        .trim()
        .toLowerCase();
      if (userType === "student") {
        unmatchedRows.push({
          name1: displayName,
          name2: "No match yet",
          participant1_id: id,
          participant2_id: null,
          confidence: undefined,
          status: "No Match",
          score: 0,
        });
      } else if (userType === "adult" || userType === "senior") {
        unmatchedRows.push({
          name1: "No match yet",
          name2: displayName,
          participant1_id: null,
          participant2_id: id,
          confidence: undefined,
          status: "No Match",
          score: 0,
        });
      }
    });

    const combined = [...loadedPairs, ...unmatchedRows];
    if (combined.length === 0) {
      setMatches([]);
      return;
    }

    const sorted = sortMatches(combined);
    setMatches(sorted);
  }, [savedApprovalThreshold]);

  useEffect(() => {
    loadMatches();
  }, [loadMatches]);

  const [banner, setBanner] = useState<{
    message: string;
    type: "success" | "error" | "warning";
  } | null>(null);

  const getConfidenceCategory = (confidence?: number) => {
    if (confidence == null) return null;
    if (confidence > 80) return "high";
    if (confidence > 50) return "medium";
    return "low";
  };

  /**
   * Replace the given match docs with the new list. New matches are written
   * before the old ones are deleted (in chunks under Firestore's 500-op batch
   * limit), so a failure part-way leaves extra matches rather than none, and
   * re-running Create Matches cleans them up.
   */
  const storeMatches = async (
    list: UI_Match[],
    docsToReplace: QueryDocumentSnapshot[],
  ) => {
    const colRef = collection(db, "matches");
    const ops: BatchOp[] = [];

    list.forEach((m) => {
      // Skip unmatched rows (no Firestore doc)
      if (m.status === "No Match" || !m.participant1_id || !m.participant2_id) {
        return;
      }

      const data = {
        participant1_id: m.participant1_id,
        participant2_id: m.participant2_id,
        similarity: m.confidence,
        status: m.status === "Approved" ? "approved" : "pending",
        approvedBy: m.approvedBy ?? "",
      };
      ops.push((batch) => batch.set(doc(colRef), data));
    });

    docsToReplace.forEach((d) => ops.push((batch) => batch.delete(d.ref)));

    await commitInChunks(db, ops);
    console.log("Matches stored successfully.");
  };

  const updateMatchStatuses = async (newThreshold: number) => {
    try {
      const matchesRef = collection(db, "matches");
      const snap = await getDocs(matchesRef);

      if (snap.empty) {
        console.log("No matches to update");
        return;
      }

      const ops: BatchOp[] = [];

      snap.docs.forEach((matchDoc) => {
        const data = matchDoc.data();

        // Leave matches an admin approved or moved to pending by hand alone;
        // the threshold only governs automatic decisions.
        if (isManualDecision(data)) return;

        const similarity = data.similarity ?? 0;
        const currentStatus = data.status;
        const currentApprovedBy = data.approvedBy ?? "";

        const newStatus = autoMatchStatus(similarity, newThreshold);
        const shouldClearApprovedBy =
          newStatus !== "approved" && currentApprovedBy;

        if (newStatus !== currentStatus || shouldClearApprovedBy) {
          const update = {
            status: newStatus,
            approvedBy:
              newStatus === "approved"
                ? currentApprovedBy || "Auto-Approved"
                : "",
          };
          ops.push((batch) => batch.update(matchDoc.ref, update));
        }
      });

      if (ops.length > 0) {
        await commitInChunks(db, ops);
        console.log(`Updated status for ${ops.length} matches`);
      } else {
        console.log("No matches needed status updates");
      }

      // Reload matches to reflect changes in UI
      await loadMatches();
    } catch (error) {
      console.error("Error updating match statuses:", error);
    }
  };

  const handleMatch = async () => {
    setMatching(true);
    try {
      // Matches an admin decided on by hand are kept, and their participants
      // are left out of this run. Everything else is replaced.
      const existingSnap = await getDocs(collection(db, "matches"));
      const manualDocs = existingSnap.docs.filter((d) =>
        isManualDecision(d.data()),
      );
      const docsToReplace = existingSnap.docs.filter(
        (d) => !isManualDecision(d.data()),
      );

      if (existingSnap.size > 0) {
        const confirmed = window.confirm(
          `Create Matches will replace ${docsToReplace.length} existing match(es). ` +
            `${manualDocs.length} match(es) an admin approved or set to pending by hand will be kept. Continue?`,
        );
        if (!confirmed) return;
      }

      const excludeIds = manualDocs
        .flatMap((d) => [d.data().participant1_id, d.data().participant2_id])
        .filter((id): id is string => typeof id === "string" && id !== "");

      const res = await matchAll({ excludeIds });
      const converted = await convertMatches(res.result.matches);

      if (converted.length === 0) {
        throw new Error("Matching returned no pairs with existing participant records.");
      }

      await storeMatches(converted, docsToReplace);
      // Reload so the table shows kept manual matches alongside the new ones.
      await loadMatches();
    } catch (err) {
      console.error("Error creating matches:", err);
      setBanner({
        message: err instanceof Error && err.message.trim() ? err.message : "Failed to create matches. Please try again.",
        type: "error",
      });
    } finally {
      setMatching(false);
    }
  };

  // handlers for program state buttons
  const handleStartProgram = async () => {
    try {
      setProgramStateError(null);
      setStartingProgram(true);
      await startProgram();
    } catch (err) {
      console.error("Failed to start program", err);
      setProgramStateError("Failed to start the program. Please try again.");
    } finally {
      setStartingProgram(false);
      setConfirmAction(null);
    }
  };

  const handleFinalizeMatches = async () => {
    try {
      setProgramStateError(null);
      setFinalizing(true);
      await finalizeMatches();
    } catch (err) {
      console.error("Failed to finalize matches", err);
      setProgramStateError("Failed to finalize matches. Please try again.");
    } finally {
      setFinalizing(false);
      setConfirmAction(null);
    }
  };

  const handleUnfinalizeMatches = async () => {
    try {
      setProgramStateError(null);
      setFinalizing(true);
      await unfinalizeMatches();
    } catch (err) {
      console.error("Failed to unlock matches", err);
      setProgramStateError("Failed to unlock matches. Please try again.");
    } finally {
      setFinalizing(false);
      setConfirmAction(null);
    }
  };

  // ── Export Data ──────────────────────────────────────────────────────────────

  /**
   * Fetch all collections and export them as individual CSV blobs zipped into
   * one download. For simplicity (no zip dependency) we export each collection
   * as a separate CSV download.
   */
  const handleExportData = async () => {
    try {
      const exportCollections = ["participants", "matches", "logs", "weeks"];

      const escapeCell = (val: unknown): string => {
        if (val === null || val === undefined) return "";
        const str = typeof val === "object" ? JSON.stringify(val) : String(val);
        if (str.includes(",") || str.includes('"') || str.includes("\n")) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      };

      const formatCell = (val: unknown): unknown => {
        if (Array.isArray(val)) return val.join("; ");
        if (val && typeof val === "object" && "toDate" in val) {
          return (val as { toDate: () => Date }).toDate().toISOString();
        }
        return val;
      };

      // Dynamic per-program questions (e.g. "what school do you attend") are
      // answered during registration but stored in a sibling FormResponse doc
      // (id === participant id), not on the Participant doc itself. Without
      // this join those answers - including the participant's actual school -
      // are silently absent from the export.
      const formResponseSnap = await getDocs(collection(db, "FormResponse"));
      const formAnswersById = new Map<string, Map<string, unknown>>();
      const formQuestionTitles: string[] = [];
      const seenTitles = new Set<string>();
      formResponseSnap.docs.forEach((d) => {
        const { questions = [] } = d.data() as FormResponse;
        formAnswersById.set(
          d.id,
          new Map(questions.map((q: Questions) => [q.title, q.answer])),
        );
        for (const q of questions) {
          if (!seenTitles.has(q.title)) {
            seenTitles.add(q.title);
            formQuestionTitles.push(q.title);
          }
        }
      });

      // Flattens a participant doc into exactly the columns in
      // PARTICIPANT_EXPORT_FIELDS, so every Participant field always appears
      // regardless of which fields happen to be set on a given document, plus
      // one form_<title> column per distinct dynamic form question answered
      // by any participant.
      const flattenParticipant = (
        row: Record<string, unknown>,
      ): Record<string, unknown> => {
        const flat: Record<string, unknown> = {};
        for (const key of PARTICIPANT_EXPORT_FIELDS) {
          const val = row[key];
          if (key === "address") {
            const addr = (val && typeof val === "object" ? val : {}) as Record<
              string,
              unknown
            >;
            flat["address_line1"] = addr.line1 ?? "";
            flat["address_line2"] = addr.line2 ?? "";
            flat["address_city"] = addr.city ?? "";
            flat["address_state"] = addr.state ?? "";
            flat["address_postalCode"] = addr.postalCode ?? "";
            flat["address_country"] = addr.country ?? "";
          } else if (key === "preferenceScores") {
            const scores = (
              val && typeof val === "object" ? val : {}
            ) as Record<string, unknown>;
            flat["preferenceScore_q1"] = scores.q1 ?? "";
            flat["preferenceScore_q2"] = scores.q2 ?? "";
            flat["preferenceScore_q3"] = scores.q3 ?? "";
          } else {
            flat[key] = formatCell(val);
          }
        }

        const answers = formAnswersById.get(row.id as string);
        for (const title of formQuestionTitles) {
          flat[`form_${title}`] = formatCell(answers?.get(title) ?? "");
        }

        return flat;
      };

      for (const colName of exportCollections) {
        const snap = await getDocs(collection(db, colName));
        if (snap.empty) continue;

        let rows: Array<Record<string, unknown>> = snap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        }));

        if (colName === "participants") {
          rows = rows.map(flattenParticipant);
        }

        const allKeys = Array.from(
          new Set(rows.flatMap((r) => Object.keys(r))),
        );

        const csvLines = [
          allKeys.map(escapeCell).join(","),
          ...rows.map((r) => allKeys.map((k) => escapeCell(r[k])).join(",")),
        ];

        const blob = new Blob([csvLines.join("\n")], {
          type: "text/csv;charset=utf-8;",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${colName}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      console.error("Export failed:", err);
    }
  };

  const handleEndProgram = async () => {
    if (endConfirmText.toLowerCase() !== "confirm") return;

    try {
      setEndProgramError(null);
      setEndingProgram(true);

      if (DEV_MODE) {
        // Simulate the operation without touching Firestore
        console.log(
          "[DEV_MODE] End Program triggered. Would have recorded pastPartners " +
            "from this cohort's matches, kept participant profiles (clearing type, " +
            "user_type and capacityDecision), deleted manual-entry " +
            "participants, and cleared:",
          COLLECTIONS_TO_CLEAR.filter((c) => c !== "participants"),
        );
        console.log("[DEV_MODE] Would have reset config/programState to:", {
          matches_final: false,
          started: false,
          updatedAt: "serverTimestamp()",
          week: 0,
        });
        await new Promise((res) => setTimeout(res, 800)); // simulate async delay
        setMatches([]);
        setConfirmAction(null);
        setEndConfirmText("");
        return;
      }

      // Every step below is safe to repeat (arrayUnion, deleteField and
      // deletes are idempotent), so if anything fails the admin can just
      // retry. Order matters: past partners are read from "matches", so they
      // are recorded before that collection is cleared.

      // 1. Record this cohort's pairs on both participants so matching never
      // pairs them again. Once matches are final, participants saw their
      // match whatever its status, so every pair counts; before that, only
      // approved ones do. A participant whose doc is gone
      // (deleted account) is skipped: update() would throw, and a merge would
      // recreate a doc for a deleted user.
      const matchesSnap = await getDocs(collection(db, "matches"));
      const pastPartners = collectPastPartners(
        matchesSnap.docs.map((d) => d.data()),
        { includeUnapproved: programState?.matches_final === true },
      );
      const participantsBefore = await getDocs(collection(db, "participants"));
      const existingIds = new Set(participantsBefore.docs.map((d) => d.id));
      const pastPartnerOps: BatchOp[] = [];
      for (const [uid, partners] of pastPartners) {
        if (!existingIds.has(uid)) continue;
        pastPartnerOps.push((batch) =>
          batch.update(doc(db, "participants", uid), {
            pastPartners: arrayUnion(...partners),
          }),
        );
      }
      await commitInChunks(db, pastPartnerOps);

      // 2. Clear each collection (Firestore has no "delete collection" API),
      // chunked under the 500-op batch limit. Participant profiles are kept
      // but drop out of the cohort; see below.
      for (const colName of COLLECTIONS_TO_CLEAR) {
        const snap = await getDocs(collection(db, colName));
        const ops = snap.docs.map((d): BatchOp | null => {
          // Admin and sub-admin profiles also live in "participants"; keep them
          // so admins aren't locked out of the app after the reset. A
          // sub-admin who participated drops their cohort placement (their
          // vector is cleared below) and goes back to type "Admin", so they
          // re-register next cohort if they're opted in.
          if (colName === "participants" && isAdminProfile(d.data())) {
            const data = d.data();
            // A sub-admin who took part this cohort stays opted in, so they're
            // asked to register again. This also covers sub-admins promoted
            // before participantOptIn existed.
            const participatedAsSubadmin =
              data.type === "Participant" &&
              isSubadminRole(typeof data.role === "string" ? data.role : null);
            return (batch) =>
              batch.update(d.ref, {
                type: "Admin",
                user_type: deleteField(),
                capacityDecision: deleteField(),
                ...(participatedAsSubadmin && { participantOptIn: true }),
              });
          }
          if (colName === "participants" && !isManualEntryProfile(d.data())) {
            const data = d.data();
            // Already out of the cohort (a repeat run, or someone who didn't
            // come back last time): leave it, so lastCohortEndedAt keeps the
            // end of the last cohort they were actually in.
            if (
              data.type == null &&
              data.user_type == null &&
              data.capacityDecision == null
            ) {
              return null;
            }
            // Keep the profile (name, contact info, pastPartners, ...) so a
            // returning participant re-registers with their answers prefilled.
            // Removing type and user_type takes them out of this cohort
            // everywhere: gates, PreProgram, Rematching and matching all key
            // off those fields.
            return (batch) =>
              batch.update(d.ref, {
                type: deleteField(),
                user_type: deleteField(),
                capacityDecision: deleteField(),
                lastCohortEndedAt: serverTimestamp(),
              });
          }
          // Manual-entry participants can't log in to re-register, so they
          // are still deleted, as are all docs in the other collections.
          return (batch) => batch.delete(d.ref);
        });
        await commitInChunks(
          db,
          ops.filter((op): op is BatchOp => op !== null),
        );
      }

      // 3. Clear last cohort's vectors. If this fails, the admin can retry;
      // re-registering upserts a fresh vector anyway.
      await clearMatchingIndex();

      // 4. Reset config doc
      const configRef = doc(db, "config", "programState");
      await setDoc(
        configRef,
        {
          matches_final: false,
          started: false,
          accepting_registrations: false, // begins the registration edit period
          updatedAt: serverTimestamp(),
          week: 0,
          currentParticipants: 0,
        },
        { merge: true },
      );

      // Clear local state
      setMatches([]);
      setConfirmAction(null);
      setEndConfirmText("");
    } catch (err) {
      console.error("Failed to end program:", err);
      setEndProgramError("Something went wrong. Please try again.");
    } finally {
      setEndingProgram(false);
    }
  };

  const handleStatusChange = async (
    matchId: string | undefined,
    newStatus: MatchStatus | "Separate",
  ) => {
    const match = matches.find((m) => m.matchId === matchId);

    if (!match || match.status === "No Match") return;

    // Updates below go through setMatches(current => ...) because the
    // approve path awaits first: a copy of `matches` taken here would undo
    // any change made to another row in the meantime.
    const isThisRow = (m: UI_Match) =>
      match.matchId ? m.matchId === match.matchId : m === match;

    // The table updates before the write; if the write fails this puts the
    // row back so the table never shows a change Firestore doesn't have.
    let rollback: (() => void) | null = null;

    try {
      let adminName = "Unknown Admin";

      if (newStatus === "Approved") {
        const currentUid = auth.currentUser?.uid;
        if (currentUid) {
          const adminUser = await getUser(currentUid);
          adminName = adminUser.displayName ?? "Unknown Admin";
        }
      }

      if (newStatus === "Separate") {
        if (!match.matchId) return;

        const newUnmatchedStudent: UI_Match = {
          name1: match.name1,
          name2: "No match yet",
          participant1_id: match.participant1_id,
          participant2_id: null,
          confidence: undefined,
          status: "No Match",
          score: 0,
          approvedBy: "",
        };

        const newUnmatchedSenior: UI_Match = {
          name1: "No match yet",
          name2: match.name2,
          participant1_id: null,
          participant2_id: match.participant2_id,
          confidence: undefined,
          status: "No Match",
          score: 0,
          approvedBy: "",
        };

        setMatches((current) =>
          sortMatches([
            ...current.filter((m) => m.matchId !== match.matchId),
            newUnmatchedStudent,
            newUnmatchedSenior,
          ]),
        );
        // Remove only the two "No match yet" rows this action added, and
        // put the pair back only if a reload hasn't already brought it back.
        rollback = () =>
          setMatches((current) => {
            const kept = current.filter(
              (m) => m !== newUnmatchedStudent && m !== newUnmatchedSenior,
            );
            return kept.some((m) => m.matchId === match.matchId)
              ? sortMatches(kept)
              : sortMatches([...kept, match]);
          });

        const deleteMatchRef = doc(db, "matches", match.matchId);
        await deleteDoc(deleteMatchRef);

        setBanner({
          message: "Match separated successfully.",
          type: "success",
        });
        setTimeout(() => setBanner(null), 3000);
        return;
      }

      // Copy the row rather than mutate the object held in state.
      const changedMatch: UI_Match = {
        ...match,
        status: newStatus,
        approvedBy: newStatus === "Approved" ? adminName : "",
      };
      setMatches((current) =>
        sortMatches(current.map((m) => (isThisRow(m) ? changedMatch : m))),
      );
      rollback = () =>
        setMatches((current) =>
          sortMatches(current.map((m) => (m === changedMatch ? match : m))),
        );

      if (!match.matchId) return;

      const matchRef = doc(db, "matches", match.matchId);
      const firestoreStatus = newStatus === "Approved" ? "approved" : "pending";

      await updateDoc(matchRef, {
        status: firestoreStatus,
        approvedBy: newStatus === "Approved" ? adminName : "",
        // Marks an admin's decision so the threshold and Create Matches
        // don't override it.
        manual: true,
      });

      if (newStatus === "Approved" && isPastPairRow(match)) {
        setBanner({
          message:
            "Match approved. Note: these two were partners in a previous cohort.",
          type: "warning",
        });
        setTimeout(() => setBanner(null), 6000);
        return;
      }

      setBanner({
        message: `Match marked as ${newStatus} successfully.`,
        type: "success",
      });
      setTimeout(() => setBanner(null), 3000);
    } catch (err) {
      console.error("Failed to update match status:", err);
      rollback?.();
      setBanner({
        message: "Failed to update match status.",
        type: "error",
      });
      setTimeout(() => setBanner(null), 3000);
    }
  };

  const filteredMatches = matches.filter((m) => {
    const searchValue = search.toLowerCase();
    const matchesSearch =
      m.name1.toLowerCase().includes(searchValue) ||
      m.name2.toLowerCase().includes(searchValue);

    const matchesStatus =
      selectedStatuses.length === 0 || selectedStatuses.includes(m.status);

    return matchesSearch && matchesStatus;
  });

  useEffect(() => {
    if (!statusFilterOpen) return;

    const handleClickOutside = (event: MouseEvent | TouchEvent) => {
      if (!statusFilterRef.current) return;
      if (!statusFilterRef.current.contains(event.target as Node)) {
        setStatusFilterOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
    };
  }, [statusFilterOpen]);

  // global bools for program state
  const matchesFinalized = programState?.matches_final ?? false;

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div className={styles.searchContainer}>
          <SearchIcon className={styles.searchIcon} />
          <input
            type="text"
            placeholder="Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={styles.searchInput}
          />
        </div>

        <div className={styles.buttonGroup}>
          <button
            onClick={() => setSettingsPopup(true)}
            className={styles.adminBtn}
          >
            <SettingsIcon className={styles.icon} />
            Program Settings
          </button>

          <button
            onClick={handleMatch}
            className={styles.rematchBtn}
            disabled={matching || matchesFinalized}
          >
            <AutorenewIcon className={styles.icon} />
            {matchesFinalized
              ? "Matches Locked"
              : matching
                ? "Creating..."
                : "Create Matches"}
          </button>

          <button
            className={styles.adminBtn}
            onClick={() => navigate("/admin/rematching")}
            disabled={matchesFinalized}
          >
            Manual Rematch
          </button>
          <button className={styles.exportBtn} onClick={handleExportData}>
            Export Data
          </button>
        </div>
        {programStateError && (
          <div className={styles.stateError}>{programStateError}</div>
        )}
      </div>
      {banner && (
        <div className={`${styles.banner} ${styles[banner.type]}`}>
          {banner.message}
        </div>
      )}

      {/* ── Match Table ── */}
      <div className={styles.container}>
        <div className={styles.filterBar} ref={statusFilterRef}>
          <button
            type="button"
            className={styles.filterButton}
            onClick={() => setStatusFilterOpen((open) => !open)}
          >
            <FilterListIcon className={styles.filterIcon} />
            <span>Filter by pair status</span>
          </button>

          {statusFilterOpen && (
            <div className={styles.filterPopover}>
              {(["No Match", "Pending", "Approved"] as MatchStatus[]).map(
                (status) => (
                  <label key={status} className={styles.filterOption}>
                    <input
                      type="checkbox"
                      checked={selectedStatuses.includes(status)}
                      onChange={() =>
                        setSelectedStatuses((prev) =>
                          prev.includes(status)
                            ? prev.filter((s) => s !== status)
                            : [...prev, status],
                        )
                      }
                    />
                    <span>{status}</span>
                  </label>
                ),
              )}
              <button
                type="button"
                className={styles.clearFilterButton}
                onClick={() => setSelectedStatuses([])}
              >
                Clear filters
              </button>
            </div>
          )}
        </div>

        <table className={styles.table}>
          <thead>
            <tr>
              <th>Student</th>
              <th>Older Adult</th>
              <th>Final Score %</th>
              <th>Status</th>
              <th>Approved By</th>
            </tr>
          </thead>
          <tbody>
            {filteredMatches.length === 0 ? (
              <tr>
                <td colSpan={5} className={styles.empty}>
                  No matches yet.
                </td>
              </tr>
            ) : (
              filteredMatches.map((m, i) => (
                <tr key={i}>
                  <td>
                    {m.participant1_id ? (
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedUser({
                            id: m.participant1_id!,
                            name: m.name1,
                          })
                        }
                        className={styles.nameButton}
                      >
                        {m.name1}
                      </button>
                    ) : (
                      m.name1
                    )}
                  </td>
                  <td>
                    {m.participant2_id ? (
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedUser({
                            id: m.participant2_id!,
                            name: m.name2,
                          })
                        }
                        className={styles.nameButton}
                      >
                        {m.name2}
                      </button>
                    ) : (
                      m.name2
                    )}
                  </td>
                  <td>
                    {m.confidence != null ? (
                      <span
                        className={`${styles.score} ${
                          getConfidenceCategory(m.confidence) === "high"
                            ? styles.high
                            : getConfidenceCategory(m.confidence) === "medium"
                              ? styles.medium
                              : styles.low
                        }`}
                      >
                        {m.confidence}%{" "}
                        {getConfidenceCategory(m.confidence) === "high"
                          ? "High"
                          : getConfidenceCategory(m.confidence) === "medium"
                            ? "Medium"
                            : "Low"}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    {m.status === "No Match" ? (
                      <span className={`${styles.noMatch}`}>No Match</span>
                    ) : (
                      <select
                        value={m.status}
                        disabled={matchesFinalized}
                        onChange={(e) =>
                          handleStatusChange(
                            m.matchId,
                            e.target.value as MatchStatus | "Separate",
                          )
                        }
                        className={`${styles.status} ${
                          m.status === "Approved"
                            ? styles.approved
                            : styles.pending
                        }`}
                      >
                        <option value="Pending">Pending</option>
                        <option value="Approved">Approved</option>
                        <option value="Separate">Separate</option>
                      </select>
                    )}
                    {isPastPairRow(m) && (
                      <span
                        className={styles.pastPartnerTag}
                        title="These two were partners in a previous cohort."
                      >
                        Past partners
                      </span>
                    )}
                  </td>
                  <td>{m.approvedBy || "—"}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <SettingsPopup
        isOpened={settingsPopup}
        close={() => {
          setSettingsPopup(false);
        }}
        program={programState}
        setProgram={setProgramState}
        onThresholdChange={updateMatchStatuses}
        programStateLoading={programStateLoading}
        startingProgram={startingProgram}
        finalizing={finalizing}
        endingProgram={endingProgram}
        confirmAction={confirmAction}
        setConfirmAction={setConfirmAction}
        endConfirmText={endConfirmText}
        setEndConfirmText={setEndConfirmText}
        endProgramError={endProgramError}
        setEndProgramError={setEndProgramError}
        onStartProgram={handleStartProgram}
        onFinalizeMatches={handleFinalizeMatches}
        onUnfinalizeMatches={handleUnfinalizeMatches}
        onEndProgram={handleEndProgram}
        onExportData={handleExportData}
      ></SettingsPopup>

      {selectedUser ? (
        <ParticipantInfoPopup
          userName={selectedUser.name}
          onClose={() => setSelectedUser(null)}
          formResponses={formResponses}
          loading={formLoading}
          error={formError}
        />
      ) : null}
    </div>
  );
};

export default PreProgram;
