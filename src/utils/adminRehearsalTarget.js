export const stagingProject = 'cefmzkwabdqqoagxhekc';

export function isFictionalRehearsalEventId(value) {
    return typeof value === 'string' && /^[1-9]\d*$/.test(value)
        && Number(value) >= 800000000 && Number(value) < 1100000000;
}
