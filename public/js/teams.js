// Computer opponents are football clubs. Edit this list to rename teams, change colours or emblems.
// To use your own badge artwork, set `badge` to an image path (e.g. '/img/teams/myclub.png') that you
// have the rights to use; it replaces the drawn shield.

/** @typedef {{ id: string, name: string, short: string, primary: string, secondary: string, emblem: 'bolt'|'crown'|'star'|'flame'|'ball'|'wing', badge?: string }} Team */

/** @type {Team[]} */
export const TEAMS = [
  { id: 'thunder', name: 'Kampala Thunder FC', short: 'KTF', primary: '#6a1b9a', secondary: '#ffc107', emblem: 'bolt' },
  { id: 'royals', name: 'Nile Royals', short: 'NRL', primary: '#0d47a1', secondary: '#e0e0e0', emblem: 'crown' },
  { id: 'stars', name: 'Victoria Stars', short: 'VST', primary: '#00796b', secondary: '#ffffff', emblem: 'star' },
  { id: 'blaze', name: 'Entebbe Blaze', short: 'EBZ', primary: '#e65100', secondary: '#212121', emblem: 'flame' },
];

export const teamById = (id) => TEAMS.find((t) => t.id === id) || null;

/** Pick `n` different teams at random. */
export function pickTeams(n, rand = Math.random) {
  const pool = [...TEAMS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
}

const EMBLEMS = {
  bolt: '<path d="M54 22 34 54h14l-6 26 22-34H50z"/>',
  crown: '<path d="M28 66V40l11 10 11-18 11 18 11-10v26z"/><rect x="28" y="69" width="44" height="6" rx="2"/>',
  star: '<path d="M50 24l7.6 15.6 17.2 2.5-12.4 12.1 2.9 17.1L50 63.2l-15.3 8.1 2.9-17.1-12.4-12.1 17.2-2.5z"/>',
  flame: '<path d="M50 20c4 14 18 20 18 36a18 18 0 0 1-36 0c0-9 5-14 9-18 0 7 3 11 7 12-3-9-1-20 2-30z"/>',
  ball: '<circle cx="50" cy="50" r="20" fill="none" stroke-width="5"/><path d="M50 38l8 6-3 9h-10l-3-9z"/>',
  wing: '<path d="M26 60c10-22 30-34 50-36-6 6-9 12-10 18 4-2 8-2 12-1-6 4-10 9-12 15-6-1-12 1-18 6-6-3-14-3-22-2z"/>',
};

const escAttr = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Shield badge for a team as an SVG (or <img> when the team has custom artwork). */
export function badgeSvg(team, { size = '100%' } = {}) {
  if (!team) return '';
  if (team.badge) return `<img class="team-badge" src="${escAttr(team.badge)}" alt="${escAttr(team.name)}" width="${size}" height="${size}">`;
  const id = `g-${team.id}`;
  return `<svg class="team-badge" viewBox="0 0 100 110" width="${size}" height="${size}" role="img" aria-label="${escAttr(team.name)}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${team.primary}"/><stop offset="1" stop-color="color-mix(in srgb, ${team.primary} 55%, #000)"/></linearGradient></defs>
    <path d="M50 4 90 16v34c0 28-18 46-40 56C28 96 10 78 10 50V16z" fill="url(#${id})" stroke="${team.secondary}" stroke-width="5"/>
    <path d="M50 12 82 22v28c0 22-14 37-32 46-18-9-32-24-32-46V22z" fill="none" stroke="${team.secondary}" stroke-opacity=".35" stroke-width="2"/>
    <g fill="${team.secondary}" stroke="${team.secondary}">${EMBLEMS[team.emblem] || EMBLEMS.ball}</g>
    <text x="50" y="94" text-anchor="middle" font-family="Teko, Arial Narrow, sans-serif" font-weight="700" font-size="15" fill="${team.secondary}" letter-spacing="1">${escAttr(team.short)}</text>
  </svg>`;
}
