import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  setDoc,
  arrayUnion,
} from 'firebase/firestore';
import { db } from '../firebase';
import type { Week } from '../types';

export async function getWeek(weekNumber: number): Promise<Week | null> {
  try {
    const weekRef = doc(db, 'weeks', weekNumber.toString());
    const weekDoc = await getDoc(weekRef);

    if (!weekDoc.exists()) {
      return null;
    }

    const data = weekDoc.data();
    return {
      week: data.week,
      calls: data.calls || [],
    };
  } catch (error) {
    console.error('Error fetching week:', error);
    throw new Error('Failed to fetch week');
  }
}

export async function initializeWeek(weekNumber: number): Promise<void> {
  try {
    const weekRef = doc(db, 'weeks', weekNumber.toString());
    const weekDoc = await getDoc(weekRef);

    if (!weekDoc.exists()) {
      await setDoc(weekRef, {
        week: weekNumber,
        calls: [],
      });
    }
  } catch (error) {
    console.error('Error initializing week:', error);
    throw new Error('Failed to initialize week');
  }
}

export async function addCallToWeek(weekNumber: number, matchId: string): Promise<void> {
  try {
    const weekRef = doc(db, 'weeks', weekNumber.toString());
    // One merge write creates the doc or unions into it, so two logs saved at
    // once for a new week can't overwrite each other's match id.
    await setDoc(weekRef, { week: weekNumber, calls: arrayUnion(matchId) }, { merge: true });
  } catch (error) {
    console.error('Error adding call to week:', error);
    throw new Error('Failed to add call to week');
  }
}

export async function isCallCompleted(weekNumber: number, matchId: string): Promise<boolean> {
  try {
    const week = await getWeek(weekNumber);

    if (!week) {
      return false;
    }

    return week.calls.includes(matchId);
  } catch (error) {
    console.error('Error checking if call is completed:', error);
    throw new Error('Failed to check if call is completed');
  }
}

/**
 * Get all week numbers where a specific match has been completed
 * @param matchId - The match document ID
 * @returns Array of week numbers
 */
export async function getCompletedWeeksForMatch(matchId: string): Promise<number[]> {
  try {
    const weeksRef = collection(db, 'weeks');
    const q = query(weeksRef, where('calls', 'array-contains', matchId));
    const snapshot = await getDocs(q);

    return snapshot.docs.map(doc => doc.data().week as number);
  } catch (error) {
    console.error('Error fetching completed weeks for match:', error);
    throw new Error('Failed to fetch completed weeks for match');
  }
}
