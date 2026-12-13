// "Your trip" recap line parts (Chip, Dec 13, 2026: "Fix: drop \"from EWR\"
// when driving" and "Fix: \"1 nights\" to \"1 night\"").

// "1 night", "2 nights", ... — non-numeric values keep the old plural form.
export function formatNightsPart(nights) {
  if (!nights) return null;
  const n = Number(String(nights).trim());
  return `${nights} ${n === 1 ? "night" : "nights"}`;
}

// "from EWR" for flying trips; omitted entirely for drive-in (noFlight) trips.
export function formatOriginPart(flights, extractAirportCode) {
  if (!flights || flights.noFlight || !flights.homeAirport) return null;
  return `from ${extractAirportCode(flights.homeAirport) || flights.homeAirport}`;
}
