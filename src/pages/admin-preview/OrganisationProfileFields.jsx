import { sponsorFileKey } from './organisationSponsorMedia.js';
import { organisationCollections, organisationLabels, socialFields, organisationImageExtension } from './organisationProfileFields.js';
import './OrganisationProfileFields.css';

const areas = [
  ['Identity', ['name','short_name','org_type','coverage','year_established','about']],
  ['Contact and website', ['contact_email','contact_phone','whatsapp_number','website_url']],
  ['Branding and images', ['brand_color','logo_url','cover_image_url']],
  ['Club and SAPA', ['linked_status','linked_club_name','sapa_intent']],
];

const socialLabels = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube' };
const fieldOptions = {
  name: { autoComplete: 'organization', required: true },
  contact_email: { type: 'email', autoComplete: 'email', required: true },
  contact_phone: { type: 'tel', autoComplete: 'tel' },
  whatsapp_number: { type: 'tel' },
  website_url: { inputMode: 'url', autoComplete: 'url' },
  year_established: { type: 'number', inputMode: 'numeric' },
};

function EditorSection({ label, initialOpen, count, children }) {
  return <details className="of-organisation-section" open={initialOpen}>
    <summary>{label}{count > 0 && <span className="of-organisation-count" data-count={count} aria-hidden="true" />}</summary>
    <div className="of-organisation-section-body">{children}</div>
  </details>;
}

export function ProfileImageUpload({ label, field, file, onFile, onValidation, clearLabel = 'Remove staged upload' }) {
  const stage = event => {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!selected) return;
    try {
      organisationImageExtension(field.startsWith('sponsor:') ? 'sponsor_logo' : field, selected);
      onFile(field, selected);
    } catch (error) {
      onValidation(error.message);
    }
  };
  return <div className="of-organisation-upload">
    <label>{label}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={stage} /></label>
    {file && <div className="of-organisation-uploaded">
      <span role="status">{file.name}</span>
      <button className="ap-secondary" type="button" onClick={() => onFile(field,null)}>{clearLabel}</button>
    </div>}
  </div>;
}

export default function OrganisationProfileFields({ draft, onChange, files, onFile, onRemoveSponsor, onValidation }) {
  const uploadProps = field => ({ field, file: files[field], onFile, onValidation });
  return <div className="of-organisation-editor">
    {areas.map(([label, keys], index) => <EditorSection key={label} label={label} initialOpen={index === 0}>
      <div className="of-organisation-fields">
        {keys.map(key => <div key={key} className={key === 'about' ? 'of-organisation-about' : undefined}>
          <label>{organisationLabels[key]}
            {key === 'about' ? <textarea name={key} rows={4} value={draft[key] ?? ''} onChange={event => onChange(key,event.target.value)} />
              : <input name={key} value={draft[key] ?? ''} inputMode={key.endsWith('_url') ? 'url' : undefined}
                {...fieldOptions[key]} onChange={event => {
                  if (files[key]) onFile(key,null);
                  onChange(key,event.target.value);
                }} />}
          </label>
          {['logo_url','cover_image_url'].includes(key) && <ProfileImageUpload {...uploadProps(key)}
            label={key === 'logo_url' ? 'Upload organisation logo' : 'Upload organisation cover'} />}
        </div>)}
      </div>
    </EditorSection>)}
    <EditorSection label="Social links">
      <div className="of-organisation-fields">{socialFields.map(field => <label key={field}>{socialLabels[field]}
        <input value={draft.socials?.[field] || ''} onChange={event => onChange('socials',{...draft.socials,[field]:event.target.value})}/>
      </label>)}</div>
    </EditorSection>
    {Object.entries(organisationCollections).map(([key, config]) => {
      const rows = Array.isArray(draft[key]) ? draft[key] : [];
      return <EditorSection key={key} label={config.label} count={rows.length}>
        <div className="of-organisation-collection">
          {rows.map((row, index) => <fieldset className="of-organisation-record" key={index}>
            <legend>{String(row?.name ?? '').trim() || `${config.singular === 'contact' ? 'Contact' : 'Sponsor'} ${index+1}`}</legend>
            <div className="of-organisation-fields">
              {Object.entries(config.fields).map(([field,label]) => <label key={field}>{label}
                <input value={row?.[field] || ''} inputMode={field === 'email' ? 'email' : (field === 'phone' || field === 'whatsapp') ? 'tel' : field === 'logo_url' ? 'url' : undefined}
                  onChange={event => {
                    if (key==='sponsors'&&field==='logo_url'&&files[sponsorFileKey(index)]) onFile(sponsorFileKey(index),null);
                    onChange(key,rows.map((entry,at)=>at===index?{...entry,[field]:event.target.value}:entry));
                  }} />
              </label>)}
              {key==='sponsors'&&<ProfileImageUpload {...uploadProps(sponsorFileKey(index))}
                label={`Upload sponsor ${index+1} logo`} clearLabel="Remove staged sponsor logo" />}
            </div>
            <button className="ap-secondary" type="button" onClick={() => {
              if (key==='sponsors') onRemoveSponsor(index);
              onChange(key,rows.filter((_,at)=>at!==index));
            }}>Remove {config.singular}</button>
          </fieldset>)}
          <button className="ap-secondary" type="button" onClick={() => onChange(key,[...rows,{}])}>Add {config.singular}</button>
        </div>
      </EditorSection>;
    })}
  </div>;
}
