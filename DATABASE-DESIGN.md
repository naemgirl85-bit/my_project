# طراحی پایگاه داده سامانه «روتین یار» (Database Design)

**نسخه سند:** ۱.۰  
**پروژه:** روتین یار (Routine Yar)  
**موتورهای هدف:** SQLite (محیط توسعه و تست‌های سریع واحد/یکپارچه) ← مهاجرت کامل و استاندارد به **PostgreSQL 16+** در محیط تولید (با مدیریت مهاجرت از طریق **Alembic** و **SQLAlchemy 2.x**).  
**هدف سند:** تحلیل کامل موجودیت‌ها، مشخصات جداول، نوع داده‌ها، کلیدهای اصلی و خارجی، قیدهای یکتایی، جداول امنیتی و ممیزی، ایندکس‌های پیشنهادی، نمودار ERD با Mermaid و استراتژی مهاجرت بدون اصطکاک به PostgreSQL.

---

## ۱. اصول حاکم بر طراحی پایگاه داده

1. **سازگاری دوگانه SQLite و PostgreSQL:** تمام نوع‌داده‌ها، کلیدهای خارجی و قیدهای یکتایی به‌گونه‌ای طراحی شده‌اند که بین SQLite و PostgreSQL قابل حمل باشند و منطق برنامه از SQL وابسته به SQLite استفاده نکند (ADR-0002).
2. **شناسه‌های UUID:** استفاده از `UUID` (در SQLite به‌صورت `CHAR(36)` / نوع قابل حمل `Uuid` در SQLAlchemy و در PostgreSQL به‌صورت نوع بومی `UUID`) برای جلوگیری از پیش‌بینی‌پذیری شناسه‌ها (جلوگیری از حملات IDOR مبتنی بر شمارنده).
3. **مدل زمانی دقیق (UTC + IANA):** تمام لحظه‌های زمانی (`created_at`, `expires_at`, `revoked_at`) به‌صورت `TIMESTAMPTZ` در PostgreSQL (UTC) ذخیره می‌شوند، اما تاریخ محلی تیک روتین (`local_date` از نوع `DATE`) همراه با `timezone` (شناسه IANA در لحظه ثبت) برای محاسبه دقیق زنجیره و مرز روز نگهداری می‌شود (ADR-0003 و ADR-0004).
4. **یکتایی در سطح دیتابیس:** قوانین حیاتی مانند یکتا بودن تیک روزانه `(routine_id, local_date)`، یکتا بودن ایمیل/نام کاربری، یکتا بودن فعال‌سازی قالب `(user_id, template_id)` و یکتا بودن رضایت فعال `(user_id, mentor_id)` با قید دیتابیس تضمین می‌شوند، نه فقط با کد اپلیکیشن.
5. **حذف نرم (Soft Delete) و حفظ تاریخچه:** روتین‌ها از `deleted_at` و دسترسی‌های منتور از `revoked_at` استفاده می‌کنند تا تاریخچه تداوم، پذیرش برنامه‌ها و ممیزی امنیتی هرگز از بین نرود.

---

## ۲. نمودار ارتباط موجودیت‌ها (ERD) با Mermaid

```mermaid
erDiagram
    users ||--o{ refresh_tokens : "has sessions"
    users ||--o{ password_reset_tokens : "requests reset"
    users ||--o{ routines : "owns"
    users ||--o{ checklist_items : "owns"
    users ||--o{ notes : "owns"
    users ||--o{ calendar_events : "owns"
    users ||--o| mentor_profiles : "has profile if mentor"
    users ||--o| mentor_applications : "submits"
    users ||--o{ mentor_grants : "grants consent as client"
    users ||--o{ mentor_grants : "receives consent as mentor"
    users ||--o{ mentor_messages : "participates"
    users ||--o{ mentor_programs : "receives / sends"
    users ||--o{ routine_template_adoptions : "adopts"
    users ||--o{ broadcasts : "creates (admin)"
    users ||--o{ system_logs : "acts as actor"

    subscription_plans ||--o{ users : "assigned via plan_code"

    routines ||--o{ routine_checkins : "tracked by"
    routines ||--o| mentor_programs : "created from"
    routines ||--o| routine_template_adoptions : "created from"

    habit_categories ||--o{ routine_templates : "categorizes"
    routine_templates ||--o{ routine_template_adoptions : "adopted via"
```

---

## ۳. تحلیل دقیق جداول و موجودیت‌ها

### ۳.۱. هسته هویت، امنیت و اشتراک

#### ۱) جدول `users` (حساب‌های کاربری)
نگهدارنده هویت یکپارچه برای تمامی نقش‌ها (`user`، `mentor`، `admin`) و اطلاعات پروفایل و منطقه زمانی.

| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه یکتای کاربر |
| `email` | `VARCHAR(255)` | `TEXT` | `NOT NULL, UNIQUE` | ایمیل (نرمال‌سازی‌شده به حروف کوچک) |
| `username` | `VARCHAR(64)` | `TEXT` | `UNIQUE, NULL` | نام کاربری یکتا |
| `password_hash` | `TEXT` | `TEXT` | `NOT NULL` | هش Argon2id در بک‌اند تولیدی |
| `role` | `VARCHAR(16)` | `TEXT` | `NOT NULL, CHECK IN ('user','mentor','admin')` | نقش سمت سرور (پیش‌فرض `user`) |
| `plan_code` | `VARCHAR(32)` | `TEXT` | `NOT NULL, FK -> subscription_plans(code)` | کد پلن فعال (`free` یا `pro`) |
| `is_active` | `BOOLEAN` | `INTEGER` | `NOT NULL DEFAULT TRUE` | فعال بودن حساب |
| `is_banned` | `BOOLEAN` | `INTEGER` | `NOT NULL DEFAULT FALSE` | مسدود شدن توسط مدیر |
| `timezone` | `VARCHAR(64)` | `TEXT` | `NOT NULL DEFAULT 'UTC'` | شناسه منطقه زمانی IANA (مانند `Asia/Tehran`) |
| `first_name` | `VARCHAR(100)` | `TEXT` | `NULL` | نام |
| `last_name` | `VARCHAR(100)` | `TEXT` | `NULL` | نام خانوادگی |
| `phone_number` | `VARCHAR(32)` | `TEXT` | `NULL` | شماره موبایل نرمال‌سازی‌شده |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ایجاد حساب (UTC) |

#### ۲) جدول `refresh_tokens` (جدول امنیتی نشست‌ها و چرخش توکن)
پشتیبانی از Refresh Token Rotation، ابطال نشست هنگام خروج/مسدودی و تشخیص Replay Attack با `family_id`.

| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه رکورد توکن |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | مالک نشست |
| `token_hash` | `CHAR(64)` | `TEXT` | `NOT NULL, UNIQUE` | هش SHA-256 توکن (هرگز متن خام ذخیره نمی‌شود) |
| `family_id` | `UUID` | `CHAR(36)` | `NOT NULL` | شناسه خانواده چرخش توکن برای کشف استفاده مجدد |
| `expires_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان انقضا (مثلاً ۱۴ روز) |
| `revoked_at` | `TIMESTAMPTZ` | `TEXT` | `NULL` | زمان ابطال؛ `NULL` یعنی معتبر |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان صدور |

#### ۳) جدول `password_reset_tokens` (جدول امنیتی بازنشانی رمز)
توکن‌های کوتاه‌عمر و یک‌بارمصرف بازیابی رمز عبور (F-022).

| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه رکورد |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | کاربر درخواست‌دهنده |
| `token_hash` | `CHAR(64)` | `TEXT` | `NOT NULL, UNIQUE` | هش SHA-256 توکن بازنشانی |
| `expires_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | انقضای کوتاه‌مدت (مثلاً ۳۰ دقیقه) |
| `used_at` | `TIMESTAMPTZ` | `TEXT` | `NULL` | زمان مصرف؛ تضمین یک‌بارمصرف بودن |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ایجاد درخواست |

#### ۴) جدول `subscription_plans` (پلن‌ها و محدودیت‌های اشتراک)
تعریف تعرفه، سقف روتین‌ها و دسترسی منتور برای اعمال سمت سرور (ADR-0009).

| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه پلن |
| `code` | `VARCHAR(32)` | `TEXT` | `NOT NULL, UNIQUE` | کد یکتا (`free`, `pro`) |
| `name` | `VARCHAR(100)` | `TEXT` | `NOT NULL` | نام نمایشی فارسی |
| `description` | `VARCHAR(400)` | `TEXT` | `NOT NULL` | توضیحات پلن |
| `price_monthly_toman` | `INTEGER` | `INTEGER` | `NOT NULL DEFAULT 0, CHECK >= 0` | تعرفه ماهانه به تومان |
| `max_routines` | `INTEGER` | `INTEGER` | `NULL, CHECK (max_routines IS NULL OR max_routines > 0)` | حداکثر روتین فعال (`NULL` = نامحدود) |
| `mentor_access` | `BOOLEAN` | `INTEGER` | `NOT NULL DEFAULT FALSE` | مجوز انتخاب و گفتگو با منتور |
| `is_active` | `BOOLEAN` | `INTEGER` | `NOT NULL DEFAULT TRUE` | فعال بودن پلن |
| `updated_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | آخرین به‌روزرسانی |

---

### ۳.۲. هسته روتین‌ها و تیک روزانه (`Check-ins`)

#### ۵) جدول `routines` (روتین‌های کاربران)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه روتین |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | مالک روتین |
| `title` | `VARCHAR(200)` | `TEXT` | `NOT NULL` | عنوان روتین |
| `description` | `TEXT` | `TEXT` | `NULL` | توضیحات اختیاری |
| `is_active` | `BOOLEAN` | `INTEGER` | `NOT NULL DEFAULT TRUE` | وضعیت فعال/غیرفعال |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ایجاد |
| `updated_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | آخرین ویرایش |
| `deleted_at` | `TIMESTAMPTZ` | `TEXT` | `NULL` | حذف نرم برای حفظ تاریخچه |

#### ۶) جدول `routine_checkins` (ثبت تیک روزانه و زنجیره تداوم)
مهم‌ترین جدول از منظر صحت زمانی و هم‌زمانی (ADR-0003 و ADR-0004).

| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه ثبت تیک |
| `routine_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> routines(id) ON DELETE CASCADE` | روتین مربوطه |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | مالک روتین |
| `local_date` | `DATE` | `TEXT` | `NOT NULL` | تاریخ محلی (`YYYY-MM-DD`) در منطقه زمانی کاربر |
| `timezone` | `VARCHAR(64)` | `TEXT` | `NOT NULL` | اسنپ‌شات منطقه زمانی IANA در لحظه ثبت |
| `status` | `VARCHAR(16)` | `TEXT` | `NOT NULL DEFAULT 'done'` | وضعیت (`done` / `skipped`) |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | لحظه دقیق UTC ثبت تیک |

- **قید یکتایی حیاتی:** `CONSTRAINT uq_checkin_routine_local_date UNIQUE (routine_id, local_date)` که هم در SQLite و هم در PostgreSQL از ثبت تیک تکراری در یک روز محلی در شرایط هم‌زمانی جلوگیری می‌کند.

---

### ۳.۳. ابزارهای شخصی کاربر

#### ۷) جدول `checklist_items` (چک‌لیست روزانه)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه آیتم |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | مالک |
| `title` | `VARCHAR(255)` | `TEXT` | `NOT NULL` | عنوان کار |
| `is_done` | `BOOLEAN` | `INTEGER` | `NOT NULL DEFAULT FALSE` | وضعیت انجام |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ایجاد |
| `updated_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | آخرین تغییر |

#### ۸) جدول `notes` (یادداشت‌های شخصی)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه یادداشت |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | مالک |
| `title` | `VARCHAR(200)` | `TEXT` | `NOT NULL` | عنوان یادداشت |
| `content` | `TEXT` | `TEXT` | `NOT NULL DEFAULT ''` | متن کامل |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ایجاد |
| `updated_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | آخرین ویرایش |

#### ۹) جدول `calendar_events` (رویدادهای تقویم)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه رویداد |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | مالک |
| `title` | `VARCHAR(200)` | `TEXT` | `NOT NULL` | عنوان رویداد |
| `event_date` | `DATE` | `TEXT` | `NOT NULL` | تاریخ رویداد (`YYYY-MM-DD`) |
| `event_time` | `TIME` | `TEXT` | `NULL` | ساعت اختیاری (`HH:MM`) |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ثبت |

---

### ۳.۴. اکوسیستم منتورینگ و کنترل رضایت

#### ۱۰) جدول `mentor_profiles` (پروفایل عمومی منتورها)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `user_id` | `UUID` | `CHAR(36)` | `PK, FK -> users(id) ON DELETE CASCADE` | شناسه کاربر مربی (رابطه ۱ به ۱) |
| `headline` | `VARCHAR(200)` | `TEXT` | `NULL` | عنوان تخصصی |
| `bio` | `TEXT` | `TEXT` | `NULL` | معرفی و رویکرد مربی |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ایجاد پروفایل |

#### ۱۱) جدول `mentor_applications` (درخواست‌های مربی شدن)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه درخواست |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, UNIQUE, FK -> users(id) ON DELETE CASCADE` | یک درخواست جاری به ازای هر کاربر |
| `expertise` | `VARCHAR(200)` | `TEXT` | `NOT NULL` | حوزه تخصص |
| `bio` | `TEXT` | `TEXT` | `NOT NULL` | رزومه و سوابق |
| `documents` | `TEXT` | `TEXT` | `NULL` | لینک مدارک و مستندات |
| `status` | `VARCHAR(16)` | `TEXT` | `NOT NULL, CHECK IN ('pending','approved','rejected')` | وضعیت بررسی |
| `reviewed_by` | `UUID` | `CHAR(36)` | `NULL, FK -> users(id) ON DELETE SET NULL` | مدیر بررسی‌کننده |
| `reviewed_at` | `TIMESTAMPTZ` | `TEXT` | `NULL` | زمان بررسی |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ثبت |
| `updated_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | آخرین به‌روزرسانی |

#### ۱۲) جدول `mentor_grants` (جدول امنیتی رضایت دسترسی منتور)
هسته حریم خصوصی سامانه (ADR-0007): هیچ منتوری بدون وجود سطر فعال (`revoked_at IS NULL`) مجاز به خواندن داده‌های کاربر نیست.

| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه رضایت |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | کاربر اعطاکننده رضایت |
| `mentor_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | مربی دریافت‌کننده دسترسی |
| `granted_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان اعطای رضایت |
| `revoked_at` | `TIMESTAMPTZ` | `TEXT` | `NULL` | زمان لغو؛ `NULL` = رضایت فعال |

- **قید پیشنهادی PostgreSQL (Partial Unique Index):** `CREATE UNIQUE INDEX uq_active_mentor_grant ON mentor_grants (user_id, mentor_id) WHERE revoked_at IS NULL;` تا در عین نگهداری تاریخچه لغوها، هم‌زمان فقط یک رضایت فعال بین یک زوج کاربر-منتور وجود داشته باشد.

#### ۱۳) جدول `mentor_messages` (رشته گفتگوی کاربر و منتور)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه پیام |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | شناسه موکل در رشته گفتگو |
| `mentor_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | شناسه مربی در رشته گفتگو |
| `sender_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | فرستنده واقعی پیام |
| `body` | `TEXT` | `TEXT` | `NOT NULL` | متن پیام |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ارسال |

#### ۱۴) جدول `mentor_programs` (برنامه‌های پیشنهادی مربی)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه برنامه |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | موکل هدف |
| `mentor_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | مربی ارسال‌کننده |
| `title` | `VARCHAR(200)` | `TEXT` | `NOT NULL` | عنوان برنامه |
| `description` | `TEXT` | `TEXT` | `NULL` | شرح برنامه |
| `category` | `VARCHAR(16)` | `TEXT` | `NOT NULL, CHECK IN ('study','sport','life','other')` | دسته‌بندی |
| `routine_id` | `UUID` | `CHAR(36)` | `NULL, FK -> routines(id) ON DELETE SET NULL` | شناسه روتین ساخته‌شده پس از پذیرش توسط کاربر |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ارسال |

---

### ۳.۵. محتوای مدیریتی، اعلان‌ها و ممیزی امنیتی

#### ۱۵) جدول `habit_categories` (دسته‌بندی عادت‌ها)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه دسته‌بندی |
| `name` | `VARCHAR(60)` | `TEXT` | `NOT NULL, UNIQUE` | نام یکتای دسته‌بندی |
| `description` | `VARCHAR(255)` | `TEXT` | `NULL` | توضیح کوتاه |
| `color` | `VARCHAR(16)` | `TEXT` | `NOT NULL DEFAULT '#7c3aed'` | کد رنگ نمایشی |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ایجاد |

#### ۱۶) جدول `routine_templates` (قالب‌های آماده روتین)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه قالب |
| `title` | `VARCHAR(200)` | `TEXT` | `NOT NULL` | عنوان قالب |
| `description` | `TEXT` | `TEXT` | `NULL` | توضیحات |
| `category` | `VARCHAR(60)` | `TEXT` | `NULL` | نام دسته‌بندی |
| `duration_days` | `INTEGER` | `INTEGER` | `NULL, CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 365)` | مدت پیشنهادی به روز |
| `is_published` | `BOOLEAN` | `INTEGER` | `NOT NULL DEFAULT TRUE` | وضعیت انتشار برای کاربران |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ایجاد |
| `updated_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | آخرین ویرایش |

#### ۱۷) جدول `routine_template_adoptions` (فعال‌سازی قالب توسط کاربران)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه پذیرش |
| `user_id` | `UUID` | `CHAR(36)` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | کاربر فعال‌کننده |
| `template_id` | `UUID` | `CHAR(36)` | `NULL, FK -> routine_templates(id) ON DELETE SET NULL` | قالب مرجع |
| `routine_id` | `UUID` | `CHAR(36)` | `NULL, FK -> routines(id) ON DELETE SET NULL` | روتین ساخته‌شده |
| `template_title` | `VARCHAR(200)` | `TEXT` | `NOT NULL` | اسنپ‌شات عنوان قالب در لحظه فعال‌سازی |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان فعال‌سازی |

- **قید یکتایی:** `UNIQUE (user_id, template_id)` برای تضمین عملیات تکرارپذیر (Idempotent) فعال‌سازی قالب.

#### ۱۸) جدول `broadcasts` (اعلان‌های سراسری)
| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه اعلان |
| `title` | `VARCHAR(200)` | `TEXT` | `NOT NULL` | عنوان اعلان |
| `body` | `TEXT` | `TEXT` | `NOT NULL` | متن پیام |
| `audience` | `VARCHAR(16)` | `TEXT` | `NOT NULL, CHECK IN ('all','user','mentor')` | مخاطب هدف |
| `created_by` | `UUID` | `CHAR(36)` | `NULL, FK -> users(id) ON DELETE SET NULL` | مدیر صادرکننده |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان ثبت |

#### ۱۹) جدول `system_logs` (جدول امنیتی، خطاها و لاگ ممیزی / Audit Log)
ثبت تمامی تغییرات نقش، اعطا/لغو رضایت، تغییرات پلن، اقدامات ادمین و خطاهای بحرانی درخواست‌ها.

| نام ستون | نوع در PostgreSQL | نوع در SQLite | کلید / قید | توضیح |
|---|---|---|---|---|
| `id` | `UUID` | `CHAR(36)` | `PK` | شناسه رکورد لاگ |
| `level` | `VARCHAR(16)` | `TEXT` | `NOT NULL, CHECK IN ('error','warning','info','audit')` | سطح رخداد |
| `event` | `VARCHAR(120)` | `TEXT` | `NOT NULL` | کد رویداد (مانند `consent.revoked`, `admin.user_banned`) |
| `message` | `TEXT` | `TEXT` | `NOT NULL` | شرح بدون نشت اسرار یا پیام‌های خصوصی |
| `status_code` | `INTEGER` | `INTEGER` | `NULL` | کد وضعیت HTTP |
| `method` | `VARCHAR(10)` | `TEXT` | `NULL` | متد HTTP |
| `path` | `VARCHAR(255)` | `TEXT` | `NULL` | مسیر اندپوینت |
| `actor_id` | `UUID` | `CHAR(36)` | `NULL, FK -> users(id) ON DELETE SET NULL` | کاربر یا مدیر عامل اقدام |
| `created_at` | `TIMESTAMPTZ` | `TEXT` | `NOT NULL` | زمان وقوع (UTC) |

---

## ۴. استراتژی ایندکس‌گذاری (Indexing Strategy)

ایندکس‌های زیر برای حفظ زمان پاسخ زیر ۵۰۰ میلی‌ثانیه در جداول پرترافیک و کوئری‌های امنیتی ضروری هستند:

| جدول | نام ایندکس | ستون‌ها / شرط | هدف عملکردی و امنیتی |
|---|---|---|---|
| `users` | `idx_users_role_status` | `(role, is_active, is_banned)` | فیلتر سریع لیست کاربران در پنل ادمین |
| `refresh_tokens` | `idx_refresh_tokens_user_family` | `(user_id, family_id, revoked_at)` | ابطال سریع خانواده نشست در خروج یا مسدودی |
| `routines` | `idx_routines_user_active` | `(user_id, is_active) WHERE deleted_at IS NULL` | شمارش سهمیه پلن و لیست روتین‌های فعال |
| `routine_checkins` | `uq_checkin_routine_local_date` | `UNIQUE (routine_id, local_date)` | تضمین یکتایی تیک روزانه در سطح دیتابیس |
| `routine_checkins` | `idx_checkins_user_date` | `(user_id, local_date DESC)` | محاسبه آمار روزانه داشبورد ادمین و زنجیره |
| `mentor_grants` | `uq_active_mentor_grant` | `UNIQUE (user_id, mentor_id) WHERE revoked_at IS NULL` | تضمین حداکثر یک رضایت فعال و بررسی لحظه‌ای |
| `mentor_grants` | `idx_mentor_grants_mentor_active` | `(mentor_id) WHERE revoked_at IS NULL` | واکشی فوری لیست موکل‌های مجاز مربی |
| `mentor_messages` | `idx_mentor_messages_thread` | `(user_id, mentor_id, created_at)` | بارگذاری مرتب‌شده تاریخچه گفتگو |
| `calendar_events` | `idx_calendar_user_date` | `(user_id, event_date, event_time)` | بارگذاری رویدادهای ماه و یادآورهای امروز |
| `system_logs` | `idx_system_logs_level_time` | `(level, created_at DESC)` | فیلتر و صفحه‌بندی سریع لاگ‌های ممیزی ادمین |

---

## ۵. نکات و چک‌لیست مهاجرت به PostgreSQL

1. **مدیریت مهاجرت‌ها با Alembic:** تمامی تغییرات اسکیما منحصراً از طریق فایل‌های نسخه Alembic انجام می‌شود و هرگز در محیط تولید از `Base.metadata.create_all()` استفاده نمی‌شود.
2. **تفاوت نوع‌ها بین SQLite و PostgreSQL:**
   - در SQLAlchemy 2.x از نوع‌های استاندارد و قابل‌حمل `Uuid`، `DateTime(timezone=True)`، `Date` و `Boolean` استفاده شود تا در تولید اسکیما برای PostgreSQL به `UUID`، `TIMESTAMPTZ`، `DATE` و `BOOLEAN` نگاشت شوند.
   - برای `TIMESTAMPTZ` و پردازش تاریخ محلی در کوئری‌ها، کتابخانه `zoneinfo` پایتون و عملگرهای استاندارد تاریخ PostgreSQL (`AT TIME ZONE`) استفاده شود و از توابع اختصاصی SQLite (مانند `strftime`) در کد بک‌اند پرهیز گردد.
3. **قیدهای جزئی (Partial Indexes):** اندکس‌های شرطی با `WHERE deleted_at IS NULL` یا `WHERE revoked_at IS NULL` در هر دو موتور PostgreSQL 16+ و SQLite 3.8+ پشتیبانی می‌شوند و با `postgresql_where` / `sqlite_where` در Alembic تعریف می‌شوند.
4. **بکاپ و تست مهاجرت:** پیش از استقرار هر اسکریپت مهاجرت روی تولید، اجرای `alembic upgrade head` و `alembic downgrade -1` روی یک نمونه واقعی PostgreSQL در پایپ‌لاین CI الزامی است.
5. **نکته محیط اجرای فعلی (Container Runtime):** در نسخه اجرایی وب فعلی (`server.ts`)، مدل داده‌ها به‌صورت هم‌ارز در حافظه (`Map`) برای نمایش دمو نگهداری می‌شود؛ هنگام اتصال به دیتابیس واقعی (مانند PostgreSQL / AI Studio Cloud SQL)، همین اسکیما و ایندکس‌ها به‌طور مستقیم قابل اعمال است.
