// The ranking edition, not the tournament date or the date of a reimport,
// selects the cap. Both ISO days and RankedIn's ISO timestamps are supported.
export function sapaRankingPolicy(edition) {
    return edition >= '2027-01-01'
        ? { limit: 10, distinctEvents: true }
        : { limit: 8, distinctEvents: false };
}

export const sapaCountedLimit = edition => sapaRankingPolicy(edition).limit;
