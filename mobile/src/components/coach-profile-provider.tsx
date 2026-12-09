import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { fetchOwnCoachProfile, type OwnCoachProfile } from '@/lib/coach-profile-editor';
import { supabase } from '@/lib/supabase';

type CoachProfileContextValue = {
  coach: OwnCoachProfile | null;
  viewingCoach: boolean;
  loading: boolean;
  refresh: () => void;
  switchProfile: () => void;
  acceptSavedProfile: (coach: OwnCoachProfile) => void;
};

const CoachProfileContext = createContext<CoachProfileContextValue | null>(null);

export function CoachProfileProvider({ children }: { children: ReactNode }) {
  const identityRef = useRef('');
  const request = useRef<AbortController | null>(null);
  const [identity, setIdentity] = useState('');
  const [coach, setCoach] = useState<OwnCoachProfile | null>(null);
  const [selectedCoach, setSelectedCoach] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const user = session?.user;
      const next = user?.email ? user.id + ':' + user.email : '';
      if (identityRef.current === next) {
        if (!next) setLoading(false);
        return;
      }
      identityRef.current = next;
      request.current?.abort();
      setIdentity(next);
      setCoach(null);
      setSelectedCoach(null);
      setLoading(Boolean(next));
    });
    return () => {
      subscription.unsubscribe();
      request.current?.abort();
    };
  }, []);

  const refresh = useCallback(() => {
    if (!identity || identityRef.current !== identity) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    void fetchOwnCoachProfile(controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setCoach(next);
      setSelectedCoach(current => current === next?.id ? current : null);
    }).catch(() => {
      // A temporary refresh failure leaves the last verified profile in place.
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
  }, [identity]);

  useEffect(refresh, [refresh]);

  function switchProfile() {
    if (coach && identityRef.current === identity) {
      setSelectedCoach(current => current === coach.id ? null : coach.id);
    }
  }

  function acceptSavedProfile(saved: OwnCoachProfile) {
    if (identityRef.current !== identity) return;
    request.current?.abort();
    setLoading(false);
    setCoach(current => current?.id === saved.id ? saved : current);
  }

  return (
    <CoachProfileContext.Provider value={{
      coach,
      viewingCoach: Boolean(coach && selectedCoach === coach.id),
      loading,
      refresh,
      switchProfile,
      acceptSavedProfile,
    }}>
      {children}
    </CoachProfileContext.Provider>
  );
}

export function useCoachProfile() {
  const value = useContext(CoachProfileContext);
  if (!value) throw new Error('useCoachProfile must be used inside CoachProfileProvider');
  return value;
}
