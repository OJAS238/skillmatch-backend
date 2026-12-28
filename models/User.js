import mongoose from 'mongoose';
import { ASSESSMENT_OPTIONS } from '../utils/assessment.js';

// The learner's validated onboarding answers (option ids only, never free text)
const assessmentSchema = new mongoose.Schema(
  {
    course_track: { type: String, enum: ASSESSMENT_OPTIONS.course_track, required: true },
    level: { type: String, enum: ASSESSMENT_OPTIONS.level, required: true },
    primary_goal: { type: String, enum: ASSESSMENT_OPTIONS.primary_goal, required: true },
    commitment: { type: String, enum: ASSESSMENT_OPTIONS.commitment, required: true },
    learning_style: { type: String, enum: ASSESSMENT_OPTIONS.learning_style, required: true },
    completedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

// One entry per lesson the learner passed. Written only by the server, when a quiz is passed.
const completedLessonSchema = new mongoose.Schema(
  {
    lessonId: { type: String, required: true },
    variantId: { type: String },
    completedAt: { type: Date, default: Date.now },
    score: { type: Number },
    total: { type: Number },
    xp: { type: Number },
    quizSource: { type: String },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
    },
    email: {
      type: String,
      required: false,
      unique: true,
      sparse: true, // allows many users to have no email (name-only hackathon accounts)
      lowercase: true,
      trim: true,
      match: [
        /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/,
        'Please provide a valid email address',
      ],
    },
    password: {
      type: String,
      required: false,
      minlength: [6, 'Password must be at least 6 characters long'],
    },
    streak: {
      type: Number,
      default: 0,
      min: 0,
    },
    xp: {
      type: Number,
      default: 0,
      min: 0,
    },
    rank: {
      type: String,
      default: 'Novice',
    },
    learningStyle: {
      type: String,
      default: 'Not Assessed',
    },
    nodesVisited: {
      type: Number,
      default: 0,
      min: 0,
    },
    focusTime: {
      type: Number,
      default: 0,
      min: 0,
    },
    assessment: {
      type: assessmentSchema,
      default: null,
    },
    learningPath: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    completedLessons: {
      type: [completedLessonSchema],
      default: [],
    },
    // Lessons that have EVER paid out XP. Unlike completedLessons it is never reset, so passing
    // the same lesson again on a new path can never earn XP twice.
    xpAwardedFor: {
      type: [String],
      default: [],
    },
    // The quiz the learner is answering right now, with its answers. Server-only: never sent to a browser.
    pendingQuiz: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    lastActiveDate: {
      type: Date,
      default: null,
    },
  },
  
  {
    timestamps: true, // Automatically manages createdAt and updatedAt
  }
);

// Prevent field leakage: ensure sensitive fields like password are never sent back by default
userSchema.methods.toJSON = function () {
  const userObject = this.toObject();
  delete userObject.password;
  delete userObject.pendingQuiz; // holds quiz answers
  return userObject;
};

const User = mongoose.model('User', userSchema);
export default User;