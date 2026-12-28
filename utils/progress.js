// XP, rank and streak rules. Moved here from the old /complete-lesson route so there is one copy.
// (Day 35 makes the streak timezone-safe; the day maths below is unchanged until then.)

const DAY_MS = 1000 * 60 * 60 * 24;

// Levels (Day 28): one level for every 500 XP. Level 1 starts at 0 XP.
// The frontend keeps the same rule in src/utils/level.ts; both are tested against the same table.
export const XP_PER_LEVEL = 500;

export function levelInfo(xp) {
  const safe = Number.isFinite(xp) && xp > 0 ? Math.floor(xp) : 0;
  const level = Math.floor(safe / XP_PER_LEVEL) + 1;
  const xpIntoLevel = safe % XP_PER_LEVEL;
  return {
    level,
    xpIntoLevel,
    xpToNext: XP_PER_LEVEL - xpIntoLevel,
    nextLevelAt: level * XP_PER_LEVEL,
    percent: Math.round((xpIntoLevel / XP_PER_LEVEL) * 100),
  };
}

export function computeRank(xp) {
  if (xp >= 2000) return 'Master Architect';
  if (xp >= 800) return 'Pro Architect';
  if (xp >= 300) return 'Adept';
  return 'Novice';
}

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** The streak a learner has after being active at `now`. user: { streak, lastActiveDate } */
export function computeStreak(user, now = new Date()) {
  const current = Number.isInteger(user.streak) && user.streak > 0 ? user.streak : 0;
  if (!user.lastActiveDate) return 1;
  const diffDays = Math.round((startOfDay(now).getTime() - startOfDay(user.lastActiveDate).getTime()) / DAY_MS);
  if (diffDays <= 0) return Math.max(current, 1); // already active today
  if (diffDays === 1) return current + 1; // the next day: streak continues
  return 1; // missed a day or more: starts again
}

/** XP a lesson is worth. It comes from the path the server saved, never from the browser. */
export function lessonXp(pathLesson) {
  const xp = pathLesson?.xp;
  return Number.isFinite(xp) && xp > 0 && xp <= 500 ? Math.round(xp) : 50;
}