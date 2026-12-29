export const DIVISION_GROUPS = [
    {
        label: 'Men & Ladies',
        items: [
            "Men's Open", "Men's Advanced", "Men's Intermediate",
            "Ladies Open", "Ladies Advanced", "Ladies Intermediate",
        ],
    },
    {
        label: 'Juniors',
        items: [
            "Boys U12", "Boys U14", "Boys U16", "Boys U18", "Boys U19", "Boys U21",
            "Girls U12", "Girls U14", "Girls U16", "Girls U18", "Girls U19", "Girls U21",
        ],
    },
];

export const STANDARD_DIVISIONS = DIVISION_GROUPS.flatMap((g) => g.items);

export const genderFromDivisionName = (name) => {
    const n = (name || '').toLowerCase();
    if (n.includes('ladies') || n.includes('women') || n.includes('girls')) return 'Ladies';
    if (n.includes('mixed')) return 'Mixed';
    if (n.includes('junior') && !n.includes('boys') && !n.includes('girls')) return 'Junior';
    if (n.includes('boys') || n.includes("men's") || n.includes('men ')) return 'Men';
    if (n.includes('junior')) return 'Junior';
    if (n.includes('men')) return 'Men';
    return '';
};

export const ageFromDivisionName = (name) => {
    const n = (name || '').toLowerCase();
    if (n.includes('junior') || n.includes('boys') || n.includes('girls') || /\bu\d+/.test(n)) return 'Junior';
    if (n.includes('masters')) return 'Masters';
    if (n.includes('55+') || n.includes('over 55')) return '55+';
    if (n.includes('50+') || n.includes('over 50')) return '50+';
    if (n.includes('45+') || n.includes('over 45')) return '45+';
    if (n.includes('40+') || n.includes('over 40')) return '40+';
    if (n.includes('35+') || n.includes('over 35')) return '35+';
    if (n.includes('open') || n.includes('elite') || n.includes('advanced') || n.includes('intermediate')) return 'Open';
    return '';
};

export const divisionNameTaken = (name, divisions = []) =>
    divisions.some(row => row.name?.trim().toLowerCase() === name.trim().toLowerCase());

export function quickDivisionFields(name, savedName) {
    // Keep the saved gender and age category on unrelated edits to an existing division.
    if (name === savedName?.trim()) return { name };
    return { name, gender: genderFromDivisionName(name) || 'Mixed', age_category: ageFromDivisionName(name) || 'Open' };
}
