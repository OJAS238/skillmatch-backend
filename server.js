import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import authRoutes from './routes/auth.js';
import quizRoutes from './routes/quiz.js';
import leaderboardRoutes from './routes/leaderboard.js';
import { getCatalog } from './catalog/index.js';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// 0. Load and validate the lesson catalog. An invalid catalog stops the server here, not at request time.
try {
  const catalog = getCatalog();
  console.log(`Catalog v${catalog.data.catalogVersion} loaded: ${catalog.lessonIds().length} reviewed lessons.`);
} catch (err) {
  console.error('FATAL ERROR: lesson catalog is invalid.\n' + err.message);
  process.exit(1);
}

// 1. CORS Configuration
const allowedOrigins = [
  'https://skillmatch-frontend-two.vercel.app',
];

const corsOptions = {
  origin: (origin, callback) => {
    // no origin = curl/Postman; local dev = localhost, 127.0.0.1 or a LAN IP (192.168.x.x / 10.x.x.x) on any port
    const isLocal = origin && /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+):\d+$/.test(origin);
    if (!origin || isLocal || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};
app.use(cors(corsOptions));

// 2. Body Parser Middleware
app.set('trust proxy', 1); // Render sits behind one proxy; without this every visitor has the same IP
app.use(express.json({ limit: '10kb' }));

// 3. Database Connection
const mongoURI = process.env.MONGODB_URI;
if (!mongoURI) {
  console.error('FATAL ERROR: MONGODB_URI environment variable is missing.');
  process.exit(1);
}

mongoose
  .connect(mongoURI)
  .then(() => console.log('Successfully connected to MongoDB Atlas.'))
  .catch((err) => {
    console.error('MongoDB connection error:', err.message);
    process.exit(1);
  });

// 4. REST API Routes Mapping
app.use('/api/auth', authRoutes);
app.use('/api/quiz', quizRoutes);
app.use('/api/leaderboard', leaderboardRoutes);

// 5. Global Error Handler Middleware (Must be below routes)
app.use((err, req, res, next) => {
  console.error("🚨 CRITICAL BACKEND ERROR:", err);
  // Bad or oversized request bodies carry their own 4xx status
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  res.status(status).json({
    success: false,
    message: status === 413 ? 'That request is too large.' : status < 500 ? 'The request could not be read.' : 'An internal server error occurred.',
  });
});

// Start listening
app.listen(PORT, () => {
  console.log(`SkillMatch API server listening on port ${PORT}`);
});