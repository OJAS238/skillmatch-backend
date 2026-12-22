import express from 'express';
import mongoose from 'mongoose';
import User from '../models/User.js';
import { validateAssessment } from '../utils/assessment.js';
import { getCatalog } from '../catalog/index.js';
import { generatePath } from '../utils/pathGenerator.js';
import { TrackUnavailableError } from '../utils/planner.js';
import { askGroq, GROQ_MODEL } from '../utils/groq.js';

const router = express.Router();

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
router.post('/generate', async (req, res) => {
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

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      {
        learningStyle: assessment.learning_style,
        assessment: { ...assessment, completedAt: new Date() },
        learningPath,
      },
      { new: true, runValidators: true }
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

// Rank tiers derived from total xp — recalculated every time xp changes
function computeRank(xp) {
  if (xp >= 2000) return 'Master Architect';
  if (xp >= 800) return 'Pro Architect';
  if (xp >= 300) return 'Adept';
  return 'Novice';
}

// Strip the time portion so we're comparing calendar days, not exact timestamps
function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

// POST /api/quiz/complete-lesson
// Called when a learner finishes a lesson's practice exercise. This is the
// one place in the whole app that actually awards xp / updates the streak /
// increments nodesVisited — everything else just displays these fields.
router.post('/complete-lesson', async (req, res) => {
  try {
    const { userId, xpEarned } = req.body;

    if (!userId) {
      return res.status(400).json({ success: false, message: 'userId is required.' });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const today = startOfDay(new Date());
    let newStreak = user.streak;

    if (!user.lastActiveDate) {
      newStreak = 1;
    } else {
      const lastActive = startOfDay(user.lastActiveDate);
      const diffDays = Math.round((today.getTime() - lastActive.getTime()) / (1000 * 60 * 60 * 24));

      if (diffDays === 0) {
        // Already logged activity today — streak doesn't change
        newStreak = user.streak;
      } else if (diffDays === 1) {
        // Consecutive day — streak continues
        newStreak = user.streak + 1;
      } else {
        // Missed a day (or more) — streak resets
        newStreak = 1;
      }
    }

    const xpToAdd = typeof xpEarned === 'number' && xpEarned > 0 ? xpEarned : 50;
    const newXp = user.xp + xpToAdd;

    user.xp = newXp;
    user.rank = computeRank(newXp);
    user.streak = newStreak;
    user.nodesVisited = user.nodesVisited + 1;
    user.lastActiveDate = new Date();

    await user.save();

    return res.json({
      success: true,
      message: 'Lesson completion recorded.',
      user,
    });
  } catch (error) {
    console.error('🚨 Complete-lesson route crash:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Server error while recording lesson completion.',
      error: error.message,
    });
  }
});

// POST /api/quiz/lesson
// Generates real, tailored lesson content (headline, explainer, mentor quote,
// practice-panel copy, and a hint) for a single module — instead of reusing
// the same static "White Space" lesson for every node in the skill tree.
router.post('/lesson', async (req, res) => {
  try {
    const { moduleTitle, moduleDescription, topic, learningStyle } = req.body;

    if (!moduleTitle) {
      return res.status(400).json({ success: false, message: 'moduleTitle is required.' });
    }

    const systemPrompt = `You are an expert educational designer writing the content for ONE lesson screen in a gamified learning app.
You must return ONLY a valid JSON object -- no markdown fences, no commentary, no extra text.
The JSON must match this exact shape:

{
  "breadcrumb": "Short category label, e.g. 'UI Fundamentals'",
  "headlineLine1": "First half of a punchy 2-line title (e.g. 'The Power of')",
  "headlineLine2": "Second half of the title, the key concept itself (e.g. 'White Space')",
  "bodyText": "2-3 sentences teaching the core concept, tailored to a ${learningStyle || 'Visual'} learner",
  "mentorQuote": "One short, memorable quote-style sentence reinforcing the idea, no attribution needed",
  "practiceTitle": "Short title for a hands-on practice panel related to this concept (e.g. 'Layout Architect Tree')",
  "practiceDescription": "One sentence describing what the learner will practice",
  "hintText": "One short helpful hint for the practice exercise"
}

Keep every string concise -- this renders in a compact UI, not a document.`;

    const userPrompt = `Write the lesson content for the module titled "${moduleTitle}".
Module description/context: ${moduleDescription || 'No further context provided.'}
Overall course topic: ${topic || 'General skill development'}.`;

    const aiResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    if (!aiResponse.ok) {
      const errText = await aiResponse.text();
      console.error('🚨 Groq API error (lesson):', aiResponse.status, errText);
      return res.status(502).json({
        success: false,
        message: 'The AI generation service returned an error.',
      });
    }

    const data = await aiResponse.json();
    let rawContent = data.choices?.[0]?.message?.content?.trim();

    if (!rawContent) {
      return res.status(502).json({
        success: false,
        message: 'The AI service returned an empty response.',
      });
    }

    if (rawContent.startsWith('```json')) {
      rawContent = rawContent.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
    } else if (rawContent.startsWith('```')) {
      rawContent = rawContent.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }

    let lessonData;
    try {
      lessonData = JSON.parse(rawContent);
    } catch (parseErr) {
      console.error('🚨 Failed to parse AI lesson JSON:', rawContent);
      return res.status(502).json({
        success: false,
        message: 'The AI response could not be parsed. Please try again.',
      });
    }

    return res.json({ success: true, lesson: lessonData });
  } catch (error) {
    console.error('🚨 LESSON ROUTE INTERNAL CRASH:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during lesson generation.',
      error: error.message,
    });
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