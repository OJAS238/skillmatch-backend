// Grades a quiz on the server (Day 18). The browser only ever sends which option it picked.

export const MAX_ANSWERS = 10;

/** Pass mark: 2 correct answers (all of them, for a quiz with fewer than 2 questions). */
export const passMark = (total) => Math.min(2, total);

/**
 * Checks the shape of what the browser sent: [{ id: "q1", choice: 2 }, ...]
 * Returns { ok:true, answers: Map(questionId -> choice) } or { ok:false, message }.
 */
export function parseAnswers(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ANSWERS)
    return { ok: false, message: 'answers must be a list with one answer per question.' };
  const answers = new Map();
  for (const a of raw) {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || a.id.length === 0 || a.id.length > 10)
      return { ok: false, message: 'Each answer needs a question id.' };
    if (!Number.isInteger(a.choice) || a.choice < 0 || a.choice > 9)
      return { ok: false, message: 'Each answer needs a choice number.' };
    if (answers.has(a.id)) return { ok: false, message: `Question ${a.id} was answered twice.` };
    answers.set(a.id, a.choice);
  }
  return { ok: true, answers };
}

/** The answers must be for exactly the questions in this quiz, and point at real options. */
export function checkAgainstQuiz(pending, answers) {
  const ids = pending.questions.map((q) => q.id);
  if (answers.size !== ids.length || !ids.every((id) => answers.has(id)))
    return { ok: false, message: 'Answer every question of this quiz, once each.' };
  for (const q of pending.questions) {
    if (answers.get(q.id) >= q.options.length) return { ok: false, message: `Question ${q.id} has no such option.` };
  }
  return { ok: true };
}

/**
 * @param pending  the stored quiz (with answers)
 * @param answers  Map(questionId -> choice), already checked with checkAgainstQuiz
 * @param lesson   catalog lesson, used only to attach the key point's text to the review
 */
export function gradeQuiz(pending, answers, lesson) {
  const total = pending.questions.length;
  const mark = passMark(total);
  const review = pending.questions.map((q) => {
    const choice = answers.get(q.id);
    const kp = lesson?.keyPoints?.find((k) => k.id === q.keyPoint);
    return {
      id: q.id,
      correct: choice === q.answerIndex,
      yourChoice: choice,
      correctIndex: q.answerIndex,
      explanation: q.explanation,
      keyPoint: { id: q.keyPoint, text: kp ? kp.text : null },
    };
  });
  const score = review.filter((r) => r.correct).length;
  return { score, total, passMark: mark, passed: score >= mark, review };
}