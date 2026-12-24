// Pure game logic: no Firebase, no DOM. Tested by test/logic.test.mjs.

/** Who picks at overall pick index i (0-based) in a snake draft. */
export function whoAt(order, i) {
  const n = order.length;
  const r = Math.floor(i / n), p = i % n;
  return r % 2 === 0 ? order[p] : order[n - 1 - p];
}

/** Overall pick indexes that belong to one drafter. */
export function slotsFor(order, id, rounds) {
  const out = [];
  for (let i = 0; i < order.length * rounds; i++) if (whoAt(order, i) === id) out.push(i);
  return out;
}

/** Each drafter's picks in the order they made them. */
export function teamsFrom(order, picks, rounds) {
  return order.map(id => ({ id, picks: slotsFor(order, id, rounds).map(i => picks[i] && picks[i].t).filter(Boolean) }));
}

/**
 * Score a vote with Borda points. Each voter ranks every team but their own.
 * With k teams ranked, 1st gets k points, last gets 1.
 * votes: { voterId: [teamId, teamId, ...] }  teams: [teamId] in draft order.
 * Returns teams sorted best first: { id, points, firsts, votes, place }.
 * Ties on points break on first-place votes; a full tie shares the place.
 */
export function tally(teams, votes) {
  const rows = new Map(teams.map((id, k) => [id, { id, points: 0, firsts: 0, votes: 0, seed: k }]));
  for (const [voter, ranking] of Object.entries(votes || {})) {
    const valid = (ranking || []).filter((id, j, a) => rows.has(id) && id !== voter && a.indexOf(id) === j);
    const k = valid.length;
    valid.forEach((id, j) => {
      const row = rows.get(id);
      row.points += k - j;
      row.votes += 1;
      if (j === 0) row.firsts += 1;
    });
  }
  const sorted = [...rows.values()].sort((a, b) => b.points - a.points || b.firsts - a.firsts || a.seed - b.seed);
  sorted.forEach((row, i) => {
    const prev = sorted[i - 1];
    row.place = prev && prev.points === row.points && prev.firsts === row.firsts ? prev.place : i + 1;
  });
  return sorted.map(({ seed, ...rest }) => rest);
}

export const keyOf = name => String(name || '').trim().toLowerCase();

/**
 * All-time stats from past games. history: [{ createdAt, topic, teams: [{ name, place }] }]
 * Returns one row per drafter, best first.
 */
export function standings(history) {
  const map = new Map();
  const games = [...history].sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  for (const g of games) {
    const field = (g.teams || []).filter(t => Number(t.place) > 0);
    const size = field.length;
    for (const t of g.teams || []) {
      const key = keyOf(t.name);
      if (!key) continue;
      if (!map.has(key)) map.set(key, { key, name: t.name, games: 0, ranked: 0, wins: 0, podiums: 0, lasts: 0, placeSum: 0, finishes: [], picks: 0 });
      const row = map.get(key);
      row.name = t.name;
      row.games += 1;
      row.picks += (t.picks || []).length;
      const place = Number(t.place) || 0;
      row.finishes.push({ id: g.id, topic: g.topic, place, size });
      if (place > 0) {
        row.ranked += 1;
        row.placeSum += place;
        if (place === 1) row.wins += 1;
        if (place <= 3) row.podiums += 1;
        if (size > 1 && place === size) row.lasts += 1;
      }
    }
  }
  return [...map.values()].map(r => ({
    ...r,
    avg: r.ranked ? r.placeSum / r.ranked : null,
    winPct: r.ranked ? r.wins / r.ranked : 0,
    streak: currentStreak(r.finishes)
  })).sort((a, b) => b.wins - a.wins || (a.avg ?? 99) - (b.avg ?? 99) || b.podiums - a.podiums || a.name.localeCompare(b.name));
}

/** Current run of back-to-back wins, counting back from the newest game. */
function currentStreak(finishes) {
  const ranked = finishes.filter(f => f.place > 0);
  let wins = 0;
  for (let i = ranked.length - 1; i >= 0 && ranked[i].place === 1; i--) wins++;
  return wins;
}

/** Ordinal label: 1 -> 1st. */
export function ord(n) {
  const v = n % 100;
  const s = v > 10 && v < 14 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return n + s;
}

export const TOPICS = [
  'Fast food chains', 'Cereals', 'Pizza toppings', 'Video game consoles', 'Disney movies', 'Sitcoms',
  'Board games', 'Candy bars', 'Cartoon characters', 'Road trip snacks', 'Holidays', 'Ice cream flavors',
  'Sandwiches', 'Theme park rides', 'Christmas movies', 'Comedians', 'Broadway musicals', 'Cars',
  'Sneakers', 'Sports movies', 'TV dramas', 'National parks', 'Boy bands', 'Breakfast foods',
  'Pixar movies', 'Kitchen gadgets', 'Utah restaurants', 'Dog breeds', 'Apps on your phone', 'Inventions',
  'Olympic sports', 'Childhood toys', 'Sodas', 'Cities', 'Superpowers', 'Mascots', 'Game shows',
  'Chips', 'Halloween candy', 'Movie quotes', 'Rappers', 'Country singers', 'Presidents', 'Dinosaurs'
];

/** A topic not yet played, at random. */
export function freshTopic(played, rand = Math.random) {
  const used = new Set(played.map(keyOf));
  const pool = TOPICS.filter(t => !used.has(keyOf(t)));
  const list = pool.length ? pool : TOPICS;
  return list[Math.floor(rand() * list.length)];
}
