export default function DivisionLatePayments({ division, eventDefault, onChange, labelClass, inputClass }) {
    return (
        <label>
            <span className={labelClass}>Payments after registration closes</span>
            <select
                aria-label={`Payments after registration closes for ${division.name || 'this division'}`}
                className={inputClass}
                style={{ appearance: 'auto', backgroundImage: 'none' }}
                value={division.allow_payments_after_close ?? ''}
                onChange={({ target }) => onChange(target.value === '' ? null : target.value === 'true')}
            >
                <option value="">Use event default ({eventDefault ? 'Yes' : 'No'})</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
            </select>
            <span className="block mt-1.5 text-xs text-gray-400">Applies to existing entries only.</span>
        </label>
    );
}
