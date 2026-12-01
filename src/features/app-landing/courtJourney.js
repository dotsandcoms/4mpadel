function easeBetween(progress, start, end) {
  const amount = Math.max(0, Math.min(1, (progress - start) / (end - start)));
  return amount * amount * (3 - 2 * amount);
}

export function courtJourney(progress) {
  return {
    rise: easeBetween(progress, .04, .46),
    dissolve: easeBetween(progress, .44, .63),
    reshape: easeBetween(progress, .53, .85),
    details: easeBetween(progress, .72, .94),
    fixture: easeBetween(progress, .82, .99),
  };
}
