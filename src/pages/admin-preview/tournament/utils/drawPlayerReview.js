import { resolveRegistrationLicenseCategory } from './registrationLicense.js';
export function registrationPaymentCovered(paymentStatus) {
    return ['paid','comped'].includes(String(paymentStatus).toLowerCase());
}

export function tournamentDivisionRequiresLicence(division) {
    return division?.license_required !== false;
}

export function registrationIssues(registration, players, event, division) {
    const issues=[];
    if(!registrationPaymentCovered(registration.payment_status)) issues.push('Entry payment outstanding');
    if (!tournamentDivisionRequiresLicence(division)) return issues;
    for(const [name,email] of [[registration.full_name,registration.email],[registration.partner_name,registration.partner_email]]) {
        if(!name && !email)continue;
        const category=resolveRegistrationLicenseCategory(email,event.id,players.get(String(email||'').trim().toLowerCase()));
        if(category==='none')issues.push(`${name||email}: licence not verified`);
    }
    return issues;
}
export function reviewFingerprint(registrations, players, event, division) {
    return JSON.stringify(registrations.map(r=>[r.id,r.full_name,r.partner_name,r.email,r.partner_email,r.status,r.payment_status,registrationIssues(r,players,event,division)]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
}
