/**
 * Nadi Digital Service - Server Entry Point
 * Production-hardened with proper security, validation, and error handling.
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const http = require('http');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');

const logger = require('./utils/logger');
const validateEnv = require('./utils/validateEnv');
const errorHandler = require('./middleware/errorHandler');
const idempotencyGuard = require('./middleware/idempotency');
const supabase = require('./utils/supabase');

// Import routes
const authRoutes = require('./routes/auth');
const walletRoutes = require('./routes/wallet');
const utilitiesRoutes = require('./routes/utilities');
const giftcardRoutes = require('./routes/giftcards');
const cryptoRoutes = require('./routes/crypto');
const loansRoutes = require('./routes/loans');
const cardsRoutes = require('./routes/cards');
const logisticsRoutes = require('./routes/logistics');
const fuelRoutes = require('./routes/fuel');
const notificationRoutes = require('./routes/notifications');
const supportRoutes = require('./routes/support');
const adminRoutes = require('./routes/admin');
const webhookRoutes = require('./routes/webhooks');

// ==============================
// Validate Environment Variables
// ==============================
validateEnv();

// ==============================
// Express App Setup
// ==============================
const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

// ==============================
// Security Middleware
// ==============================

// Helmet — security headers with proper CSP
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://checkout.flutterwave.com"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:", "blob:"],
      connectSrc: ["'self'", "https://api.flutterwave.com"],
      frameSrc: ["'self'", "https://checkout.flutterwave.com"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: [],
    },
  },
  crossOriginEmbedderPolicy: false, // Allow cross-origin resources for payment providers
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  }
}));

// CORS — explicit origin, no wildcard with credentials
const parseOrigins = (...values) => values
  .filter(Boolean)
  .flatMap(value => value.split(','))
  .map(origin => origin.trim())
  .filter(Boolean)
  .map(origin => origin.replace(/\/$/, ''));

const allowedOrigins = Array.from(new Set(parseOrigins(
  ...(process.env.NODE_ENV === 'production' ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173']),
  'https://nadi-digital.vercel.app',
  'https://nadidigital.com',
  'https://www.nadidigital.com',
  process.env.FRONTEND_URL,
  process.env.FRONTEND_URLS,
  process.env.CORS_ORIGINS,
  process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : ''
)));

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (mobile apps, curl, etc.)
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin.replace(/\/$/, ''))) {
      callback(null, true);
    } else {
      logger.warn(`CORS blocked request from origin: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID', 'Idempotency-Key'],
}));

// Compression
app.use(compression());

// Body parsing — webhooks need raw body for signature verification;
// base64 file-upload routes need a larger JSON limit than standard API routes
app.use('/api/v1/webhooks', express.raw({ type: 'application/json', limit: '1mb' }));
app.use('/api/v1/auth/kyc/upload', express.json({ limit: '8mb' }));
app.use('/api/v1/giftcards/sell', express.json({ limit: '5mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(cookieParser());

// Parse raw body back to JSON for webhook routes
app.use('/api/v1/webhooks', (req, res, next) => {
  if (Buffer.isBuffer(req.body)) {
    req.rawBody = req.body;
    try {
      req.body = JSON.parse(req.body.toString());
    } catch (e) {
      return res.status(400).json({ message: 'Invalid JSON payload' });
    }
  }
  next();
});

// ==============================
// Rate Limiting
// ==============================

// Global rate limit
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  message: { success: false, message: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', globalLimiter);

// Strict rate limit for auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15, // 15 attempts per 15 minutes
  message: { success: false, message: 'Too many authentication attempts' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/v1/auth/login', authLimiter);
app.use('/api/v1/auth/register', authLimiter);
app.use('/api/v1/auth/forgot-password', authLimiter);
app.use('/api/v1/auth/reset-password', authLimiter);
app.use('/api/v1/auth/transaction-pin', authLimiter);
app.use('/api/v1/auth/transaction-pin/verify', authLimiter);
app.use('/api/v1/auth/transaction-pin/reset-request', authLimiter);
app.use('/api/v1/auth/transaction-pin/reset-confirm', authLimiter);
app.use('/api/v1/auth/2fa/verify', authLimiter);
app.use('/api/v1/auth/2fa/disable', authLimiter);
app.use('/api/v1/giftcards/redeem', authLimiter);

// Strict rate limit for financial endpoints
const financialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { success: false, message: 'Too many financial requests' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/v1/wallet/fund', financialLimiter);
app.use('/api/v1/wallet/transfer', financialLimiter, idempotencyGuard);
app.use('/api/v1/wallet/withdraw', financialLimiter, idempotencyGuard);
app.use('/api/v1/loans', financialLimiter, idempotencyGuard);
app.use('/api/v1/cards', financialLimiter, idempotencyGuard);
app.use('/api/v1/crypto', financialLimiter);
app.use('/api/v1/giftcards', financialLimiter);
app.use('/api/v1/utilities', financialLimiter);
app.use('/api/v1/fuel', financialLimiter);
app.use('/api/v1/logistics', financialLimiter);

// ==============================
// Maintenance Mode Guardrail (15s cache)
// ==============================
let maintenanceCache = { active: false, expiresAt: 0 };
async function maintenanceGuard(req, res, next) {
  try {
    if (Date.now() > maintenanceCache.expiresAt) {
      const result = await supabase
        .from('operational_settings')
        .select('value')
        .eq('key', 'platform')
        .maybeSingle();
      maintenanceCache = {
        active: result?.data?.value?.maintenanceMode === true,
        expiresAt: Date.now() + 15000
      };
    }
    if (maintenanceCache.active) {
      return res.status(503).json({
        success: false,
        message: 'Platform is currently under maintenance. Please check back shortly.'
      });
    }
  } catch {
    // Do not block requests if settings lookup fails
  }
  next();
}

// ==============================
// API Routes
// ==============================
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/wallet', maintenanceGuard, walletRoutes);
app.use('/api/v1/utilities', maintenanceGuard, utilitiesRoutes);
app.use('/api/v1/giftcards', maintenanceGuard, giftcardRoutes);
app.use('/api/v1/crypto', maintenanceGuard, cryptoRoutes);
app.use('/api/v1/loans', maintenanceGuard, loansRoutes);
app.use('/api/v1/cards', maintenanceGuard, cardsRoutes);
app.use('/api/v1/logistics', maintenanceGuard, logisticsRoutes);
app.use('/api/v1/fuel', maintenanceGuard, fuelRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/support', supportRoutes);
app.use('/api/v1/admin', adminRoutes);
app.post('/api/v1/assisted-crypto-orders/:id/approve', financialLimiter);
app.use('/api/v1/assisted-crypto-orders', maintenanceGuard, require('./routes/assistedCrypto').customerRouter);
app.use('/api/v1/webhooks', webhookRoutes);

// ==============================
// Root Endpoint / Health Check
// ==============================
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Kerma Backend API is running successfully.',
    timestamp: new Date().toISOString(),
    health: '/health',
    docs: '/api/docs'
  });
});

app.get('/health', async (req, res) => {
  let dbStatus = 'disconnected';
  try {
    const { error: dbError } = await supabase.from('users').select('id').limit(1);
    if (!dbError) {
      dbStatus = 'connected';
    }
  } catch (err) {
    logger.error('Database health check failed:', err);
  }
  
  const status = dbStatus === 'connected' ? 200 : 503;
  
  res.status(status).json({
    status: dbStatus === 'connected' ? 'healthy' : 'unhealthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    database: dbStatus,
    version: process.env.npm_package_version || '1.0.0'
  });
});

// API docs placeholder
app.get('/api/docs', (req, res) => {
  res.json({
    message: 'API documentation',
    version: 'v1',
    baseUrl: '/api/v1',
    endpoints: {
      auth: '/api/v1/auth',
      wallet: '/api/v1/wallet',
      utilities: '/api/v1/utilities',
      giftcards: '/api/v1/giftcards',
      crypto: '/api/v1/crypto',
      loans: '/api/v1/loans',
      logistics: '/api/v1/logistics',
      fuel: '/api/v1/fuel',
      notifications: '/api/v1/notifications',
      support: '/api/v1/support',
      admin: '/api/v1/admin (requires admin role)',
    }
  });
});

// ==============================
// Error Handling
// ==============================

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.originalUrl} not found`
  });
});

// Global error handler
app.use(errorHandler);

// ==============================
// Socket.IO — Authenticated
// ==============================
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST'],
    credentials: true
  }
});

// Socket.IO authentication middleware — verify JWT directly with Supabase
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  
  if (!token) {
    return next(new Error('Authentication required'));
  }
  
  try {
    const { data: { user: authUser }, error: authError } = await supabase.auth.getUser(token);
    
    if (authError || !authUser) {
      return next(new Error('Invalid or expired token'));
    }
    
    const { data: profile, error: profileError } = await supabase.from('users')
      .select('is_active,two_factor_auth').eq('id', authUser.id).maybeSingle();
    if (profileError || !profile?.is_active || (profile.two_factor_auth?.enabled &&
        !await require('./services/mfaSession').hasVerifiedSession(token, authUser.id))) {
      return next(new Error('Please sign in again'));
    }
    socket.userId = authUser.id;
    next();
  } catch (err) {
    return next(new Error('Invalid or expired token'));
  }
});

io.on('connection', (socket) => {
  logger.info(`Socket connected: ${socket.userId}`);
  
  // Auto-join user's personal room
  socket.join(`user:${socket.userId}`);

  // Handle admin room join — verify role from database
  socket.on('join_admin', async () => {
    try {
      const { data: user } = await supabase
        .from('users')
        .select('role')
        .eq('id', socket.userId)
        .maybeSingle();
      
      if (user && ['admin', 'super_admin'].includes(user.role)) {
        socket.join('admin');
        logger.info(`Admin joined admin room: ${socket.userId}`);
      } else {
        socket.emit('error', { message: 'Access denied' });
      }
    } catch (err) {
      logger.error('Admin room join error:', err);
    }
  });

  socket.on('disconnect', () => {
    logger.info(`Socket disconnected: ${socket.userId}`);
  });
});

// Make io accessible to routes for emitting events
app.set('io', io);

// ==============================
// Start Server
// ==============================
const PORT = process.env.PORT || 5000;
let reconciliationInterval = null;
let reconciliationRunning = false;
let loanMonitorInterval = null;
let loanMonitorRunning = false;

server.listen(PORT, () => {
  logger.info(`🚀 Server running on port ${PORT}`);
  logger.info(`📝 Environment: ${process.env.NODE_ENV || 'development'}`);

  if (process.env.DISABLE_RECONCILIATION_CRON !== 'true') {
    const { reconcilePendingTransactions } = require('./services/reconciliation');
    const intervalMs = Math.max(60000, Number(process.env.RECONCILIATION_INTERVAL_MS) || 10 * 60 * 1000);
    reconciliationInterval = setInterval(async () => {
      if (reconciliationRunning) return;
      reconciliationRunning = true;
      try {
        await reconcilePendingTransactions({ minAgeMinutes: 5 });
      } catch (err) {
        logger.warn('Background reconciliation cycle failed:', err.message);
      } finally {
        reconciliationRunning = false;
      }
    }, intervalMs);
    if (typeof reconciliationInterval.unref === 'function') {
      reconciliationInterval.unref();
    }
  }

  if (process.env.DISABLE_LOAN_MONITOR_CRON !== 'true') {
    const { checkLoanMarginCalls } = require('./services/loanMonitor');
    const loanIntervalMs = Math.max(60000, Number(process.env.LOAN_MONITOR_INTERVAL_MS) || 5 * 60 * 1000);
    loanMonitorInterval = setInterval(async () => {
      if (loanMonitorRunning) return;
      loanMonitorRunning = true;
      try {
        await checkLoanMarginCalls({ io });
      } catch (err) {
        logger.warn('Background loan margin monitor failed:', err.message);
      } finally {
        loanMonitorRunning = false;
      }
    }, loanIntervalMs);
    if (typeof loanMonitorInterval.unref === 'function') {
      loanMonitorInterval.unref();
    }
  }
});

// ==============================
// Graceful Shutdown
// ==============================
const gracefulShutdown = async (signal) => {
  logger.info(`${signal} received. Starting graceful shutdown...`);
  if (reconciliationInterval) {
    clearInterval(reconciliationInterval);
    reconciliationInterval = null;
  }
  if (loanMonitorInterval) {
    clearInterval(loanMonitorInterval);
    loanMonitorInterval = null;
  }
  
  // Stop accepting new connections
  server.close(() => {
    logger.info('HTTP server closed');
  });

  // Close Socket.IO connections
  io.close(() => {
    logger.info('Socket.IO server closed');
  });

  // Close database connection (N/A for stateless Supabase client)

  process.exit(0);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Handle unhandled promise rejections
process.on('unhandledRejection', (err) => {
  logger.error('Unhandled Promise Rejection:', err);
  // Don't crash — log and continue
});

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception:', err);
  // Gracefully shutdown — the process is in an undefined state
  gracefulShutdown('uncaughtException');
});

module.exports = { app, server, io };
