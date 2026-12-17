// Single source of truth for the assessment: allowed option ids per question.
// These must match the option ids in the frontend (Assessment.tsx).
export const ASSESSMENT_OPTIONS = {
  course_track: ['frontend', 'backend', 'ai'],
  level: ['beginner', 'intermediate', 'advanced'],
  primary_goal: ['career', 'mastery', 'hobby'],
  commitment: ['casual', 'focused', 'intense'],
  learning_style: ['visual', 'auditory', 'kinesthetic'],
};

export const ASSESSMENT_KEYS = Object.keys(ASSESSMENT_OPTIONS);

/**
 * Validates the assessment answers sent by the client.
 * - must be a plain object (not null, not an array)
 * - every question must be answered, with a string that is an allowed option id
 * - unknown extra keys are dropped, never stored
 * Returns { ok: true, value } with a clean object, or { ok: false, message }.
 */
export function validateAssessment(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Assessment answers must be an object.' };
  }

  const clean = {};
  for (const key of ASSESSMENT_KEYS) {
    const answer = Object.prototype.hasOwnProperty.call(input, key) ? input[key] : undefined;
    if (answer === undefined || answer === null || answer === '') {
      return { ok: false, message: `Missing answer for "${key}".` };
    }
    if (typeof answer !== 'string') {
      return { ok: false, message: `Answer for "${key}" must be a string.` };
    }
    if (!ASSESSMENT_OPTIONS[key].includes(answer)) {
      return { ok: false, message: `Invalid answer for "${key}".` };
    }
    clean[key] = answer;
  }
  return { ok: true, value: clean };
}