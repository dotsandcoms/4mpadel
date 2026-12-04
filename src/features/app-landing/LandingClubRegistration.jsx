import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import ClubCreateWizard from '../../components/clubs/ClubCreateWizard.jsx';
import { fetchUnclaimedClubs } from '../../utils/club.js';

const clubsPerBatch = 12;

function ClubLookup({ onClaim, onList }) {
  const [catalogue, setCatalogue] = useState({ status: 'loading', clubs: [] });
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(clubsPerBatch);
  const searchRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchUnclaimedClubs(controller.signal)
      .then(clubs => {
        if (!controller.signal.aborted) setCatalogue({ status: 'ready', clubs });
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogue({ status: 'error', clubs: [] });
      });
    return () => controller.abort();
  }, [attempt]);

  useLayoutEffect(() => {
    if (visibleCount > clubsPerBatch) {
      listRef.current?.querySelectorAll('button')[visibleCount - clubsPerBatch]?.focus();
    }
  }, [visibleCount]);

  const query = search.trim().toLowerCase();
  const matchingClubs = catalogue.clubs.filter(club =>
    [club.name, club.short_name, club.city, club.province].some(value => value?.toLowerCase().includes(query))
  );
  const shownClubs = matchingClubs.slice(0, visibleCount);

  let statusText = 'Loading clubs…';
  if (catalogue.status === 'error') statusText = 'We couldn’t load the club list. Please try again.';
  if (catalogue.status === 'ready') {
    if (!catalogue.clubs.length) statusText = 'There are no clubs available to claim.';
    else if (!matchingClubs.length) statusText = 'No clubs match your search. Try a different name or location.';
    else statusText = `Showing ${shownClubs.length} of ${matchingClubs.length} ${matchingClubs.length === 1 ? 'club' : 'clubs'} available to claim.`;
  }

  return (
    <>
      <p className="landing-club-lookup-intro">
        Find your club below and request to manage its profile. If it isn’t on 4M Padel yet, you can list it here.
      </p>
      <div className="landing-club-lookup-controls">
        <label className="landing-club-lookup-search">
          Find your club
          <input
            ref={searchRef}
            type="search"
            value={search}
            placeholder="Club name or location"
            onChange={event => {
              setSearch(event.target.value);
              setVisibleCount(clubsPerBatch);
            }}
          />
        </label>
        <button type="button" className="landing-club-lookup-new" onClick={onList}>
          List a new club <ArrowRight size={17} aria-hidden="true" />
        </button>
      </div>
      <p className="landing-club-lookup-status" role="status">{statusText}</p>
      {catalogue.status === 'error' && (
        <button
          type="button"
          className="landing-club-lookup-link"
          onClick={() => {
            searchRef.current?.focus();
            setCatalogue({ status: 'loading', clubs: [] });
            setAttempt(previous => previous + 1);
          }}
        >
          Try again
        </button>
      )}
      {shownClubs.length > 0 && (
        <ul ref={listRef} className="landing-club-lookup-list" aria-label="Clubs available to claim">
          {shownClubs.map(club => {
            const location = [club.city, club.province].filter(Boolean).join(', ');
            return (
              <li key={club.id}>
                <button type="button" className="landing-club-lookup-row" onClick={() => onClaim(club)}>
                  <span>
                    <strong>{club.name}</strong>
                    {location && <small>{location}</small>}
                  </span>
                  <span className="landing-club-lookup-claim">Claim club <ArrowRight size={15} aria-hidden="true" /></span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {matchingClubs.length > visibleCount && (
        <button
          type="button"
          className="landing-club-lookup-link"
          onClick={() => setVisibleCount(current => current + clubsPerBatch)}
        >
          Show more clubs
        </button>
      )}
    </>
  );
}

export default function LandingClubRegistration({ onComplete, onStepChange }) {
  const [application, setApplication] = useState(null);

  function returnToLookup() {
    setApplication(null);
    onStepChange();
  }

  return (
    <>
      <div hidden={Boolean(application)}>
        <ClubLookup
          onClaim={club => setApplication({ club })}
          onList={() => setApplication({ club: null })}
        />
      </div>
      {application && (
        <>
          {!application.club && (
            <button type="button" className="landing-club-lookup-link landing-club-lookup-back" onClick={returnToLookup}>
              <ArrowLeft size={17} aria-hidden="true" /> Back to club search
            </button>
          )}
          <ClubCreateWizard
            mode="public"
            embedded
            initialClubClaim={application.club}
            onChangeClaim={application.club ? returnToLookup : undefined}
            onComplete={onComplete}
            onStepChange={onStepChange}
          />
        </>
      )}
    </>
  );
}
