import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import { ArrowRight, Building2, GraduationCap, MapPin, X } from 'lucide-react';
import ClubCreateWizard from '../../components/clubs/ClubCreateWizard.jsx';
import RegisterCoachForm from '../../components/RegisterCoachForm.jsx';
import RegisterOrganisationForm from '../../components/RegisterOrganisationForm.jsx';
import './landing-registration.css';

const options = [
  {
    id: 'organisation',
    heading: 'Register as an organisation',
    description: 'Host padel tournaments and manage entries, draws and results with 4M.',
    action: 'Apply as an organisation',
    formTitle: 'Organisation registration',
    Icon: Building2,
  },
  {
    id: 'coach',
    heading: 'Register as a coach',
    description: 'Join the approved coach network so players can find you and see where you coach.',
    action: 'Apply as a coach',
    formTitle: 'Coach registration',
    Icon: GraduationCap,
  },
  {
    id: 'club',
    heading: 'Register a club',
    description: 'List your padel venue on 4M or claim an existing club profile to manage its details.',
    action: 'Register your club',
    formTitle: 'Club registration',
    Icon: MapPin,
  },
];

export default function LandingRegistration() {
  const [activeOption, setActiveOption] = useState(null);
  const triggerRef = useRef(null);
  const formRef = useRef(null);
  const formTitleRef = useRef(null);

  const focusForm = useCallback(() => {
    formTitleRef.current.focus({ preventScroll: true });
    formRef.current.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, []);

  useLayoutEffect(() => {
    if (activeOption) {
      focusForm();
    } else if (triggerRef.current) {
      triggerRef.current.focus({ preventScroll: true });
      triggerRef.current.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }, [activeOption, focusForm]);

  function closeForm() {
    setActiveOption(null);
  }

  return (
    <section className="landing-wrap landing-registration" id="register" aria-labelledby="landing-registration-title" tabIndex={-1}>
      <h2 id="landing-registration-title">Get involved with 4M</h2>
      <div className="landing-registration-options">
        {options.map(option => (
          <section className="landing-registration-option" key={option.id}>
            <option.Icon className="landing-registration-icon" size={24} strokeWidth={1.65} aria-hidden="true" />
            <h3>{option.heading}</h3>
            <p>{option.description}</p>
            <button
              className="landing-registration-action"
              type="button"
              aria-expanded={activeOption === option}
              aria-controls="landing-registration-form"
              onClick={event => {
                triggerRef.current = event.currentTarget;
                setActiveOption(activeOption === option ? null : option);
              }}
            >
              {option.action} <ArrowRight size={17} aria-hidden="true" />
            </button>
          </section>
        ))}
      </div>

      <section
        className="landing-registration-form"
        id="landing-registration-form"
        aria-labelledby="landing-registration-form-title"
        ref={formRef}
        hidden={!activeOption}
      >
        {activeOption && (
          <>
            <header className="landing-registration-form-header">
              <h3 id="landing-registration-form-title" tabIndex={-1} ref={formTitleRef}>{activeOption.formTitle}</h3>
              <button type="button" onClick={closeForm} aria-label="Close registration form">
                <X size={21} aria-hidden="true" />
              </button>
            </header>
            <div className="landing-registration-form-body">
              <MotionConfig reducedMotion="user">
                {activeOption.id === 'organisation' && <RegisterOrganisationForm onClose={closeForm} onStepChange={focusForm} />}
                {activeOption.id === 'coach' && <RegisterCoachForm onClose={closeForm} onStepChange={focusForm} />}
                {activeOption.id === 'club' && <ClubCreateWizard mode="public" embedded onComplete={closeForm} />}
              </MotionConfig>
            </div>
          </>
        )}
      </section>
    </section>
  );
}
