import type { Timestamp } from "firebase/firestore";

export type Role = "Admin" | "Subadmin";

export type UserType = "student" | "adult";

export interface User {
  email: string;
  name: string;
  role: Role;
}

/** Address shape for participant documents (Firestore) */
export interface RawAddress {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

/** Preference scores (q1–q3) used in participant docs and rematching */
export interface PreferenceScores {
  q1?: number;
  q2?: number;
  q3?: number;
}

/** Participant document shape - stores only basic info (Firestore-friendly; all fields optional) */
export interface Participant {
    id?: string
    type?: "Participant"
    userUid?: string
    displayName?: string | null
    firstName?: string | null
    lastName?: string | null
    email?: string | null
    phoneNumber?: string | null
    address?: RawAddress | null
    user_type?: UserType | string
    dateOfBirth?: string | null
    pronouns?: string | null
    heardAbout?: string | null
    university?: string | null
    /** Student's school from registration; used for sub-admin campus rosters. */
    school?: string | null
    /** Sub-admin only: also registers and is matched as a participant. */
    participantOptIn?: boolean
    preferenceScores?: PreferenceScores | null
    status?: string | null
    role?: Role | "Participant" | null
    hasAuthAccount?: boolean
    isManualEntry?: boolean
    /** Uids of everyone this participant was paired with in earlier cohorts. */
    pastPartners?: string[]
    /** Set by an admin to stop the returning-participant registration emails. */
    emailOptOut?: boolean
    /** When End Program last moved this profile out of a cohort. */
    lastCohortEndedAt?: Timestamp | null
    createdAt?: Timestamp | null
    updatedAt?: Timestamp | null
}

export type ParticipantDoc = Partial<Participant>;

export type ParticipantProfile = Pick<
  Participant,
  "displayName" | "firstName" | "lastName"
>;

/** Question response for FormResponse collection */
export interface Questions {
  title: string;
  type: QuestionType;
  answer: string | number;
  /** The question's options when it was answered (absent on older entries). */
  options?: string[];
  /** A Slider's range when it was answered (absent on older entries). */
  min?: number;
  max?: number;
}

/** FormResponse document - stores all non-basic questions */
export interface FormResponse {
  uid: string; // user uid
  questions: Questions[];
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

/** Participant view for rematching page (participants-test2 collection) */
export interface RematchingParticipant {
  id: string;
  userUid: string;
  type: UserType;
  name: string;
  interestsText: string;
  school?: string;
  preferenceScores?: PreferenceScores;
  pronouns?: string | null;
  matchableAnswers?: Record<string, string | number>;
  /** Uids this participant was paired with in earlier cohorts. */
  pastPartners?: string[];
}

export interface SurveyResponse {
  question: string;
  answer: string;
}

export interface Survey {
  participant_id: string;
  responses: SurveyResponse[];
}

export interface Match {
    participant1_id: string
    participant2_id: string
    similarity: number
}

export interface Week {
  week: number; // 1-20, acts as primary key
  calls: string[]; // Array of match_ids (document IDs)
}

export interface Logs {
  week: number;
  uid: string;
  duration: number;
  rating: number;
  concerns: string;
}

/** Log document with Firestore document id */
export type LogWithId = Logs & { id: string };

/** Admin list row (participant doc with required id and name) */
export interface AdminRecord {
  id: string;
  name: string;
  role: Role | "Participant";
  email: string;
  phoneNumber?: string | null;
  address?: string | null;
  user_type?: string | null;
  status?: string | null;
  university?: string | null;
  /** True once registration finished (participant doc has type "Participant"). */
  registered?: boolean;
  /**
   * A past participant whose profile End Program kept and who hasn't
   * registered for the current cohort yet.
   */
  returning?: boolean;
  participantOptIn?: boolean;
  /** UI hint only: false for manual-entry participants, who can't log in. The server checks Auth itself. */
  hasAuthAccount?: boolean;
}

/** Banner message for success/error feedback */
export interface BannerState {
  type: "success" | "error";
  message: string;
}

/** Program config document (Firestore config/programState) */
export interface ProgramState {
    started: boolean
    matches_final: boolean
    startDate?: string | null
    maxParticipants: number
    currentParticipants: number
    numWeeks: number
    autoApprovalThreshold?: number
    accepting_registrations: boolean
    /** When registration was last opened; set by Open Registration. */
    registrationOpenedAt?: Timestamp | null
}

/** PreProgram match row status */
export type MatchStatus = "Pending" | "Approved" | "No Match";


/** Tag variant for person/assignment display */
export type PersonTagVariant = "rose" | "green" | "gold";

/** Assignment of names to a day slot (AdminDashboard) */
export interface PersonAssignment {
  names: string[];
  variant?: PersonTagVariant;
  matchId?: string;
}

/** Params for inviting a new admin account */
export interface InviteAdminParams {
  firstName: string;
  lastName: string;
  email: string;
  role: Role;
  university?: string | null;
  participantOptIn?: boolean;
}

/** Event edit form values (roadmap events) */
export interface EditEventValues {
  title: string;
  timeText?: string;
  locationText?: string;
  colorHex?: string;
}

/** Preference question ids (q1–q3) */
export type PreferenceQuestionId = "q1" | "q2" | "q3";

/** Matching API result (PreProgram / matching service) */
export interface BackendMatch {
  studentId: string;
  seniorId: string;
  scores: {
    frqScore: number;
    quantScore: number;
    finalScore: number;
  };
  confidence: string;
  rank: number;
}

/** PreProgram UI table row */
export interface UI_Match {
  name1: string;
  name2: string;
  participant1_id: string | null;
  participant2_id: string | null;
  confidence?: number;
  status: MatchStatus;
  score: number;
  matchId?: string;
  approvedBy?: string;
}

/** Registration form state */
export interface RegistrationFormState {
  firstName: string;
  lastName: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  phone: string;
  confirmPhone: string;
  email: string;
  confirmEmail: string;
  dateOfBirth: string;
  pronouns: string;
  heardAbout: string;
  university: string;
  user_type: string;
  language: string;
  interests: string;
  teaPreference: string;
  preferredContactMethods: string[];
  preferenceScores: { q1: number; q2: number; q3: number };
  isReturningParticipant: boolean;
  healthChallenge: string;
  healthChallengeAreas: string[];
  healthOther: string;
  agreementName: string;
}

/** Profile page display / form state */
export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  pronouns: string;
  phone: string;
  birthday: string;

  addressLine1: string;
  addressCity: string;
  addressState: string;
  addressPostalCode: string;
  addressCountry: string;

  interests: string;
  startDate: string;
  endDate: string;
  status: string;
  matchName?: string;
  matchInterests?: string;
  matchId?: string
}

/** Validation error fields (Profile and similar forms) */
export interface ErrorState {
    name?: string;
    phone?: string;
    birthday?: string;
    addressLine1?: string;
    addressCity?: string;
    addressState?: string;
    addressPostalCode?: string;
    addressCountry?: string;
}

/** Question type for dynamic form rendering */
export type QuestionType =
  | "short_input"
  | "medium_input"
  | "long_input"
  | "Dropdown"
  | "DropdownWithOther"
  | "Slider"
  | "Radio"
  | "Date"
  | "phoneNumber"
  | "text"
  | "multiple"
  | "address"
  | "profilePicture";

/** Single question in a dynamic form */
export interface Question {
  type: QuestionType;
  title: string;
  description?: string;
  options?: string[];
  min?: number;
  max?: number;
  numericKey?: string;
  required: boolean;
  matchable: boolean;
  locked?: boolean;
  optionsLocked?: boolean;
  lockedKey?:
    | "pronouns"
    | "school"
    | "phone number"
    | "current address"
    | "user type"
    | "date of birth";
}

/** Section containing questions in a dynamic form */
export interface Section {
  title?: string;
  questions: Question[];
  locked?: boolean;
}

/** Root form definition for dynamic form rendering */
export interface Form {
  sections: Section[];
}

/** Partner card display (MatchedDashboard) */
export interface PartnerInfo {
  id: string;
  name: string;
  displayName: string;
  email: string;
  phone_number: string;
  user_type: string;
}
