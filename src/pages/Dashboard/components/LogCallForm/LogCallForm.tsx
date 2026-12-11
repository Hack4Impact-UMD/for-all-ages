import styles from "./LogCallForm.module.css";
import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../../../auth/AuthProvider';
import { getMatchesByParticipant, getPartnerId } from '../../../../services/matches';
import { submitLog, getLogForParticipantWeek } from '../../../../services/logs';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../../../firebase';
import type { Match, Logs } from '../../../../types';

const defaultForm = {
  duration: undefined as number | undefined,
  rating: undefined as number | undefined,
  concerns: "" as string,
  mode: "edit" as "edit" | "saved",
};

interface LogCallFormProps {
  weekNumber: number;
  // Called with the week whose log was saved.
  onSuccess?: (week: number) => void;
}

export default function LogCallForm({ weekNumber, onSuccess }: LogCallFormProps) {
  const { user } = useAuth();
  const [formData, setFormData] = useState(defaultForm);
  const [match, setMatch] = useState<(Match & { id: string }) | null>(null);
  const [partnerName, setPartnerName] = useState<string>('Your Tea-mate');
  const [loading, setLoading] = useState(true);
  // The week being saved, so a save only disables that week's form.
  const [savingWeek, setSavingWeek] = useState<number | null>(null);
  const saving = savingWeek === weekNumber;
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  // The week now shown, so a save that finishes after a week switch doesn't
  // touch the new week's form.
  const weekRef = useRef(weekNumber);

  // Reload match/log when week changes
  useEffect(() => {
    weekRef.current = weekNumber;
    setSuccessMessage(null);
    // Set when the week or user changes, so an older load can't overwrite
    // the newer week's form.
    let cancelled = false;
    
    async function loadData() {
      if (!user) {
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        setError(null);

        const allMatches = await getMatchesByParticipant(user.uid);
        if (cancelled) return;

        let matchData: (Match & { id: string }) | null = null;
        
        if (allMatches.length > 0) {
          matchData = allMatches[0];
        }
        
        setMatch(matchData);

        if (matchData) {
          try {
            const partnerId = getPartnerId(matchData, user.uid);
            const partnerRef = doc(db, 'participants', partnerId);
            const partnerDoc = await getDoc(partnerRef);
            if (cancelled) return;
            
            if (partnerDoc.exists()) {
              const partnerData = partnerDoc.data();
              const name = partnerData.displayName || partnerData.name || partnerData.email || 'Your Tea-mate';
              setPartnerName(name);
            } else {
              setPartnerName('Your Partner');
            }
          } catch (err) {
            if (cancelled) return;
            console.error('Error fetching partner name:', err);
            setPartnerName('Your Partner');
          }

          const logData = await getLogForParticipantWeek(user.uid, weekNumber);
          if (cancelled) return;

          if (logData) {
            setFormData({
              duration: logData.duration,
              rating: logData.rating,
              concerns: logData.concerns || "",
              mode: "saved", // Set to saved mode since log already exists
            });
          } else {
            setFormData(defaultForm);
          }
        } else {
          setFormData(defaultForm);
          setPartnerName('');
        }
      } catch (err) {
        if (cancelled) return;
        console.error('Error loading match/log data:', err);
        setError('Failed to load data. Please try again.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadData();
    return () => {
      cancelled = true;
    };
  }, [weekNumber, user]);

  const updateField = (field: string, value: any) => {
    const updated = { ...formData, [field]: value };
    setFormData(updated);
    setSuccessMessage(null); // Clear success message when editing
  };

  const handleSubmit = async () => {
    if (!user || !match) {
      setError('Unable to submit: user or match not found');
      return;
    }

    const submittedWeek = weekNumber;
    try {
      setSavingWeek(submittedWeek);
      setError(null);
      setSuccessMessage(null);

      const logData: Logs = {
        week: weekNumber,
        uid: user.uid,
        duration: formData.duration!,
        rating: formData.rating!,
        concerns: formData.concerns || '',
      };

      await submitLog(logData, match.id);

      if (onSuccess) {
        onSuccess(submittedWeek);
      }
      // The user moved to another week while saving: leave that week's form alone.
      if (weekRef.current !== submittedWeek) return;

      // Show what was saved: if the user left and came back while saving,
      // the form was reloaded and may not hold these values any more.
      setFormData({
        duration: logData.duration,
        rating: logData.rating,
        concerns: logData.concerns,
        mode: "saved",
      });
      setSuccessMessage('Call log saved successfully!');
    } catch (err) {
      console.error('Error submitting log:', err);
      if (weekRef.current === submittedWeek) {
        setError('Failed to save log. Please try again.');
      }
    } finally {
      setSavingWeek((w) => (w === submittedWeek ? null : w));
    }
  };

  const disabled = formData.mode === "saved" || saving;

  // Loading state
  if (loading) {
    return (
      <div className={`${styles.container}`}>
        <p>Loading...</p>
      </div>
    );
  }

  // No match for this participant
  if (!match) {
    return (
      <div className={`${styles.container}`}>
        <h1>Log Call Notes</h1>
        <p>No match found for your account.</p>
      </div>
    );
  }

  return (
    <div className={`${styles.container}`}>
      <h1>Call Log - Week {weekNumber}</h1>
      {partnerName && (
        <p style={{ marginBottom: '1rem', color: '#666' }}>
          Your tea-mate: <strong>{partnerName}</strong>
        </p>
      )}
      <b className={styles.warning}>Note: your answers will NOT be shared with your tea-mate</b>

      {error && (
        <div style={{ padding: '10px', marginBottom: '10px', backgroundColor: '#fee', color: '#c00', borderRadius: '4px' }}>
          {error}
        </div>
      )}

      {successMessage && (
        <div style={{ padding: '10px', marginBottom: '10px', backgroundColor: '#efe', color: '#060', borderRadius: '4px' }}>
          {successMessage}
        </div>
      )}

      <div className={styles.columns}>
        <div className={`${styles.left}`}>
          {/* Duration of the call */}
          <section>
            <p>Duration (minutes) <span className={styles.required}>*</span></p>
            <input
              type="number"
              className={styles.durationInput}
              value={formData.duration ?? ""}
              onChange={(e) => updateField("duration", Number(e.target.value))}
              disabled={disabled}
              min="0"
            />
          </section>

          {/* Rating for the Call */}
          <section>
            <p>How would you rate this call? <span className={styles.required}>*</span></p>
            <div className={`${styles.starRating} ${disabled ? styles.disabled : ''}`}>
              {[1, 2, 3, 4, 5].map((star) => (
                <span
                  key={star}
                  style={{
                    cursor: "pointer",
                    fontSize: "2.5rem",
                    color: star <= (formData.rating ?? 0) ? "#127bbe" : "#ccc",
                  }}
                  onClick={() => {
                    if (!disabled) updateField("rating", formData.rating == star ? undefined : star)
                  }}
                >
                  ★
                </span>
              ))}
            </div>
          </section>
        </div>

        <div className={`${styles.right}`}>
          {/* Concerns */}
          <p>Do you have any concerns? (Leave empty if not)</p>
          <textarea
            className={styles.meetingNotesInput}
            value={formData.concerns}
            onChange={(e) => updateField("concerns", e.target.value)}
            disabled={disabled}
            placeholder="Share any concerns or feedback about the call..."
          />
        </div>
      </div>

      <div>
        {formData.mode == 'edit' ? (
          <button
            disabled={!formData.duration || formData.duration <= 0 || formData.rating == undefined || saving}
            onClick={handleSubmit}
          >
            {saving ? 'Saving...' : 'Submit Log'}
          </button>
        ) : (
          <button onClick={() => updateField("mode", "edit")}>
            Edit Log
          </button>
        )}
      </div>
    </div>
  );
}
