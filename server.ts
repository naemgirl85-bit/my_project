import crypto from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
function resolvePort(): number {
  const portArgIdx = process.argv.indexOf('--port');
  if (portArgIdx !== -1 && process.argv[portArgIdx + 1]) {
    const parsed = Number(process.argv[portArgIdx + 1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort) {
    return envPort;
  }
  const defaultPort = Number(process.env.DEFAULT_APP_PORT);
  if (Number.isFinite(defaultPort) && defaultPort > 0) return defaultPort;
  return 3000;
}

const PORT = resolvePort();
const JWT_SECRET = process.env.JWT_SECRET || 'routine-yar-dev-secret-change-me';
const ACCESS_TOKEN_TTL_MINUTES = Number(process.env.ACCESS_TOKEN_TTL_MINUTES) || 60;
const REFRESH_TOKEN_TTL_DAYS = Number(process.env.REFRESH_TOKEN_TTL_DAYS) || 14;
const PASSWORD_RESET_TTL_MINUTES = Number(process.env.PASSWORD_RESET_TTL_MINUTES) || 30;
const REMEMBER_COOKIE = 'remember_session';

// ---------------------------------------------------------------------------
// Domain Types (matching frontend stores & backend schemas)
// ---------------------------------------------------------------------------
type UserRole = 'user' | 'mentor' | 'admin';
type PlanCode = 'free' | 'pro';
type ProgramCategory = 'study' | 'sport' | 'life' | 'other';
type ApplicationStatus = 'pending' | 'approved' | 'rejected';
type LogLevel = 'error' | 'warning' | 'info' | 'audit';

interface UserRecord {
  id: string;
  email: string;
  password_hash: string;
  role: UserRole;
  plan_code: PlanCode;
  is_active: boolean;
  is_banned: boolean;
  timezone: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  phone_number: string | null;
  created_at: string;
}

interface RefreshTokenRecord {
  id: string;
  user_id: string;
  token_hash: string;
  family_id: string;
  expires_at: number;
  revoked_at: number | null;
}

interface PasswordResetRecord {
  token_hash: string;
  user_id: string;
  expires_at: number;
  used_at: number | null;
}

interface RoutineRecord {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface RoutineCheckinRecord {
  id: string;
  routine_id: string;
  user_id: string;
  local_date: string; // YYYY-MM-DD in user's stored IANA timezone
  timezone: string;
  created_at: string;
}

interface ChecklistItemRecord {
  id: string;
  user_id: string;
  title: string;
  is_done: boolean;
  created_at: string;
  updated_at: string;
}

interface NoteRecord {
  id: string;
  user_id: string;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
}

interface CalendarEventRecord {
  id: string;
  user_id: string;
  title: string;
  event_date: string;
  event_time: string | null;
  created_at: string;
}

interface MentorProfileRecord {
  user_id: string;
  headline: string | null;
  bio: string | null;
  created_at: string;
}

interface MentorGrantRecord {
  id: string;
  user_id: string;
  mentor_id: string;
  granted_at: string;
  revoked_at: string | null;
}

interface MentorMessageRecord {
  id: string;
  user_id: string;
  mentor_id: string;
  sender_id: string;
  body: string;
  created_at: string;
}

interface MentorProgramRecord {
  id: string;
  user_id: string;
  mentor_id: string;
  title: string;
  description: string | null;
  category: ProgramCategory;
  routine_id: string | null;
  created_at: string;
}

interface MentorApplicationRecord {
  id: string;
  user_id: string;
  expertise: string;
  bio: string;
  documents: string | null;
  status: ApplicationStatus;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
}

interface HabitCategoryRecord {
  id: string;
  name: string;
  description: string | null;
  color: string;
  created_at: string;
}

interface RoutineTemplateRecord {
  id: string;
  title: string;
  description: string | null;
  category: string | null;
  duration_days: number | null;
  is_published: boolean;
  created_at: string;
  updated_at: string;
}

interface TemplateAdoptionRecord {
  id: string;
  user_id: string;
  template_id: string | null;
  routine_id: string | null;
  template_title: string;
  created_at: string;
}

interface SubscriptionPlanRecord {
  id: string;
  code: PlanCode;
  name: string;
  description: string;
  price_monthly_toman: number;
  max_routines: number | null;
  mentor_access: boolean;
  is_active: boolean;
  updated_at: string;
}

interface BroadcastRecord {
  id: string;
  title: string;
  body: string;
  audience: 'all' | 'user' | 'mentor';
  created_by: string | null;
  created_at: string;
}

interface SystemLogRecord {
  id: string;
  level: LogLevel;
  event: string;
  message: string;
  status_code: number | null;
  method: string | null;
  path: string | null;
  actor_id: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// In-Memory Data Store
// ---------------------------------------------------------------------------
const db = {
  users: new Map<string, UserRecord>(),
  refreshTokens: new Map<string, RefreshTokenRecord>(),
  passwordResets: new Map<string, PasswordResetRecord>(),
  routines: new Map<string, RoutineRecord>(),
  checkins: new Map<string, RoutineCheckinRecord>(),
  checklistItems: new Map<string, ChecklistItemRecord>(),
  notes: new Map<string, NoteRecord>(),
  calendarEvents: new Map<string, CalendarEventRecord>(),
  mentorProfiles: new Map<string, MentorProfileRecord>(),
  mentorGrants: new Map<string, MentorGrantRecord>(),
  mentorMessages: new Map<string, MentorMessageRecord>(),
  mentorPrograms: new Map<string, MentorProgramRecord>(),
  mentorApplications: new Map<string, MentorApplicationRecord>(),
  categories: new Map<string, HabitCategoryRecord>(),
  templates: new Map<string, RoutineTemplateRecord>(),
  adoptions: new Map<string, TemplateAdoptionRecord>(),
  plans: new Map<PlanCode, SubscriptionPlanRecord>(),
  broadcasts: new Map<string, BroadcastRecord>(),
  logs: [] as SystemLogRecord[],
};

// ---------------------------------------------------------------------------
// Helpers & Timezone Math
// ---------------------------------------------------------------------------
function nowIso(): string {
  return new Date().toISOString();
}

function param(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function normalizeIdentifier(value: string): string {
  const trimmed = value.trim();
  if (trimmed.includes('@')) {
    return trimmed.toLowerCase();
  }
  return trimmed.replace(/[\s-]/g, '');
}

function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function localDateInTz(tz: string, date: Date = new Date()): string {
  const safeTz = isValidTimezone(tz) ? tz : 'UTC';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function displayName(user: UserRecord): string {
  const parts = [user.first_name, user.last_name].filter(Boolean);
  if (parts.length > 0) return parts.join(' ');
  if (user.username) return user.username;
  return user.email.split('@')[0];
}

function publicUser(user: UserRecord) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    plan_code: user.plan_code,
    timezone: user.timezone,
    username: user.username,
    first_name: user.first_name,
    last_name: user.last_name,
    phone_number: user.phone_number,
  };
}

function recordLog(entry: Omit<SystemLogRecord, 'id' | 'created_at'>): void {
  db.logs.unshift({
    id: crypto.randomUUID(),
    created_at: nowIso(),
    ...entry,
  });
  if (db.logs.length > 1000) {
    db.logs.length = 1000;
  }
}

function getUserRoutineStats(routine: RoutineRecord, user: UserRecord) {
  const today = localDateInTz(user.timezone);
  const routineCheckins = Array.from(db.checkins.values()).filter(
    (c) => c.routine_id === routine.id,
  );
  const dates = new Set(routineCheckins.map((c) => c.local_date));
  const checkedInToday = dates.has(today);

  let streak = 0;
  let cursor = checkedInToday ? today : shiftDateKey(today, -1);
  while (dates.has(cursor)) {
    streak += 1;
    cursor = shiftDateKey(cursor, -1);
  }

  return {
    ...routine,
    checked_in_today: checkedInToday,
    streak,
    total_checkins: routineCheckins.length,
  };
}

function activeRoutinesCount(userId: string): number {
  let count = 0;
  for (const r of db.routines.values()) {
    if (r.user_id === userId && r.deleted_at === null && r.is_active) {
      count += 1;
    }
  }
  return count;
}

function enforceRoutinePlanLimit(user: UserRecord): void {
  const plan = db.plans.get(user.plan_code);
  if (plan && plan.max_routines !== null) {
    if (activeRoutinesCount(user.id) >= plan.max_routines) {
      throw new AppError(403, 'PLAN_LIMIT_REACHED', 'Plan routine limit reached.');
    }
  }
}

function getActiveGrantForUser(userId: string): MentorGrantRecord | undefined {
  for (const grant of db.mentorGrants.values()) {
    if (grant.user_id === userId && grant.revoked_at === null) {
      return grant;
    }
  }
  return undefined;
}

function hasActiveGrant(userId: string, mentorId: string): boolean {
  for (const grant of db.mentorGrants.values()) {
    if (
      grant.user_id === userId &&
      grant.mentor_id === mentorId &&
      grant.revoked_at === null
    ) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Error Handling
// ---------------------------------------------------------------------------
class AppError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

// ---------------------------------------------------------------------------
// Auth Tokens & Cookies
// ---------------------------------------------------------------------------
function signAccessToken(user: UserRecord): string {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, {
    expiresIn: ACCESS_TOKEN_TTL_MINUTES * 60,
  });
}

function issueSession(user: UserRecord, persistent: boolean, res: Response): void {
  const accessToken = signAccessToken(user);
  const rawRefresh = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256(rawRefresh);
  const familyId = crypto.randomUUID();

  db.refreshTokens.set(tokenHash, {
    id: crypto.randomUUID(),
    user_id: user.id,
    token_hash: tokenHash,
    family_id: familyId,
    expires_at: Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    revoked_at: null,
  });

  attachSessionTokens(res, accessToken, rawRefresh, persistent);
}

function attachSessionTokens(
  res: Response,
  accessToken: string,
  refreshToken: string,
  persistent: boolean,
): void {
  const accessMaxAge = persistent ? ACCESS_TOKEN_TTL_MINUTES * 60 * 1000 : undefined;
  const refreshMaxAge = persistent
    ? REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000
    : undefined;

  res.cookie('access_token', accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    ...(accessMaxAge ? { maxAge: accessMaxAge } : {}),
  });
  res.cookie('refresh_token', refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    ...(refreshMaxAge ? { maxAge: refreshMaxAge } : {}),
  });
  if (persistent) {
    res.cookie(REMEMBER_COOKIE, '1', {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: refreshMaxAge,
    });
  } else {
    res.clearCookie(REMEMBER_COOKIE, { path: '/' });
  }

  res.setHeader('X-Access-Token', accessToken);
  res.setHeader('X-Refresh-Token', refreshToken);
}

function clearSessionCookies(res: Response): void {
  res.clearCookie('access_token', { path: '/' });
  res.clearCookie('refresh_token', { path: '/' });
  res.clearCookie(REMEMBER_COOKIE, { path: '/' });
}

function revokeUserSessions(userId: string): void {
  const now = Date.now();
  for (const rt of db.refreshTokens.values()) {
    if (rt.user_id === userId && rt.revoked_at === null) {
      rt.revoked_at = now;
    }
  }
}

function revokeFamily(familyId: string): void {
  const now = Date.now();
  for (const rt of db.refreshTokens.values()) {
    if (rt.family_id === familyId && rt.revoked_at === null) {
      rt.revoked_at = now;
    }
  }
}

interface AuthedRequest extends Request {
  currentUser?: UserRecord;
}

function requireAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  let token: string | undefined;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (typeof req.cookies?.access_token === 'string') {
    token = req.cookies.access_token;
  }

  if (!token) {
    return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required.'));
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { sub?: string };
    if (!decoded.sub) {
      return next(new AppError(401, 'INVALID_TOKEN', 'Invalid token.'));
    }
    const user = db.users.get(decoded.sub);
    if (!user) {
      return next(new AppError(401, 'INVALID_TOKEN', 'User not found.'));
    }
    if (!user.is_active || user.is_banned) {
      return next(
        new AppError(
          403,
          'ACCOUNT_DISABLED',
          'This account is disabled. Contact the platform administrator.',
        ),
      );
    }
    req.currentUser = user;
    next();
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      return next(new AppError(401, 'TOKEN_EXPIRED', 'Token expired.'));
    }
    return next(new AppError(401, 'INVALID_TOKEN', 'Invalid token.'));
  }
}

function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    requireAuth(req, res, (err) => {
      if (err) return next(err);
      if (!req.currentUser || !roles.includes(req.currentUser.role)) {
        return next(new AppError(403, 'FORBIDDEN', 'Insufficient permissions.'));
      }
      next();
    });
  };
}

// ---------------------------------------------------------------------------
// Seed Initial Data
// ---------------------------------------------------------------------------
function seedInitialData(): void {
  const now = nowIso();
  const daysAgoIso = (days: number) =>
    new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  // Plans
  const freePlan: SubscriptionPlanRecord = {
    id: crypto.randomUUID(),
    code: 'free',
    name: 'پلن رایگان',
    description: 'شروع سریع برای ساخت عادت‌های روزانه و استفاده از ابزارهای شخصی.',
    price_monthly_toman: 0,
    max_routines: 5,
    mentor_access: true,
    is_active: true,
    updated_at: now,
  };
  const proPlan: SubscriptionPlanRecord = {
    id: crypto.randomUUID(),
    code: 'pro',
    name: 'پلن پرو',
    description: 'روتین‌های نامحدود، همراهی مربی اختصاصی و گزارش کامل پیشرفت.',
    price_monthly_toman: 199000,
    max_routines: null,
    mentor_access: true,
    is_active: true,
    updated_at: now,
  };
  db.plans.set('free', freePlan);
  db.plans.set('pro', proPlan);

  // Categories
  const categoriesSeed = [
    { name: 'سلامت و ورزش', description: 'عادت‌های تندرستی، خواب و تحرک', color: '#10b981' },
    { name: 'مطالعه و یادگیری', description: 'خواندن کتاب، زبان و مهارت‌آموزی', color: '#8b5cf6' },
    { name: 'ذهن‌آگاهی', description: 'مدیتیشن، تنفس و آرامش ذهن', color: '#3b82f6' },
    { name: 'نظم و کار', description: 'برنامه‌ریزی روزانه و تمرکز عمیق', color: '#f59e0b' },
  ];
  for (const cat of categoriesSeed) {
    const id = crypto.randomUUID();
    db.categories.set(id, { id, ...cat, created_at: now });
  }

  // Templates
  const templatesSeed = [
    {
      title: 'مطالعه روزانه ۲۰ دقیقه',
      description: 'هر روز حداقل ۲۰ دقیقه کتاب یا مقاله تخصصی بخوانید.',
      category: 'مطالعه و یادگیری',
      duration_days: 30,
      is_published: true,
    },
    {
      title: 'پیاده‌روی صبحگاهی',
      description: '۲۵ دقیقه پیاده‌روی منظم برای افزایش انرژی و تمرکز روزانه.',
      category: 'سلامت و ورزش',
      duration_days: 21,
      is_published: true,
    },
    {
      title: 'نوشیدن ۸ لیوان آب',
      description: 'هیدراته نگه داشتن بدن در طول روز با یادآوری منظم.',
      category: 'سلامت و ورزش',
      duration_days: 30,
      is_published: true,
    },
    {
      title: 'مرور شبانه و ژورنالینگ',
      description: 'ثبت ۳ نکته مثبت و برنامه‌ریزی فردا پیش از خواب.',
      category: 'ذهن‌آگاهی',
      duration_days: 14,
      is_published: true,
    },
  ];
  for (const tpl of templatesSeed) {
    const id = crypto.randomUUID();
    db.templates.set(id, { id, ...tpl, created_at: daysAgoIso(3), updated_at: now });
  }

  // Demo accounts (Admin, Mentors, User)
  const adminId = crypto.randomUUID();
  db.users.set(adminId, {
    id: adminId,
    email: 'admin@routineyar.ir',
    password_hash: bcrypt.hashSync('Admin1234!', 10),
    role: 'admin',
    plan_code: 'pro',
    is_active: true,
    is_banned: false,
    timezone: 'Asia/Tehran',
    username: 'admin',
    first_name: 'مدیر',
    last_name: 'سامانه',
    phone_number: '09120000001',
    created_at: daysAgoIso(12),
  });

  const mentor1Id = crypto.randomUUID();
  db.users.set(mentor1Id, {
    id: mentor1Id,
    email: 'mentor@routineyar.ir',
    password_hash: bcrypt.hashSync('Mentor1234!', 10),
    role: 'mentor',
    plan_code: 'pro',
    is_active: true,
    is_banned: false,
    timezone: 'Asia/Tehran',
    username: 'maryam_mentor',
    first_name: 'مریم',
    last_name: 'کریمی',
    phone_number: '09120000002',
    created_at: daysAgoIso(10),
  });
  db.mentorProfiles.set(mentor1Id, {
    user_id: mentor1Id,
    headline: 'مشاور برنامه‌ریزی و ساخت عادت‌های پایدار',
    bio: 'همراه شما برای طراحی روتین‌های روزانه، مدیریت زمان و حفظ انگیزه.',
    created_at: daysAgoIso(10),
  });

  const mentor2Id = crypto.randomUUID();
  db.users.set(mentor2Id, {
    id: mentor2Id,
    email: 'mentor2@routineyar.ir',
    password_hash: bcrypt.hashSync('Mentor1234!', 10),
    role: 'mentor',
    plan_code: 'pro',
    is_active: true,
    is_banned: false,
    timezone: 'Asia/Tehran',
    username: 'amir_coach',
    first_name: 'امیر',
    last_name: 'حسینی',
    phone_number: '09120000003',
    created_at: daysAgoIso(8),
  });
  db.mentorProfiles.set(mentor2Id, {
    user_id: mentor2Id,
    headline: 'مربی تندرستی، خواب و سبک زندگی سالم',
    bio: 'تمرکز بر ورزش در منزل، نوشیدن آب کافی و تنظیم ساعت خواب.',
    created_at: daysAgoIso(8),
  });

  const demoUserId = crypto.randomUUID();
  db.users.set(demoUserId, {
    id: demoUserId,
    email: 'user@routineyar.ir',
    password_hash: bcrypt.hashSync('User1234!', 10),
    role: 'user',
    plan_code: 'pro',
    is_active: true,
    is_banned: false,
    timezone: 'Asia/Tehran',
    username: 'sara_ahmadi',
    first_name: 'سارا',
    last_name: 'احمدی',
    phone_number: '09120000004',
    created_at: daysAgoIso(6),
  });

  // Sample routines + check-ins for demo user
  const r1Id = crypto.randomUUID();
  db.routines.set(r1Id, {
    id: r1Id,
    user_id: demoUserId,
    title: 'مطالعه صبحگاهی ۲۰ دقیقه',
    description: 'خواندن یک فصل کتاب پیش از شروع کار روزانه',
    is_active: true,
    created_at: daysAgoIso(5),
    updated_at: daysAgoIso(5),
    deleted_at: null,
  });
  const r2Id = crypto.randomUUID();
  db.routines.set(r2Id, {
    id: r2Id,
    user_id: demoUserId,
    title: 'نوشیدن آب کافی',
    description: 'حداقل ۸ لیوان در طول روز',
    is_active: true,
    created_at: daysAgoIso(4),
    updated_at: daysAgoIso(4),
    deleted_at: null,
  });

  const today = localDateInTz('Asia/Tehran');
  for (const offset of [-2, -1]) {
    const cid = crypto.randomUUID();
    db.checkins.set(cid, {
      id: cid,
      routine_id: r1Id,
      user_id: demoUserId,
      local_date: shiftDateKey(today, offset),
      timezone: 'Asia/Tehran',
      created_at: daysAgoIso(-offset),
    });
  }

  // Sample checklist, note, calendar event for demo user
  const clId = crypto.randomUUID();
  db.checklistItems.set(clId, {
    id: clId,
    user_id: demoUserId,
    title: 'آماده کردن میز کار برای هفته جدید',
    is_done: false,
    created_at: now,
    updated_at: now,
  });

  const noteId = crypto.randomUUID();
  db.notes.set(noteId, {
    id: noteId,
    user_id: demoUserId,
    title: 'هدف‌های این ماه',
    content: 'حفظ زنجیره مطالعه روزانه و پیاده‌روی سه‌بار در هفته.',
    created_at: now,
    updated_at: now,
  });

  const eventId = crypto.randomUUID();
  db.calendarEvents.set(eventId, {
    id: eventId,
    user_id: demoUserId,
    title: 'مرور پیشرفت هفتگی با مربی',
    event_date: today,
    event_time: '18:00:00',
    created_at: now,
  });

  // Sample mentorship grant + message
  const grantId = crypto.randomUUID();
  db.mentorGrants.set(grantId, {
    id: grantId,
    user_id: demoUserId,
    mentor_id: mentor1Id,
    granted_at: daysAgoIso(3),
    revoked_at: null,
  });
  const msgId = crypto.randomUUID();
  db.mentorMessages.set(msgId, {
    id: msgId,
    user_id: demoUserId,
    mentor_id: mentor1Id,
    sender_id: mentor1Id,
    body: 'سلام سارا! شروع فوق‌العاده‌ای داشتی، هر سوالی داشتی همین‌جا بپرس.',
    created_at: daysAgoIso(2),
  });

  // Welcome broadcast
  const broadcastId = crypto.randomUUID();
  db.broadcasts.set(broadcastId, {
    id: broadcastId,
    title: 'به روتین یار خوش آمدید',
    body: 'روتین‌های روزانه خود را بسازید، با یک کلیک ثبت کنید و زنجیره تداوم بسازید.',
    audience: 'all',
    created_by: adminId,
    created_at: daysAgoIso(1),
  });
}

// ---------------------------------------------------------------------------
// Express App & API Routes
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json());
app.use(cookieParser());

// Health
app.get(['/api/v1/healthz', '/healthz'], (_req, res) => {
  res.json({ status: 'ok' });
});

// ---- Auth Routes ----
app.post('/api/v1/auth/register', (req, res, next) => {
  try {
    const emailRaw = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const username = String(req.body?.username ?? '').trim();
    const firstName = String(req.body?.first_name ?? '').trim();
    const lastName = String(req.body?.last_name ?? '').trim();
    const phoneNumber = normalizeIdentifier(String(req.body?.phone_number ?? ''));

    if (!emailRaw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Invalid email address.');
    }
    if (password.length < 8) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Password must be at least 8 characters.');
    }
    if (!username || username.length < 3) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Username is required.');
    }

    for (const u of db.users.values()) {
      if (u.email === emailRaw) {
        throw new AppError(400, 'EMAIL_ALREADY_EXISTS', 'Email is already registered.');
      }
      if (u.username && u.username.toLowerCase() === username.toLowerCase()) {
        throw new AppError(400, 'USERNAME_ALREADY_EXISTS', 'Username is already taken.');
      }
    }

    const user: UserRecord = {
      id: crypto.randomUUID(),
      email: emailRaw,
      password_hash: bcrypt.hashSync(password, 10),
      role: 'user',
      plan_code: 'free',
      is_active: true,
      is_banned: false,
      timezone: 'Asia/Tehran',
      username,
      first_name: firstName || null,
      last_name: lastName || null,
      phone_number: phoneNumber || null,
      created_at: nowIso(),
    };
    db.users.set(user.id, user);

    res.status(201).json(publicUser(user));
  } catch (err) {
    next(err);
  }
});

app.post('/api/v1/auth/login', (req, res, next) => {
  try {
    const identifier = normalizeIdentifier(String(req.body?.identifier ?? ''));
    const password = String(req.body?.password ?? '');
    const rememberMe = Boolean(req.body?.remember_me);

    const matches = Array.from(db.users.values()).filter(
      (u) => u.email === identifier || (u.phone_number && u.phone_number === identifier),
    );
    const user = matches.length === 1 ? matches[0] : null;

    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    if (user.is_banned || !user.is_active) {
      throw new AppError(
        403,
        'ACCOUNT_DISABLED',
        'This account is disabled. Contact the platform administrator.',
      );
    }

    issueSession(user, rememberMe, res);
    res.json({ message: 'Logged in successfully' });
  } catch (err) {
    next(err);
  }
});

app.post('/api/v1/auth/refresh', (req, res, next) => {
  try {
    const presented =
      (typeof req.headers['x-refresh-token'] === 'string' && req.headers['x-refresh-token']) ||
      (typeof req.cookies?.refresh_token === 'string' && req.cookies.refresh_token) ||
      '';

    if (!presented) {
      throw new AppError(401, 'UNAUTHORIZED', 'Refresh token is required');
    }

    const row = db.refreshTokens.get(sha256(presented));
    if (!row) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
    }
    if (row.revoked_at !== null) {
      revokeFamily(row.family_id);
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
    }
    if (row.expires_at <= Date.now()) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
    }

    const user = db.users.get(row.user_id);
    if (!user) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired.');
    }
    if (user.is_banned || !user.is_active) {
      throw new AppError(403, 'ACCOUNT_DISABLED', 'Account disabled.');
    }

    row.revoked_at = Date.now();
    const nextRefresh = crypto.randomBytes(32).toString('hex');
    const nextHash = sha256(nextRefresh);
    db.refreshTokens.set(nextHash, {
      id: crypto.randomUUID(),
      user_id: user.id,
      token_hash: nextHash,
      family_id: row.family_id,
      expires_at: Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
      revoked_at: null,
    });

    const accessToken = signAccessToken(user);
    const persistent = REMEMBER_COOKIE in (req.cookies ?? {});
    attachSessionTokens(res, accessToken, nextRefresh, persistent);
    res.json({ message: 'Tokens refreshed successfully' });
  } catch (err) {
    next(err);
  }
});

app.post('/api/v1/auth/logout', (req, res) => {
  const presented =
    (typeof req.headers['x-refresh-token'] === 'string' && req.headers['x-refresh-token']) ||
    (typeof req.cookies?.refresh_token === 'string' && req.cookies.refresh_token) ||
    '';

  if (presented) {
    const row = db.refreshTokens.get(sha256(presented));
    if (row) {
      revokeFamily(row.family_id);
    }
  }
  clearSessionCookies(res);
  res.json({ message: 'Logged out successfully' });
});

app.post('/api/v1/auth/forgot-password', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const user = Array.from(db.users.values()).find((u) => u.email === email);
  if (user) {
    const token = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256(token);
    db.passwordResets.set(tokenHash, {
      token_hash: tokenHash,
      user_id: user.id,
      expires_at: Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000,
      used_at: null,
    });
    recordLog({
      level: 'info',
      event: 'auth.password_reset_requested',
      message: `Password reset requested for ${user.email}`,
      status_code: 200,
      method: 'POST',
      path: '/api/v1/auth/forgot-password',
      actor_id: user.id,
    });
  }
  res.json({ message: 'Reset link sent' });
});

app.post('/api/v1/auth/reset-password', (req, res, next) => {
  try {
    const token = String(req.body?.token ?? '').trim();
    const newPassword = String(req.body?.new_password ?? '');
    if (!token || newPassword.length < 8) {
      throw new AppError(400, 'INVALID_RESET_TOKEN', 'Invalid or expired reset token.');
    }
    const row = db.passwordResets.get(sha256(token));
    if (!row || row.used_at !== null || row.expires_at <= Date.now()) {
      throw new AppError(400, 'INVALID_RESET_TOKEN', 'Invalid or expired reset token.');
    }
    const user = db.users.get(row.user_id);
    if (!user) {
      throw new AppError(400, 'INVALID_RESET_TOKEN', 'Invalid or expired reset token.');
    }
    row.used_at = Date.now();
    user.password_hash = bcrypt.hashSync(newPassword, 10);
    revokeUserSessions(user.id);
    res.json({ message: 'Password reset successfully' });
  } catch (err) {
    next(err);
  }
});

app.get('/api/v1/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json(publicUser(req.currentUser!));
});

app.put('/api/v1/auth/me', requireAuth, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  if (typeof req.body?.first_name === 'string') {
    user.first_name = req.body.first_name.trim() || null;
  }
  if (typeof req.body?.last_name === 'string') {
    user.last_name = req.body.last_name.trim() || null;
  }
  if (typeof req.body?.phone_number === 'string') {
    user.phone_number = normalizeIdentifier(req.body.phone_number) || null;
  }
  res.json(publicUser(user));
});

app.put('/api/v1/auth/me/password', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const user = req.currentUser!;
    const currentPassword = String(req.body?.current_password ?? '');
    const newPassword = String(req.body?.new_password ?? '');
    if (!bcrypt.compareSync(currentPassword, user.password_hash)) {
      throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');
    }
    if (newPassword.length < 8) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Password must be at least 8 characters.');
    }
    user.password_hash = bcrypt.hashSync(newPassword, 10);
    res.json({ message: 'Password changed successfully' });
  } catch (err) {
    next(err);
  }
});

app.put('/api/v1/auth/me/timezone', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const tz = String(req.body?.timezone ?? '').trim();
    if (!tz || !isValidTimezone(tz)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Invalid IANA timezone.');
    }
    req.currentUser!.timezone = tz;
    res.json({ message: 'Timezone updated successfully', timezone: tz });
  } catch (err) {
    next(err);
  }
});

// ---- Routines & Check-ins ----
app.get('/api/v1/routines', requireAuth, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const items = Array.from(db.routines.values())
    .filter((r) => r.user_id === user.id && r.deleted_at === null)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((r) => getUserRoutineStats(r, user));

  res.json({ items, total: items.length });
});

app.post('/api/v1/routines', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const user = req.currentUser!;
    const title = String(req.body?.title ?? '').trim();
    const description =
      typeof req.body?.description === 'string' ? req.body.description.trim() || null : null;

    if (!title) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Title is required.');
    }

    enforceRoutinePlanLimit(user);

    const now = nowIso();
    const routine: RoutineRecord = {
      id: crypto.randomUUID(),
      user_id: user.id,
      title,
      description,
      is_active: true,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    db.routines.set(routine.id, routine);
    res.status(201).json(getUserRoutineStats(routine, user));
  } catch (err) {
    next(err);
  }
});

app.get('/api/v1/routines/:id', requireAuth, (req: AuthedRequest, res, next) => {
  const user = req.currentUser!;
  const routine = db.routines.get(param(req.params.id));
  if (!routine || routine.user_id !== user.id || routine.deleted_at !== null) {
    return next(new AppError(404, 'ROUTINE_NOT_FOUND', 'Routine not found.'));
  }
  res.json(getUserRoutineStats(routine, user));
});

app.put('/api/v1/routines/:id', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const user = req.currentUser!;
    const routine = db.routines.get(param(req.params.id));
    if (!routine || routine.user_id !== user.id || routine.deleted_at !== null) {
      throw new AppError(404, 'ROUTINE_NOT_FOUND', 'Routine not found.');
    }

    if (typeof req.body?.title === 'string') {
      const title = req.body.title.trim();
      if (!title) throw new AppError(422, 'VALIDATION_ERROR', 'Title cannot be blank.');
      routine.title = title;
    }
    if ('description' in (req.body ?? {})) {
      routine.description =
        typeof req.body.description === 'string'
          ? req.body.description.trim() || null
          : null;
    }
    routine.updated_at = nowIso();
    res.json(getUserRoutineStats(routine, user));
  } catch (err) {
    next(err);
  }
});

app.delete('/api/v1/routines/:id', requireAuth, (req: AuthedRequest, res, next) => {
  const user = req.currentUser!;
  const routine = db.routines.get(param(req.params.id));
  if (!routine || routine.user_id !== user.id || routine.deleted_at !== null) {
    return next(new AppError(404, 'ROUTINE_NOT_FOUND', 'Routine not found.'));
  }
  routine.deleted_at = nowIso();
  routine.is_active = false;
  res.status(204).end();
});

app.post('/api/v1/routines/:id/check-in', requireAuth, (req: AuthedRequest, res, next) => {
  const user = req.currentUser!;
  const routine = db.routines.get(param(req.params.id));
  if (!routine || routine.user_id !== user.id || routine.deleted_at !== null) {
    return next(new AppError(404, 'ROUTINE_NOT_FOUND', 'Routine not found.'));
  }

  const today = localDateInTz(user.timezone);
  const existing = Array.from(db.checkins.values()).find(
    (c) => c.routine_id === routine.id && c.local_date === today,
  );
  if (!existing) {
    const id = crypto.randomUUID();
    db.checkins.set(id, {
      id,
      routine_id: routine.id,
      user_id: user.id,
      local_date: today,
      timezone: user.timezone,
      created_at: nowIso(),
    });
  }
  res.json(getUserRoutineStats(routine, user));
});

app.delete('/api/v1/routines/:id/check-in', requireAuth, (req: AuthedRequest, res, next) => {
  const user = req.currentUser!;
  const routine = db.routines.get(param(req.params.id));
  if (!routine || routine.user_id !== user.id || routine.deleted_at !== null) {
    return next(new AppError(404, 'ROUTINE_NOT_FOUND', 'Routine not found.'));
  }

  const today = localDateInTz(user.timezone);
  for (const [id, c] of db.checkins.entries()) {
    if (c.routine_id === routine.id && c.local_date === today) {
      db.checkins.delete(id);
    }
  }
  res.json(getUserRoutineStats(routine, user));
});

// ---- Templates & Adoptions ----
app.get('/api/v1/templates', requireAuth, (_req, res) => {
  const items = Array.from(db.templates.values())
    .filter((t) => t.is_published)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  res.json({ items, total: items.length });
});

app.get('/api/v1/templates/adoptions', requireAuth, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const items = Array.from(db.adoptions.values())
    .filter((a) => a.user_id === user.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  res.json({ items, total: items.length });
});

app.post('/api/v1/templates/:id/use', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const user = req.currentUser!;
    const template = db.templates.get(param(req.params.id));
    if (!template || !template.is_published) {
      throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'Routine template not found.');
    }

    const existing = Array.from(db.adoptions.values()).find(
      (a) => a.user_id === user.id && a.template_id === template.id,
    );
    if (existing) {
      return res.json(existing);
    }

    enforceRoutinePlanLimit(user);

    const now = nowIso();
    const routine: RoutineRecord = {
      id: crypto.randomUUID(),
      user_id: user.id,
      title: template.title,
      description: template.description,
      is_active: true,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    db.routines.set(routine.id, routine);

    const adoption: TemplateAdoptionRecord = {
      id: crypto.randomUUID(),
      user_id: user.id,
      template_id: template.id,
      routine_id: routine.id,
      template_title: template.title,
      created_at: now,
    };
    db.adoptions.set(adoption.id, adoption);

    res.json(adoption);
  } catch (err) {
    next(err);
  }
});

// ---- Checklist ----
app.get('/api/v1/checklist-items', requireAuth, (req: AuthedRequest, res) => {
  const items = Array.from(db.checklistItems.values())
    .filter((i) => i.user_id === req.currentUser!.id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const done = items.filter((i) => i.is_done).length;
  res.json({ items, total: items.length, done });
});

app.post('/api/v1/checklist-items', requireAuth, (req: AuthedRequest, res, next) => {
  const title = String(req.body?.title ?? '').trim();
  if (!title) {
    return next(new AppError(422, 'VALIDATION_ERROR', 'Title is required.'));
  }
  const now = nowIso();
  const item: ChecklistItemRecord = {
    id: crypto.randomUUID(),
    user_id: req.currentUser!.id,
    title,
    is_done: false,
    created_at: now,
    updated_at: now,
  };
  db.checklistItems.set(item.id, item);
  res.status(201).json(item);
});

app.put('/api/v1/checklist-items/:id', requireAuth, (req: AuthedRequest, res, next) => {
  const item = db.checklistItems.get(param(req.params.id));
  if (!item || item.user_id !== req.currentUser!.id) {
    return next(new AppError(404, 'CHECKLIST_ITEM_NOT_FOUND', 'Checklist item not found.'));
  }
  if (typeof req.body?.title === 'string') {
    const title = req.body.title.trim();
    if (!title) return next(new AppError(422, 'VALIDATION_ERROR', 'Title cannot be blank.'));
    item.title = title;
  }
  if (typeof req.body?.is_done === 'boolean') {
    item.is_done = req.body.is_done;
  }
  item.updated_at = nowIso();
  res.json(item);
});

app.delete('/api/v1/checklist-items/:id', requireAuth, (req: AuthedRequest, res, next) => {
  const item = db.checklistItems.get(param(req.params.id));
  if (!item || item.user_id !== req.currentUser!.id) {
    return next(new AppError(404, 'CHECKLIST_ITEM_NOT_FOUND', 'Checklist item not found.'));
  }
  db.checklistItems.delete(item.id);
  res.status(204).end();
});

// ---- Notes ----
app.get('/api/v1/notes', requireAuth, (req: AuthedRequest, res) => {
  const items = Array.from(db.notes.values())
    .filter((n) => n.user_id === req.currentUser!.id)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  res.json({ items, total: items.length });
});

app.post('/api/v1/notes', requireAuth, (req: AuthedRequest, res, next) => {
  const title = String(req.body?.title ?? '').trim();
  const content = String(req.body?.content ?? '');
  if (!title) {
    return next(new AppError(422, 'VALIDATION_ERROR', 'Title is required.'));
  }
  const now = nowIso();
  const note: NoteRecord = {
    id: crypto.randomUUID(),
    user_id: req.currentUser!.id,
    title,
    content,
    created_at: now,
    updated_at: now,
  };
  db.notes.set(note.id, note);
  res.status(201).json(note);
});

app.put('/api/v1/notes/:id', requireAuth, (req: AuthedRequest, res, next) => {
  const note = db.notes.get(param(req.params.id));
  if (!note || note.user_id !== req.currentUser!.id) {
    return next(new AppError(404, 'NOTE_NOT_FOUND', 'Note not found.'));
  }
  if (typeof req.body?.title === 'string') {
    const title = req.body.title.trim();
    if (!title) return next(new AppError(422, 'VALIDATION_ERROR', 'Title cannot be blank.'));
    note.title = title;
  }
  if (typeof req.body?.content === 'string') {
    note.content = req.body.content;
  }
  note.updated_at = nowIso();
  res.json(note);
});

app.delete('/api/v1/notes/:id', requireAuth, (req: AuthedRequest, res, next) => {
  const note = db.notes.get(param(req.params.id));
  if (!note || note.user_id !== req.currentUser!.id) {
    return next(new AppError(404, 'NOTE_NOT_FOUND', 'Note not found.'));
  }
  db.notes.delete(note.id);
  res.status(204).end();
});

// ---- Calendar Events ----
app.get('/api/v1/calendar-events', requireAuth, (req: AuthedRequest, res) => {
  const start = typeof req.query.start === 'string' ? req.query.start : null;
  const end = typeof req.query.end === 'string' ? req.query.end : null;
  const items = Array.from(db.calendarEvents.values())
    .filter((e) => {
      if (e.user_id !== req.currentUser!.id) return false;
      if (start && e.event_date < start) return false;
      if (end && e.event_date > end) return false;
      return true;
    })
    .sort(
      (a, b) =>
        a.event_date.localeCompare(b.event_date) ||
        (a.event_time ?? '').localeCompare(b.event_time ?? ''),
    );
  res.json({ items, total: items.length });
});

app.post('/api/v1/calendar-events', requireAuth, (req: AuthedRequest, res, next) => {
  const title = String(req.body?.title ?? '').trim();
  const eventDate = String(req.body?.event_date ?? '').trim();
  const eventTimeRaw =
    typeof req.body?.event_time === 'string' ? req.body.event_time.trim() : '';

  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
    return next(new AppError(422, 'VALIDATION_ERROR', 'Valid title and event_date are required.'));
  }
  const eventTime = eventTimeRaw
    ? eventTimeRaw.length === 5
      ? `${eventTimeRaw}:00`
      : eventTimeRaw
    : null;

  const event: CalendarEventRecord = {
    id: crypto.randomUUID(),
    user_id: req.currentUser!.id,
    title,
    event_date: eventDate,
    event_time: eventTime,
    created_at: nowIso(),
  };
  db.calendarEvents.set(event.id, event);
  res.status(201).json(event);
});

app.delete('/api/v1/calendar-events/:id', requireAuth, (req: AuthedRequest, res, next) => {
  const event = db.calendarEvents.get(param(req.params.id));
  if (!event || event.user_id !== req.currentUser!.id) {
    return next(new AppError(404, 'CALENDAR_EVENT_NOT_FOUND', 'Event not found.'));
  }
  db.calendarEvents.delete(event.id);
  res.status(204).end();
});

// ---- User Broadcasts & Plans Overview ----
app.get('/api/v1/broadcasts', requireAuth, (req: AuthedRequest, res) => {
  const role = req.currentUser!.role;
  const items = Array.from(db.broadcasts.values())
    .filter((b) => b.audience === 'all' || b.audience === role)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  res.json({ items, total: items.length });
});

app.get('/api/v1/plans', requireAuth, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const plans = Array.from(db.plans.values()).filter((p) => p.is_active);
  const currentPlan = db.plans.get(user.plan_code) ?? null;
  res.json({
    current_plan: currentPlan,
    active_routines_count: activeRoutinesCount(user.id),
    plans,
  });
});

// ---- Mentors & Collaboration ----
function mentorSummary(mentor: UserRecord) {
  const profile = db.mentorProfiles.get(mentor.id);
  return {
    id: mentor.id,
    name: displayName(mentor),
    headline: profile?.headline ?? null,
    bio: profile?.bio ?? null,
  };
}

app.get('/api/v1/mentors', requireAuth, (_req, res) => {
  const items = Array.from(db.users.values())
    .filter((u) => u.role === 'mentor' && u.is_active && !u.is_banned)
    .map(mentorSummary);
  res.json({ items, total: items.length });
});

app.get('/api/v1/mentors/selected', requireAuth, (req: AuthedRequest, res) => {
  const grant = getActiveGrantForUser(req.currentUser!.id);
  if (!grant) {
    return res.json({ mentor: null });
  }
  const mentor = db.users.get(grant.mentor_id);
  if (!mentor || mentor.role !== 'mentor') {
    return res.json({ mentor: null });
  }
  res.json({ mentor: mentorSummary(mentor) });
});

app.put('/api/v1/mentors/selected', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const user = req.currentUser!;
    const plan = db.plans.get(user.plan_code);
    if (plan && !plan.mentor_access) {
      throw new AppError(403, 'MENTOR_PLAN_REQUIRED', 'Mentor access requires a Pro plan.');
    }

    const mentorId = String(req.body?.mentor_id ?? '');
    const mentor = db.users.get(mentorId);
    if (!mentor || mentor.role !== 'mentor') {
      throw new AppError(404, 'MENTOR_NOT_FOUND', 'Mentor not found.');
    }
    if (mentor.id === user.id) {
      throw new AppError(400, 'INVALID_ASSIGNMENT', 'Cannot select yourself as mentor.');
    }

    const now = nowIso();
    for (const g of db.mentorGrants.values()) {
      if (g.user_id === user.id && g.mentor_id !== mentor.id && g.revoked_at === null) {
        g.revoked_at = now;
      }
    }

    let existing: MentorGrantRecord | undefined;
    for (const g of db.mentorGrants.values()) {
      if (g.user_id === user.id && g.mentor_id === mentor.id) {
        existing = g;
        break;
      }
    }

    if (existing) {
      existing.revoked_at = null;
      existing.granted_at = now;
    } else {
      const id = crypto.randomUUID();
      db.mentorGrants.set(id, {
        id,
        user_id: user.id,
        mentor_id: mentor.id,
        granted_at: now,
        revoked_at: null,
      });
    }

    res.json(mentorSummary(mentor));
  } catch (err) {
    next(err);
  }
});

app.delete('/api/v1/mentors/selected', requireAuth, (req: AuthedRequest, res) => {
  const now = nowIso();
  for (const g of db.mentorGrants.values()) {
    if (g.user_id === req.currentUser!.id && g.revoked_at === null) {
      g.revoked_at = now;
    }
  }
  res.status(204).end();
});

app.get('/api/v1/mentors/me/clients', requireRole('mentor'), (req: AuthedRequest, res) => {
  const mentor = req.currentUser!;
  const clientIds = new Set<string>();
  for (const g of db.mentorGrants.values()) {
    if (g.mentor_id === mentor.id && g.revoked_at === null) {
      clientIds.add(g.user_id);
    }
  }
  const items = Array.from(clientIds)
    .map((id) => db.users.get(id))
    .filter((u): u is UserRecord => Boolean(u))
    .map((u) => ({ id: u.id, name: displayName(u) }));
  res.json({ items, total: items.length });
});

app.get(
  '/api/v1/mentors/clients/:clientId/routines',
  requireRole('mentor'),
  (req: AuthedRequest, res, next) => {
    const mentor = req.currentUser!;
    const clientId = param(req.params.clientId);
    if (!hasActiveGrant(clientId, mentor.id)) {
      return next(new AppError(403, 'FORBIDDEN', 'Consent required to view client routines.'));
    }
    const client = db.users.get(clientId);
    if (!client) {
      return next(new AppError(404, 'USER_NOT_FOUND', 'Client not found.'));
    }
    const items = Array.from(db.routines.values())
      .filter((r) => r.user_id === client.id && r.deleted_at === null)
      .map((r) => getUserRoutineStats(r, client));
    res.json({ items, total: items.length });
  },
);

// ---- Mentor Messages ----
function resolveMessagePair(
  caller: UserRecord,
  mentorIdParam?: string,
  clientIdParam?: string,
): { userId: string; mentorId: string } {
  if (caller.role === 'mentor' && clientIdParam) {
    if (!hasActiveGrant(clientIdParam, caller.id)) {
      throw new AppError(403, 'FORBIDDEN', 'Active client consent required.');
    }
    return { userId: clientIdParam, mentorId: caller.id };
  }
  const mId = mentorIdParam || getActiveGrantForUser(caller.id)?.mentor_id;
  if (!mId || !hasActiveGrant(caller.id, mId)) {
    throw new AppError(403, 'FORBIDDEN', 'Active mentor grant required.');
  }
  return { userId: caller.id, mentorId: mId };
}

app.get('/api/v1/mentor-messages', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const { userId, mentorId } = resolveMessagePair(
      req.currentUser!,
      typeof req.query.mentor_id === 'string' ? req.query.mentor_id : undefined,
      typeof req.query.client_id === 'string' ? req.query.client_id : undefined,
    );
    const items = Array.from(db.mentorMessages.values())
      .filter((m) => m.user_id === userId && m.mentor_id === mentorId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    res.json({ items, total: items.length });
  } catch (err) {
    next(err);
  }
});

app.post('/api/v1/mentor-messages', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const body = String(req.body?.body ?? '').trim();
    if (!body) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Message body is required.');
    }
    const { userId, mentorId } = resolveMessagePair(
      req.currentUser!,
      typeof req.body?.mentor_id === 'string' ? req.body.mentor_id : undefined,
      typeof req.body?.client_id === 'string' ? req.body.client_id : undefined,
    );
    const msg: MentorMessageRecord = {
      id: crypto.randomUUID(),
      user_id: userId,
      mentor_id: mentorId,
      sender_id: req.currentUser!.id,
      body,
      created_at: nowIso(),
    };
    db.mentorMessages.set(msg.id, msg);
    res.status(201).json(msg);
  } catch (err) {
    next(err);
  }
});

// ---- Mentor Programs ----
app.get('/api/v1/mentor-programs', requireAuth, (req: AuthedRequest, res) => {
  const caller = req.currentUser!;
  const clientId = typeof req.query.client_id === 'string' ? req.query.client_id : null;
  let items = Array.from(db.mentorPrograms.values());
  if (caller.role === 'mentor' && clientId) {
    items = items.filter((p) => p.mentor_id === caller.id && p.user_id === clientId);
  } else {
    items = items.filter((p) => p.user_id === caller.id);
  }
  items.sort((a, b) => b.created_at.localeCompare(a.created_at));
  res.json({ items, total: items.length });
});

app.post('/api/v1/mentor-programs', requireRole('mentor'), (req: AuthedRequest, res, next) => {
  try {
    const mentor = req.currentUser!;
    const clientId = String(req.body?.client_id ?? '');
    const title = String(req.body?.title ?? '').trim();
    const description =
      typeof req.body?.description === 'string' ? req.body.description.trim() || null : null;
    const category = (req.body?.category ?? 'other') as ProgramCategory;

    if (!clientId || !title) {
      throw new AppError(422, 'VALIDATION_ERROR', 'client_id and title are required.');
    }
    if (!hasActiveGrant(clientId, mentor.id)) {
      throw new AppError(403, 'FORBIDDEN', 'Active client consent required.');
    }

    const program: MentorProgramRecord = {
      id: crypto.randomUUID(),
      user_id: clientId,
      mentor_id: mentor.id,
      title,
      description,
      category,
      routine_id: null,
      created_at: nowIso(),
    };
    db.mentorPrograms.set(program.id, program);
    res.status(201).json(program);
  } catch (err) {
    next(err);
  }
});

app.post('/api/v1/mentor-programs/:id/adopt', requireAuth, (req: AuthedRequest, res, next) => {
  try {
    const user = req.currentUser!;
    const program = db.mentorPrograms.get(param(req.params.id));
    if (!program || program.user_id !== user.id) {
      throw new AppError(404, 'NOT_FOUND', 'Program not found.');
    }
    if (program.routine_id) {
      throw new AppError(409, 'PROGRAM_ALREADY_ADOPTED', 'Program already adopted.');
    }

    enforceRoutinePlanLimit(user);

    const now = nowIso();
    const routine: RoutineRecord = {
      id: crypto.randomUUID(),
      user_id: user.id,
      title: program.title,
      description: program.description,
      is_active: true,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    db.routines.set(routine.id, routine);
    program.routine_id = routine.id;
    res.json(program);
  } catch (err) {
    next(err);
  }
});

// ---- Mentor Applications (User) ----
app.get('/api/v1/mentor-applications/me', requireAuth, (req: AuthedRequest, res) => {
  const application =
    Array.from(db.mentorApplications.values()).find((a) => a.user_id === req.currentUser!.id) ??
    null;
  res.json({ application });
});

app.post('/api/v1/mentor-applications', requireRole('user'), (req: AuthedRequest, res, next) => {
  try {
    const user = req.currentUser!;
    const expertise = String(req.body?.expertise ?? '').trim();
    const bio = String(req.body?.bio ?? '').trim();
    const documents =
      typeof req.body?.documents === 'string' ? req.body.documents.trim() || null : null;

    if (!expertise || !bio) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Expertise and bio are required.');
    }

    const now = nowIso();
    let appRecord = Array.from(db.mentorApplications.values()).find(
      (a) => a.user_id === user.id,
    );
    if (appRecord) {
      appRecord.expertise = expertise;
      appRecord.bio = bio;
      appRecord.documents = documents;
      appRecord.status = 'pending';
      appRecord.updated_at = now;
      appRecord.reviewed_at = null;
      appRecord.reviewed_by = null;
    } else {
      appRecord = {
        id: crypto.randomUUID(),
        user_id: user.id,
        expertise,
        bio,
        documents,
        status: 'pending',
        created_at: now,
        updated_at: now,
        reviewed_at: null,
        reviewed_by: null,
      };
      db.mentorApplications.set(appRecord.id, appRecord);
    }

    res.status(201).json(appRecord);
  } catch (err) {
    next(err);
  }
});

// ---- Admin Routes ----
function adminUserResponse(user: UserRecord) {
  const routinesCount = activeRoutinesCount(user.id);
  const grant = getActiveGrantForUser(user.id);
  const mentor = grant ? db.users.get(grant.mentor_id) : undefined;
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    first_name: user.first_name,
    last_name: user.last_name,
    phone_number: user.phone_number,
    role: user.role,
    plan_code: user.plan_code,
    timezone: user.timezone,
    is_active: user.is_active,
    is_banned: user.is_banned,
    created_at: user.created_at,
    routines_count: routinesCount,
    active_mentor_name: mentor ? displayName(mentor) : null,
  };
}

app.get('/api/v1/admin/dashboard', requireRole('admin'), (_req, res) => {
  const users = Array.from(db.users.values());
  const routines = Array.from(db.routines.values()).filter((r) => r.deleted_at === null);
  const checkins = Array.from(db.checkins.values());
  const todayUtc = new Date().toISOString().slice(0, 10);

  const todayCheckins = checkins.filter((c) => c.local_date === todayUtc).length;
  const completionRate =
    routines.length > 0 ? Math.min(100, Math.round((todayCheckins / routines.length) * 100)) : 0;

  const activity = Array.from({ length: 14 }, (_, idx) => {
    const offset = idx - 13;
    const dateKey = shiftDateKey(todayUtc, offset);
    const signups = users.filter((u) => u.created_at.slice(0, 10) === dateKey).length;
    const dayRoutines = routines.filter((r) => r.created_at.slice(0, 10) === dateKey).length;
    const dayCheckins = checkins.filter((c) => c.local_date === dateKey).length;
    const activeIds = new Set<string>();
    for (const r of routines) {
      if (r.created_at.slice(0, 10) === dateKey) activeIds.add(r.user_id);
    }
    for (const c of checkins) {
      if (c.local_date === dateKey) activeIds.add(c.user_id);
    }
    return {
      date: dateKey,
      signups,
      routines: dayRoutines,
      checkins: dayCheckins,
      active_users: activeIds.size,
    };
  });

  res.json({
    total_users: users.length,
    active_users: users.filter((u) => u.is_active).length,
    banned_users: users.filter((u) => u.is_banned).length,
    pro_users: users.filter((u) => u.plan_code === 'pro').length,
    total_routines: routines.length,
    today_checkins: todayCheckins,
    total_checkins: checkins.length,
    completion_rate: completionRate,
    total_mentors: users.filter((u) => u.role === 'mentor').length,
    pending_mentor_requests: Array.from(db.mentorApplications.values()).filter(
      (a) => a.status === 'pending',
    ).length,
    total_mentor_programs: db.mentorPrograms.size,
    active_mentorships: Array.from(db.mentorGrants.values()).filter((g) => g.revoked_at === null)
      .length,
    active_today: activity[activity.length - 1]?.active_users ?? 0,
    total_templates: db.templates.size,
    total_categories: db.categories.size,
    total_broadcasts: db.broadcasts.size,
    activity,
  });
});

app.get('/api/v1/admin/users', requireRole('admin'), (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const role = typeof req.query.role === 'string' ? req.query.role : '';
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const offset = Math.max(0, Number(req.query.offset) || 0);

  const filtered = Array.from(db.users.values())
    .filter((u) => {
      if (search) {
        const hay = `${u.email} ${u.username ?? ''} ${u.first_name ?? ''} ${u.last_name ?? ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      if (role && u.role !== role) return false;
      if (statusFilter === 'banned' && !u.is_banned) return false;
      if (statusFilter === 'disabled' && u.is_active) return false;
      if (statusFilter === 'active' && (!u.is_active || u.is_banned)) return false;
      return true;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  const items = filtered.slice(offset, offset + limit).map(adminUserResponse);
  res.json({ items, total: filtered.length });
});

app.get('/api/v1/admin/users/:id', requireRole('admin'), (req, res, next) => {
  const user = db.users.get(param(req.params.id));
  if (!user) {
    return next(new AppError(404, 'USER_NOT_FOUND', 'User not found.'));
  }
  const routines = Array.from(db.routines.values())
    .filter((r) => r.user_id === user.id && r.deleted_at === null)
    .map((r) => {
      const stats = getUserRoutineStats(r, user);
      return {
        id: stats.id,
        title: stats.title,
        description: stats.description,
        checked_in_today: stats.checked_in_today,
        streak: stats.streak,
        total_checkins: stats.total_checkins,
        created_at: stats.created_at,
      };
    });
  const grant = getActiveGrantForUser(user.id);
  const mentorUser = grant ? db.users.get(grant.mentor_id) : undefined;
  res.json({
    user: adminUserResponse(user),
    routines,
    mentor: mentorUser ? mentorSummary(mentorUser) : null,
  });
});

app.post('/api/v1/admin/users/:id/plan', requireRole('admin'), (req: AuthedRequest, res, next) => {
  const target = db.users.get(param(req.params.id));
  if (!target) {
    return next(new AppError(404, 'USER_NOT_FOUND', 'User not found.'));
  }
  const planCode = req.body?.plan_code === 'pro' ? 'pro' : 'free';
  target.plan_code = planCode;
  recordLog({
    level: 'audit',
    event: 'user.plan_updated',
    message: `${displayName(req.currentUser!)} set ${target.email} plan to ${planCode}`,
    status_code: 200,
    method: 'POST',
    path: req.path,
    actor_id: req.currentUser!.id,
  });
  res.json(adminUserResponse(target));
});

app.post('/api/v1/admin/users/:id/ban', requireRole('admin'), (req: AuthedRequest, res, next) => {
  const admin = req.currentUser!;
  const target = db.users.get(param(req.params.id));
  if (!target) return next(new AppError(404, 'USER_NOT_FOUND', 'User not found.'));
  if (target.id === admin.id) {
    return next(new AppError(400, 'CANNOT_TARGET_SELF', 'Cannot act on self.'));
  }
  if (target.role === 'admin') {
    return next(new AppError(403, 'ADMIN_ACCOUNT_PROTECTED', 'Admin cannot be banned.'));
  }
  const banned = Boolean(req.body?.value);
  target.is_banned = banned;
  if (banned) revokeUserSessions(target.id);
  recordLog({
    level: 'audit',
    event: banned ? 'user.banned' : 'user.unbanned',
    message: `${displayName(admin)} ${banned ? 'banned' : 'unbanned'} ${target.email}`,
    status_code: 200,
    method: 'POST',
    path: req.path,
    actor_id: admin.id,
  });
  res.json(adminUserResponse(target));
});

app.post(
  '/api/v1/admin/users/:id/activation',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const admin = req.currentUser!;
    const target = db.users.get(param(req.params.id));
    if (!target) return next(new AppError(404, 'USER_NOT_FOUND', 'User not found.'));
    if (target.id === admin.id) {
      return next(new AppError(400, 'CANNOT_TARGET_SELF', 'Cannot act on self.'));
    }
    if (target.role === 'admin') {
      return next(new AppError(403, 'ADMIN_ACCOUNT_PROTECTED', 'Admin cannot be disabled.'));
    }
    const active = Boolean(req.body?.value);
    target.is_active = active;
    if (!active) revokeUserSessions(target.id);
    recordLog({
      level: 'audit',
      event: active ? 'user.enabled' : 'user.disabled',
      message: `${displayName(admin)} ${active ? 'enabled' : 'disabled'} ${target.email}`,
      status_code: 200,
      method: 'POST',
      path: req.path,
      actor_id: admin.id,
    });
    res.json(adminUserResponse(target));
  },
);

app.post(
  '/api/v1/admin/users/:id/reset-password',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const admin = req.currentUser!;
    const target = db.users.get(param(req.params.id));
    if (!target) return next(new AppError(404, 'USER_NOT_FOUND', 'User not found.'));
    if (target.id === admin.id) {
      return next(new AppError(400, 'CANNOT_TARGET_SELF', 'Cannot reset own password here.'));
    }
    const temp = crypto.randomBytes(6).toString('base64url');
    target.password_hash = bcrypt.hashSync(temp, 10);
    revokeUserSessions(target.id);
    recordLog({
      level: 'audit',
      event: 'user.password_reset',
      message: `${displayName(admin)} reset password for ${target.email}`,
      status_code: 200,
      method: 'POST',
      path: req.path,
      actor_id: admin.id,
    });
    res.json({ temporary_password: temp });
  },
);

app.get('/api/v1/admin/mentors', requireRole('admin'), (_req, res) => {
  const mentors = Array.from(db.users.values()).filter((u) => u.role === 'mentor');
  const items = mentors.map((m) => {
    const profile = db.mentorProfiles.get(m.id);
    const clientsCount = Array.from(db.mentorGrants.values()).filter(
      (g) => g.mentor_id === m.id && g.revoked_at === null,
    ).length;
    return {
      id: m.id,
      name: displayName(m),
      email: m.email,
      headline: profile?.headline ?? null,
      bio: profile?.bio ?? null,
      clients_count: clientsCount,
      created_at: m.created_at,
    };
  });
  res.json({ items, total: items.length });
});

app.post(
  '/api/v1/admin/mentors/:id/remove',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const mentor = db.users.get(param(req.params.id));
    if (!mentor || mentor.role !== 'mentor') {
      return next(new AppError(404, 'USER_NOT_FOUND', 'Mentor not found.'));
    }
    mentor.role = 'user';
    db.mentorProfiles.delete(mentor.id);
    const now = nowIso();
    for (const g of db.mentorGrants.values()) {
      if (g.mentor_id === mentor.id && g.revoked_at === null) {
        g.revoked_at = now;
      }
    }
    recordLog({
      level: 'audit',
      event: 'mentor.removed',
      message: `${displayName(req.currentUser!)} removed mentor ${mentor.email}`,
      status_code: 204,
      method: 'POST',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.status(204).end();
  },
);

app.post(
  '/api/v1/admin/mentors/assign',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const userId = String(req.body?.user_id ?? '');
    const mentorId = String(req.body?.mentor_id ?? '');
    const user = db.users.get(userId);
    const mentor = db.users.get(mentorId);
    if (!user || !mentor || mentor.role !== 'mentor') {
      return next(new AppError(404, 'USER_NOT_FOUND', 'User or mentor not found.'));
    }
    if (user.id === mentor.id) {
      return next(new AppError(400, 'INVALID_ASSIGNMENT', 'Cannot assign self.'));
    }
    const now = nowIso();
    for (const g of db.mentorGrants.values()) {
      if (g.user_id === user.id && g.mentor_id !== mentor.id && g.revoked_at === null) {
        g.revoked_at = now;
      }
    }
    let grant: MentorGrantRecord | undefined;
    for (const g of db.mentorGrants.values()) {
      if (g.user_id === user.id && g.mentor_id === mentor.id) {
        grant = g;
        break;
      }
    }
    if (grant) {
      grant.revoked_at = null;
      grant.granted_at = now;
    } else {
      const id = crypto.randomUUID();
      db.mentorGrants.set(id, {
        id,
        user_id: user.id,
        mentor_id: mentor.id,
        granted_at: now,
        revoked_at: null,
      });
    }
    recordLog({
      level: 'audit',
      event: 'mentor.assigned',
      message: `${displayName(req.currentUser!)} assigned ${mentor.email} to ${user.email}`,
      status_code: 204,
      method: 'POST',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.status(204).end();
  },
);

app.post(
  '/api/v1/admin/mentors/unassign',
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const userId = String(req.body?.user_id ?? '');
    const mentorId = String(req.body?.mentor_id ?? '');
    const now = nowIso();
    for (const g of db.mentorGrants.values()) {
      if (g.user_id === userId && g.mentor_id === mentorId && g.revoked_at === null) {
        g.revoked_at = now;
      }
    }
    recordLog({
      level: 'audit',
      event: 'mentor.unassigned',
      message: `${displayName(req.currentUser!)} unassigned mentor ${mentorId} from ${userId}`,
      status_code: 204,
      method: 'POST',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.status(204).end();
  },
);

app.get('/api/v1/admin/conversations', requireRole('admin'), (_req, res) => {
  const pairs = new Map<
    string,
    { user_id: string; mentor_id: string; count: number; last_at: string }
  >();
  for (const m of db.mentorMessages.values()) {
    const key = `${m.user_id}:${m.mentor_id}`;
    const cur = pairs.get(key);
    if (!cur) {
      pairs.set(key, {
        user_id: m.user_id,
        mentor_id: m.mentor_id,
        count: 1,
        last_at: m.created_at,
      });
    } else {
      cur.count += 1;
      if (m.created_at > cur.last_at) cur.last_at = m.created_at;
    }
  }
  const items = Array.from(pairs.values())
    .sort((a, b) => b.last_at.localeCompare(a.last_at))
    .map((p) => {
      const user = db.users.get(p.user_id);
      const mentor = db.users.get(p.mentor_id);
      return {
        user_id: p.user_id,
        user_name: user ? displayName(user) : '—',
        user_email: user?.email ?? '—',
        mentor_id: p.mentor_id,
        mentor_name: mentor ? displayName(mentor) : '—',
        mentor_email: mentor?.email ?? '—',
        messages_count: p.count,
        last_message_at: p.last_at,
        has_active_grant: hasActiveGrant(p.user_id, p.mentor_id),
      };
    });
  res.json({ items, total: items.length });
});

app.get(
  '/api/v1/admin/conversations/messages',
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const userId = String(req.query.user_id ?? '');
    const mentorId = String(req.query.mentor_id ?? '');
    const items = Array.from(db.mentorMessages.values())
      .filter((m) => m.user_id === userId && m.mentor_id === mentorId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((m) => {
        const sender = db.users.get(m.sender_id);
        return {
          id: m.id,
          sender_id: m.sender_id,
          sender_name: sender ? displayName(sender) : '—',
          body: m.body,
          created_at: m.created_at,
        };
      });
    recordLog({
      level: 'audit',
      event: 'conversation.inspected',
      message: `${displayName(req.currentUser!)} inspected thread ${userId} <-> ${mentorId}`,
      status_code: 200,
      method: 'GET',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.json({ user_id: userId, mentor_id: mentorId, items });
  },
);

app.get('/api/v1/admin/mentor-applications', requireRole('admin'), (req, res) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
  const items = Array.from(db.mentorApplications.values())
    .filter((a) => !statusFilter || a.status === statusFilter)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((a) => {
      const applicant = db.users.get(a.user_id);
      return {
        ...a,
        applicant_name: applicant ? displayName(applicant) : '—',
        applicant_email: applicant?.email ?? '—',
      };
    });
  res.json({ items, total: items.length });
});

app.post(
  '/api/v1/admin/mentor-applications/:id/approve',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const appRec = db.mentorApplications.get(param(req.params.id));
    if (!appRec) {
      return next(new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found.'));
    }
    const now = nowIso();
    appRec.status = 'approved';
    appRec.reviewed_at = now;
    appRec.reviewed_by = req.currentUser!.id;
    appRec.updated_at = now;

    const user = db.users.get(appRec.user_id);
    if (user) {
      user.role = 'mentor';
      db.mentorProfiles.set(user.id, {
        user_id: user.id,
        headline: appRec.expertise,
        bio: appRec.bio,
        created_at: now,
      });
    }
    recordLog({
      level: 'audit',
      event: 'mentor_application.approved',
      message: `${displayName(req.currentUser!)} approved mentor application ${appRec.id}`,
      status_code: 200,
      method: 'POST',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.json(appRec);
  },
);

app.post(
  '/api/v1/admin/mentor-applications/:id/reject',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const appRec = db.mentorApplications.get(param(req.params.id));
    if (!appRec) {
      return next(new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found.'));
    }
    const now = nowIso();
    appRec.status = 'rejected';
    appRec.reviewed_at = now;
    appRec.reviewed_by = req.currentUser!.id;
    appRec.updated_at = now;
    recordLog({
      level: 'audit',
      event: 'mentor_application.rejected',
      message: `${displayName(req.currentUser!)} rejected mentor application ${appRec.id}`,
      status_code: 200,
      method: 'POST',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.json(appRec);
  },
);

app.get('/api/v1/admin/templates', requireRole('admin'), (_req, res) => {
  const items = Array.from(db.templates.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((t) => ({
      ...t,
      adoptions_count: Array.from(db.adoptions.values()).filter(
        (a) => a.template_id === t.id,
      ).length,
    }));
  res.json({ items, total: items.length });
});

app.post('/api/v1/admin/templates', requireRole('admin'), (req: AuthedRequest, res, next) => {
  const title = String(req.body?.title ?? '').trim();
  if (!title) return next(new AppError(422, 'VALIDATION_ERROR', 'Title is required.'));
  const now = nowIso();
  const tpl: RoutineTemplateRecord = {
    id: crypto.randomUUID(),
    title,
    description:
      typeof req.body?.description === 'string' ? req.body.description.trim() || null : null,
    category: typeof req.body?.category === 'string' ? req.body.category.trim() || null : null,
    duration_days:
      typeof req.body?.duration_days === 'number' ? req.body.duration_days : null,
    is_published: req.body?.is_published !== false,
    created_at: now,
    updated_at: now,
  };
  db.templates.set(tpl.id, tpl);
  recordLog({
    level: 'audit',
    event: 'template.created',
    message: `${displayName(req.currentUser!)} created template ${title}`,
    status_code: 201,
    method: 'POST',
    path: req.path,
    actor_id: req.currentUser!.id,
  });
  res.status(201).json(tpl);
});

app.put('/api/v1/admin/templates/:id', requireRole('admin'), (req: AuthedRequest, res, next) => {
  const tpl = db.templates.get(param(req.params.id));
  if (!tpl) return next(new AppError(404, 'TEMPLATE_NOT_FOUND', 'Template not found.'));
  if (typeof req.body?.title === 'string') {
    const title = req.body.title.trim();
    if (!title) return next(new AppError(422, 'VALIDATION_ERROR', 'Title cannot be blank.'));
    tpl.title = title;
  }
  if ('description' in (req.body ?? {})) {
    tpl.description =
      typeof req.body.description === 'string' ? req.body.description.trim() || null : null;
  }
  if ('category' in (req.body ?? {})) {
    tpl.category =
      typeof req.body.category === 'string' ? req.body.category.trim() || null : null;
  }
  if ('duration_days' in (req.body ?? {})) {
    tpl.duration_days =
      typeof req.body.duration_days === 'number' ? req.body.duration_days : null;
  }
  if (typeof req.body?.is_published === 'boolean') {
    tpl.is_published = req.body.is_published;
  }
  tpl.updated_at = nowIso();
  recordLog({
    level: 'audit',
    event: 'template.updated',
    message: `${displayName(req.currentUser!)} updated template ${tpl.title}`,
    status_code: 200,
    method: 'PUT',
    path: req.path,
    actor_id: req.currentUser!.id,
  });
  res.json(tpl);
});

app.delete(
  '/api/v1/admin/templates/:id',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const tpl = db.templates.get(param(req.params.id));
    if (!tpl) return next(new AppError(404, 'TEMPLATE_NOT_FOUND', 'Template not found.'));
    db.templates.delete(tpl.id);
    recordLog({
      level: 'audit',
      event: 'template.deleted',
      message: `${displayName(req.currentUser!)} deleted template ${tpl.title}`,
      status_code: 204,
      method: 'DELETE',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.status(204).end();
  },
);

app.get('/api/v1/admin/categories', requireRole('admin'), (_req, res) => {
  const items = Array.from(db.categories.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  res.json({ items, total: items.length });
});

app.post('/api/v1/admin/categories', requireRole('admin'), (req: AuthedRequest, res, next) => {
  const name = String(req.body?.name ?? '').trim();
  if (!name) return next(new AppError(422, 'VALIDATION_ERROR', 'Name is required.'));
  for (const c of db.categories.values()) {
    if (c.name.toLowerCase() === name.toLowerCase()) {
      return next(new AppError(409, 'CATEGORY_ALREADY_EXISTS', 'Category already exists.'));
    }
  }
  const cat: HabitCategoryRecord = {
    id: crypto.randomUUID(),
    name,
    description:
      typeof req.body?.description === 'string' ? req.body.description.trim() || null : null,
    color: typeof req.body?.color === 'string' ? req.body.color : '#7c3aed',
    created_at: nowIso(),
  };
  db.categories.set(cat.id, cat);
  recordLog({
    level: 'audit',
    event: 'category.created',
    message: `${displayName(req.currentUser!)} created category ${name}`,
    status_code: 201,
    method: 'POST',
    path: req.path,
    actor_id: req.currentUser!.id,
  });
  res.status(201).json(cat);
});

app.put(
  '/api/v1/admin/categories/:id',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const cat = db.categories.get(param(req.params.id));
    if (!cat) return next(new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found.'));
    if (typeof req.body?.name === 'string') {
      const name = req.body.name.trim();
      if (!name) return next(new AppError(422, 'VALIDATION_ERROR', 'Name cannot be blank.'));
      cat.name = name;
    }
    if ('description' in (req.body ?? {})) {
      cat.description =
        typeof req.body.description === 'string' ? req.body.description.trim() || null : null;
    }
    if (typeof req.body?.color === 'string') {
      cat.color = req.body.color;
    }
    recordLog({
      level: 'audit',
      event: 'category.updated',
      message: `${displayName(req.currentUser!)} updated category ${cat.name}`,
      status_code: 200,
      method: 'PUT',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.json(cat);
  },
);

app.delete(
  '/api/v1/admin/categories/:id',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const cat = db.categories.get(param(req.params.id));
    if (!cat) return next(new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found.'));
    db.categories.delete(cat.id);
    recordLog({
      level: 'audit',
      event: 'category.deleted',
      message: `${displayName(req.currentUser!)} deleted category ${cat.name}`,
      status_code: 204,
      method: 'DELETE',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.status(204).end();
  },
);

app.get('/api/v1/admin/plans', requireRole('admin'), (_req, res) => {
  const users = Array.from(db.users.values());
  const items = Array.from(db.plans.values()).map((p) => ({
    ...p,
    subscribers_count: users.filter((u) => u.plan_code === p.code).length,
  }));
  res.json({ items, total: items.length });
});

app.put('/api/v1/admin/plans/:id', requireRole('admin'), (req: AuthedRequest, res, next) => {
  const plan = Array.from(db.plans.values()).find((p) => p.id === param(req.params.id));
  if (!plan) return next(new AppError(404, 'NOT_FOUND', 'Plan not found.'));
  if (typeof req.body?.name === 'string' && req.body.name.trim()) {
    plan.name = req.body.name.trim();
  }
  if (typeof req.body?.description === 'string' && req.body.description.trim()) {
    plan.description = req.body.description.trim();
  }
  if (typeof req.body?.price_monthly_toman === 'number') {
    plan.price_monthly_toman = req.body.price_monthly_toman;
  }
  if ('max_routines' in (req.body ?? {})) {
    plan.max_routines =
      typeof req.body.max_routines === 'number' ? req.body.max_routines : null;
  }
  if (typeof req.body?.mentor_access === 'boolean') {
    plan.mentor_access = req.body.mentor_access;
  }
  if (typeof req.body?.is_active === 'boolean') {
    plan.is_active = req.body.is_active;
  }
  plan.updated_at = nowIso();
  recordLog({
    level: 'audit',
    event: 'plan.updated',
    message: `${displayName(req.currentUser!)} updated plan ${plan.code}`,
    status_code: 200,
    method: 'PUT',
    path: req.path,
    actor_id: req.currentUser!.id,
  });
  res.json({
    ...plan,
    subscribers_count: Array.from(db.users.values()).filter((u) => u.plan_code === plan.code)
      .length,
  });
});

app.get('/api/v1/admin/broadcasts', requireRole('admin'), (_req, res) => {
  const users = Array.from(db.users.values());
  const items = Array.from(db.broadcasts.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((b) => ({
      ...b,
      recipients:
        b.audience === 'all'
          ? users.length
          : users.filter((u) => u.role === b.audience).length,
    }));
  res.json({ items, total: items.length });
});

app.post('/api/v1/admin/broadcasts', requireRole('admin'), (req: AuthedRequest, res, next) => {
  const title = String(req.body?.title ?? '').trim();
  const body = String(req.body?.body ?? '').trim();
  const audience =
    req.body?.audience === 'user' || req.body?.audience === 'mentor'
      ? req.body.audience
      : 'all';
  if (!title || !body) {
    return next(new AppError(422, 'VALIDATION_ERROR', 'Title and body are required.'));
  }
  const broadcast: BroadcastRecord = {
    id: crypto.randomUUID(),
    title,
    body,
    audience,
    created_by: req.currentUser!.id,
    created_at: nowIso(),
  };
  db.broadcasts.set(broadcast.id, broadcast);
  recordLog({
    level: 'audit',
    event: 'broadcast.sent',
    message: `${displayName(req.currentUser!)} sent broadcast ${title}`,
    status_code: 201,
    method: 'POST',
    path: req.path,
    actor_id: req.currentUser!.id,
  });
  const users = Array.from(db.users.values());
  res.status(201).json({
    ...broadcast,
    recipients:
      audience === 'all' ? users.length : users.filter((u) => u.role === audience).length,
  });
});

app.delete(
  '/api/v1/admin/broadcasts/:id',
  requireRole('admin'),
  (req: AuthedRequest, res, next) => {
    const b = db.broadcasts.get(param(req.params.id));
    if (!b) return next(new AppError(404, 'BROADCAST_NOT_FOUND', 'Broadcast not found.'));
    db.broadcasts.delete(b.id);
    recordLog({
      level: 'audit',
      event: 'broadcast.deleted',
      message: `${displayName(req.currentUser!)} deleted broadcast ${b.title}`,
      status_code: 204,
      method: 'DELETE',
      path: req.path,
      actor_id: req.currentUser!.id,
    });
    res.status(204).end();
  },
);

app.get('/api/v1/admin/logs', requireRole('admin'), (req, res) => {
  const level = typeof req.query.level === 'string' ? req.query.level : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);

  const filtered = db.logs.filter((row) => {
    if (level && row.level !== level) return false;
    if (search) {
      const hay = `${row.message} ${row.event} ${row.path ?? ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  res.json({
    items: filtered.slice(offset, offset + limit),
    total: filtered.length,
  });
});

// Unknown API routes return JSON 404
app.use('/api', (_req, res) => {
  sendError(res, 404, 'NOT_FOUND', 'API route not found.');
});

// Centralized Error Handler
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    if (req.path.startsWith('/api/v1/') && err.status >= 400) {
      recordLog({
        level: err.status >= 500 ? 'error' : 'warning',
        event: 'request.failed',
        message: `${req.method} ${req.path} responded ${err.status}`,
        status_code: err.status,
        method: req.method,
        path: req.path,
        actor_id: null,
      });
    }
    return sendError(res, err.status, err.code, err.message);
  }
  console.error('[server error]', err);
  return sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error.');
});

// ---------------------------------------------------------------------------
// Boot Frontend (Vite Middleware in Dev, Static Dist in Prod)
// ---------------------------------------------------------------------------
async function start(): Promise<void> {
  seedInitialData();
  app.set('trust proxy', 1);

  let vite: { middlewares: express.RequestHandler; close: () => Promise<void> } | null = null;

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve('frontend/dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    vite = await createViteServer({
      configFile: path.resolve('frontend/vite.config.ts'),
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: false,
      },
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Routine Yar listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = async () => {
    server.close();
    if (vite) {
      await vite.close().catch(() => {});
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => {
    void shutdown();
  });
  process.on('SIGINT', () => {
    void shutdown();
  });
}

void start();
