import express from 'express';
import mongoose from 'mongoose';
import User from '../models/User.js';
import { validateAssessment } from '../utils/assessment.js';
import { getCatalog } from '../catalog/index.js';
import { generatePath } from '../utils/pathGenerator.js';
import { TrackUnavailableError } from '../utils/planner.js';
import { askGroq } from '../utils/groq.js';
import { QuizError, generateQuiz, toClientQuiz } from '../utils/quizBuilder.js';
import { checkAgainstQuiz, gradeQuiz, parseAnswers } from '../utils/quizGrader.js';
import { computeRank, computeStreak, lessonXp, levelInfo } from '../utils/progress.js';
import { rateLimit } from '../utils/rateLimit.js';
import { quizBank } from '../utils/quizCache.js';

const router = express.Router();

// Limits on the routes that call the AI (Day 24). Per learner, plus a wider limit per network
// so that a classroom sharing one IP address is not blocked.
const WINDOW_MS = 10 * 60 * 1000;
const byLearner = (req) => (typeof req.body?.userId === 'string' && mongoose.isValidObjectId(req.body.userId) ? req.body.userId : req.ip);
const networkLimit = rateLimit({ windowMs: WINDOW_MS, max: 200 });
const generateLimit = rateLimit({ windowMs: WINDOW_MS, max: 8, keyOf: byLearner });
const quizLimit = rateLimit({ windowMs: WINDOW_MS, max: 20, keyOf: byLearner });

// Turns raw form values like "backend" or "ui design" into "Backend" / "Ui Design"
// so the topic reads correctly wherever it's displayed across the app.
function capitalizeWords(str) {
  if (!str) return str;
  return str
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

// POST /api/quiz/generate
// Builds the learner's path from the reviewed catalog. The AI only orders lessons and writes
// reasons; the server decides which lessons are allowed and checks everything the AI returns.
router.post('/generate', networkLimit, generateLimit, async (req, res) => {
  try {
    const { userId, answers } = req.body;

    if (typeof userId !== 'string' || !mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: 'A valid userId is required.' });
    }

    // Validate before spending any AI quota. Only known option ids are accepted.
    const check = validateAssessment(answers);
    if (!check.ok) {
      return res.status(400).json({ success: false, message: check.message });
    }
    const assessment = check.value;

    const userExists = await User.exists({ _id: userId });
    if (!userExists) {
      return res.status(404).json({ success: false, message: 'User not found in database.' });
    }

    let learningPath;
    try {
      learningPath = await generatePath({
        catalog: getCatalog(),
        assessment,
        askAi: process.env.GROQ_API_KEY ? askGroq : null,
      });
    } catch (e) {
      if (e instanceof TrackUnavailableError) {
        const trackTitle = getCatalog().data.tracks.find((t) => t.id === assessment.course_track)?.title;
        return res.status(422).json({
          success: false,
          code: 'TRACK_COMING_SOON',
          message: `${trackTitle || capitalizeWords(assessment.course_track)} is coming soon. Please choose Frontend Architecture for now.`,
        });
      }
      throw e;
    }

    if (learningPath.plan.notes.length) {
      console.warn(`[generate] user ${userId} (${learningPath.plan.source}):`, learningPath.plan.notes.join(' | '));
    }

    // Lessons this learner already earned XP for (kept forever, so a new path cannot pay them again)
    const previous = await User.findById(userId).select('completedLessons').lean();
    const alreadyPaid = (previous?.completedLessons || []).filter((c) => c && c.xp > 0 && typeof c.lessonId === 'string').map((c) => c.lessonId);

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      {
        $addToSet: { xpAwardedFor: { $each: alreadyPaid } },
        learningStyle: assessment.learning_style,
        assessment: { ...assessment, completedAt: new Date() },
        learningPath,
        // A new path starts with fresh progress. XP is kept, and xpAwardedFor stops it being earned twice.
        completedLessons: [],
        nodesVisited: 0,
        pendingQuiz: null,
      },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updatedUser) {
      return res.status(404).json({ success: false, message: 'User not found in database.' });
    }

    return res.json({
      success: true,
      message: 'Learning path generated and saved successfully!',
      curriculum: updatedUser.learningPath,
    });
  } catch (error) {
    console.error('🚨 GENERATE ROUTE INTERNAL CRASH:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during generation.',
      error: error.message,
    });
  }
});

// POST /api/quiz/lesson/quiz
// Builds 3 questions from the lesson's reviewed key points and keeps them (with answers) on the user.
// The browser receives the questions only: grading happens on the server (Day 18).
router.post('/lesson/quiz', networkLimit, quizLimit, async (req, res) => {
  try {
    const { userId, lessonId, variantId } = req.body;

    if (typeof userId !== 'string' || !mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: 'A valid userId is required.' });
    }
    if (typeof lessonId !== 'string' || lessonId.length === 0 || lessonId.length > 80) {
      return res.status(400).json({ success: false, message: 'A valid lessonId is required.' });
    }
    if (variantId !== undefined && (typeof variantId !== 'string' || variantId.length === 0 || variantId.length > 40)) {
      return res.status(400).json({ success: false, message: 'variantId must be text.' });
    }

    const user = await User.findById(userId).select('learningPath pendingQuiz').lean();
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found in database.' });
    }

    // Only lessons in this learner's own path can be quizzed
    const inPath = Array.isArray(user.learningPath?.lessons)
      ? user.learningPath.lessons.find((l) => l && l.lessonId === lessonId)
      : null;
    if (!inPath) {
      return res.status(404).json({ success: false, message: 'That lesson is not in your learning path.' });
    }

    // Opening the same quiz again returns the saved one, with no new AI call.
    // Submitting clears it, so a retry still gets fresh questions.
    const saved = user.pendingQuiz;
    const wantedVariant = variantId || inPath.variantId;
    if (saved && saved.lessonId === lessonId && saved.variantId === wantedVariant && new Date(saved.expiresAt).getTime() > Date.now()) {
      return res.json({ success: true, quiz: toClientQuiz(saved) });
    }

    let pending;
    try {
      pending = await generateQuiz({
        catalog: getCatalog(),
        lessonId,
        variantId: variantId || inPath.variantId,
        askAi: process.env.GROQ_API_KEY ? askGroq : null,
        bank: quizBank,
      });
    } catch (e) {
      if (e instanceof QuizError) {
        const status = e.code === 'VARIANT_NOT_FOUND' ? 400 : 404;
        return res.status(status).json({ success: false, code: e.code, message: e.message });
      }
      throw e;
    }

    if (pending.notes.length) {
      console.warn(`[quiz] user ${userId} lesson ${lessonId} (${pending.source}):`, pending.notes.join(' | '));
    }

    await User.findByIdAndUpdate(userId, { pendingQuiz: pending });

    return res.json({ success: true, quiz: toClientQuiz(pending) });
  } catch (error) {
    console.error('🚨 QUIZ ROUTE INTERNAL CRASH:', error.message);
    return res.status(500).json({ success: false, message: 'Could not build the quiz. Please try again.' });
  }
});


// POST /api/quiz/lesson/submit
// Grades a quiz on the server. The browser sends only which option it picked for each question.
//  - pass mark: 2 correct answers
//  - a quiz can be submitted once (it is used up, pass or fail)
//  - a lesson's XP is awarded once, the first time it is passed; the amount comes from the saved path
router.post('/lesson/submit', async (req, res) => {
  try {
    const { userId, quizId, answers: rawAnswers } = req.body;

    if (typeof userId !== 'string' || !mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: 'A valid userId is required.' });
    }
    if (typeof quizId !== 'string' || quizId.length === 0 || quizId.length > 64) {
      return res.status(400).json({ success: false, message: 'A valid quizId is required.' });
    }
    const parsed = parseAnswers(rawAnswers);
    if (!parsed.ok) {
      return res.status(400).json({ success: false, message: parsed.message });
    }

    const user = await User.findById(userId)
      .select('pendingQuiz learningPath completedLessons xp streak lastActiveDate')
      .lean();
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found in database.' });
    }

    const pending = user.pendingQuiz;
    if (!pending || pending.quizId !== quizId) {
      return res.status(409).json({
        success: false,
        code: 'QUIZ_NOT_ACTIVE',
        message: 'This quiz was already submitted or replaced. Start a new quiz.',
      });
    }
    if (new Date(pending.expiresAt).getTime() < Date.now()) {
      return res.status(410).json({ success: false, code: 'QUIZ_EXPIRED', message: 'This quiz has expired. Start a new quiz.' });
    }

    // A badly formed answer sheet must not use up the learner's quiz, so check it before claiming
    const match = checkAgainstQuiz(pending, parsed.answers);
    if (!match.ok) {
      return res.status(400).json({ success: false, message: match.message });
    }
    const pathLesson = Array.isArray(user.learningPath?.lessons)
      ? user.learningPath.lessons.find((l) => l && l.lessonId === pending.lessonId)
      : null;
    if (!pathLesson) {
      return res.status(409).json({ success: false, code: 'LESSON_NOT_IN_PATH', message: 'That lesson is no longer in your learning path.' });
    }

    // Claim the quiz. If two requests arrive together, only one of them gets past this line.
    const claim = await User.updateOne({ _id: userId, 'pendingQuiz.quizId': quizId }, { $set: { pendingQuiz: null } });
    if (claim.modifiedCount !== 1) {
      return res.status(409).json({
        success: false,
        code: 'QUIZ_NOT_ACTIVE',
        message: 'This quiz was already submitted or replaced. Start a new quiz.',
      });
    }

    const graded = gradeQuiz(pending, parsed.answers, getCatalog().getLesson(pending.lessonId));

    let xpAwarded = 0;
    let alreadyCompleted = Array.isArray(user.completedLessons) && user.completedLessons.some((c) => c.lessonId === pending.lessonId);

    if (graded.passed) {
      const lessonId = pending.lessonId;
      const xp = lessonXp(pathLesson);
      const now = new Date();

      // 1. XP: paid only the first time this lesson is ever passed (it survives a new path).
      //    Lessons recorded before xpAwardedFor existed count as paid if they earned XP.
      const pay = await User.updateOne(
        {
          _id: userId,
          xpAwardedFor: { $ne: lessonId },
          completedLessons: { $not: { $elemMatch: { lessonId, xp: { $gt: 0 } } } },
        },
        { $push: { xpAwardedFor: lessonId }, $inc: { xp } }
      );
      if (pay.modifiedCount === 1) xpAwarded = xp;

      // 2. Progress on the current path: recorded once per lesson, even if it paid no XP this time
      const record = await User.updateOne(
        { _id: userId, 'completedLessons.lessonId': { $ne: lessonId } },
        {
          $push: {
            completedLessons: {
              lessonId,
              variantId: pending.variantId,
              completedAt: now,
              score: graded.score,
              total: graded.total,
              xp: xpAwarded,
              quizSource: pending.source,
            },
          },
          $inc: { nodesVisited: 1 },
        }
      );
      alreadyCompleted = record.modifiedCount !== 1;

      // 3. Passing a quiz counts as being active today
      await User.updateOne({ _id: userId }, { $set: { streak: computeStreak(user, now), lastActiveDate: now } });
    }

    const fresh = await User.findById(userId).select('xp rank streak nodesVisited').lean();
    let rank = fresh.rank;
    if (xpAwarded > 0 && computeRank(fresh.xp) !== fresh.rank) {
      rank = computeRank(fresh.xp);
      await User.updateOne({ _id: userId }, { $set: { rank } });
    }

    return res.json({
      success: true,
      result: {
        lessonId: pending.lessonId,
        passed: graded.passed,
        score: graded.score,
        total: graded.total,
        passMark: graded.passMark,
        xpAwarded,
        alreadyCompleted,
        totalXp: fresh.xp,
        level: levelInfo(fresh.xp).level,
        rank,
        streak: fresh.streak,
        review: graded.review,
      },
    });
  } catch (error) {
    console.error('🚨 SUBMIT ROUTE INTERNAL CRASH:', error.message);
    return res.status(500).json({ success: false, message: 'Could not grade the quiz. Please try again.' });
  }
});


// GET /api/quiz/curriculum/:userId
router.get('/curriculum/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (!user.learningPath) {
      return res.status(404).json({ success: false, message: 'No curriculum generated for this user yet.' });
    }

    res.json({
      success: true,
      curriculum: user.learningPath,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;