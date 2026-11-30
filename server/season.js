/** Weekly seasons ending Wednesday 12:00 EAT (09:00 UTC) — like Matatu League. */
export const SEASON_PRIZES = [
  { rank: '#1', prize: 300000 },
  { rank: '#2', prize: 200000 },
  { rank: '#3', prize: 100000 },
  { rank: '#4', prize: 70000 },
  { rank: '#5', prize: 50000 },
  { rank: '#6-10', prize: 30000 },
  { rank: '#11-15', prize: 20000 },
  { rank: '#16-20', prize: 15000 },
  { rank: '#21-30', prize: 10000 },
  { rank: '#31-50', prize: 5000 },
];

export function seasonEnd(now = Date.now()) {
  const d = new Date(now);
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 9, 0, 0));
  const daysUntilWed = (3 - end.getUTCDay() + 7) % 7;
  end.setUTCDate(end.getUTCDate() + daysUntilWed);
  if (end.getTime() <= now) end.setUTCDate(end.getUTCDate() + 7);
  return end.getTime();
}

export function currentSeason(now = Date.now()) {
  const end = seasonEnd(now);
  return { id: new Date(end).toISOString().slice(0, 10), endsAt: end };
}
