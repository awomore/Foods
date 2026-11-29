const express = require('express');
const router = express.Router();
const { authenticate, optionalAuth } = require('../middleware/auth');
const { sql } = require('../supabase/db');
const jwt = require('jsonwebtoken');
const { toMinor } = require('../payments/money');
const { PaymentError, verifyPayment, consumeClaim } = require('../payments/claims');
const { recordSale } = require('../payments/creatorSales');
const { notifyAndPush } = require('../services/push');
const { msg } = require('../notifications/i18n');

function stripLessonVideos(course) {
  if (!Array.isArray(course?.lessons)) return course;
  return {
    ...course,
    lessons: course.lessons.map(l => l?.is_free_preview ? l : { ...l, video_url: undefined, has_video: !!l?.video_url }),
  };
}

// ── GET /api/courses — public listing ────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const { cook_id, category, difficulty, q, sort = 'popular', limit = 20, offset = 0 } = req.query;
    const term = q ? `%${q.toLowerCase()}%` : null;
    const lim  = Math.min(+limit, 100);
    const off  = +offset;

    const courses = await sql`
      SELECT
        c.*,
        cp.display_name   AS cook_name,
        cp.username       AS cook_username,
        u.avatar_url      AS cook_avatar,
        cp.average_rating AS cook_rating,
        cp.trust_score    AS cook_trust_score,
        cp.creator_types  AS cook_types
      FROM courses c
      JOIN cook_profiles cp ON cp.id = c.cook_id
      JOIN users u ON u.id = cp.user_id
      WHERE c.is_published = true
        AND cp.verification_status = 'approved'
        AND (${cook_id ?? null}::uuid IS NULL OR c.cook_id = ${cook_id ?? null}::uuid)
        AND (${category ?? null}::text IS NULL OR c.category = ${category ?? null})
        AND (${difficulty ?? null}::text IS NULL OR c.difficulty_level = ${difficulty ?? null})
        AND (
          ${term}::text IS NULL
          OR LOWER(c.title) LIKE ${term ?? ''}
          OR LOWER(COALESCE(c.description,'')) LIKE ${term ?? ''}
          OR LOWER(cp.display_name) LIKE ${term ?? ''}
        )
      ORDER BY
        CASE WHEN ${sort} = 'newest' THEN EXTRACT(EPOCH FROM c.created_at) END DESC NULLS LAST,
        CASE WHEN ${sort} = 'price'  THEN c.price                          END ASC  NULLS LAST,
        -- 'popular' uses 90-day enrollment velocity so old courses don't dominate forever
        CASE WHEN ${sort} NOT IN ('newest','price') THEN (
          SELECT COUNT(*) FROM course_enrollments ce
          WHERE ce.course_id = c.id AND ce.enrolled_at >= NOW() - INTERVAL '90 days'
        ) END DESC NULLS LAST,
        c.enrollment_count DESC
      LIMIT ${lim} OFFSET ${off}
    `;
    // A listing never carries lesson videos (they are what a student pays for).
    res.json({ courses: courses.map(stripLessonVideos) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch courses' });
  }
});

// ── GET /api/courses/my — cook's own courses ─────────────────────────────────
router.get('/my', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.json({ courses: [] });
    const courses = await sql`
      SELECT * FROM courses WHERE cook_id = ${cooks[0].id} ORDER BY created_at DESC
    `;
    res.json({ courses });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch courses' });
  }
});

// ── GET /api/courses/:id ──────────────────────────────────────────────────────
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const rows = await sql`
      SELECT c.*, cp.display_name AS cook_name, cp.avatar_url AS cook_avatar, cp.bio AS cook_bio,
             cp.user_id AS owner_user_id
      FROM courses c JOIN cook_profiles cp ON cp.id = c.cook_id
      WHERE c.id = ${req.params.id}
    `;
    if (!rows.length) return res.status(404).json({ error: 'Course not found' });
    const { owner_user_id, ...course } = rows[0];

    const isOwner = !!req.user?.id && req.user.id === owner_user_id;
    let isEnrolled = false;
    if (req.user?.id && !isOwner) {
      const [e] = await sql`SELECT 1 FROM course_enrollments WHERE course_id = ${course.id} AND user_id = ${req.user.id}`;
      isEnrolled = !!e;
    }
    // A paid lesson's video is what the student pays for: only the creator,
    // enrolled students and free-preview lessons get its address.
    const lessons = Array.isArray(course.lessons) ? course.lessons : [];
    course.lessons = lessons.map(l => (isOwner || isEnrolled || l?.is_free_preview)
      ? l
      : { ...l, video_url: undefined, has_video: !!l?.video_url });
    res.json({ course: { ...course, is_owner: isOwner, is_enrolled: isEnrolled } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch course' });
  }
});

// ── POST /api/courses — create course ────────────────────────────────────────
router.post('/', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id, currency_code FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });

    const {
      title, description, cover_image, price, difficulty_level,
      duration_hours, category, tags, lessons, is_free,
    } = req.body;

    if (!title) return res.status(400).json({ error: 'title required' });

    const [course] = await sql`
      INSERT INTO courses (
        cook_id, title, description, cover_image, price, difficulty_level,
        duration_hours, category, tags, lessons, is_free,
        lesson_count, currency, currency_code
      ) VALUES (
        ${cooks[0].id}, ${title}, ${description ?? null},
        ${cover_image ?? null}, ${price ?? 0},
        ${difficulty_level ?? null}, ${duration_hours ?? null},
        ${category ?? null}, ${tags ?? []}::text[],
        ${sql.json(lessons ?? [])}::jsonb, ${is_free ?? false},
        ${(lessons ?? []).length},
        ${cooks[0].currency_code}, ${cooks[0].currency_code}
      ) RETURNING *
    `;
    res.status(201).json({ course });
  } catch (err) {
    console.error('course create:', err);
    res.status(500).json({ error: 'Failed to create course' });
  }
});

// ── PATCH /api/courses/:id — update course ────────────────────────────────────
router.patch('/:id', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });

    const fields = req.body;
    const allowed = [
      'title','description','cover_image','price','difficulty_level',
      'duration_hours','category','tags','lessons','is_free','is_published',
    ];

    const setClauses = [];
    const vals = [];
    for (const [k, v] of Object.entries(fields)) {
      if (allowed.includes(k)) {
        setClauses.push(k);
        vals.push(k === 'tags' ? JSON.stringify(v) : k === 'lessons' ? JSON.stringify(v) : v);
      }
    }
    if (!setClauses.length) return res.status(400).json({ error: 'No valid fields to update' });

    const lessonCount = fields.lessons ? fields.lessons.length : undefined;

    const [updated] = await sql`
      UPDATE courses SET
        title            = COALESCE(${fields.title ?? null}, title),
        description      = COALESCE(${fields.description ?? null}, description),
        cover_image      = COALESCE(${fields.cover_image ?? null}, cover_image),
        price            = COALESCE(${fields.price ?? null}, price),
        difficulty_level = COALESCE(${fields.difficulty_level ?? null}, difficulty_level),
        duration_hours   = COALESCE(${fields.duration_hours ?? null}, duration_hours),
        category         = COALESCE(${fields.category ?? null}, category),
        tags             = COALESCE(${fields.tags ?? null}::text[], tags),
        lessons          = COALESCE(${fields.lessons ? sql.json(fields.lessons) : null}::jsonb, lessons),
        lesson_count     = COALESCE(${lessonCount ?? null}, lesson_count),
        is_free          = COALESCE(${fields.is_free ?? null}, is_free),
        is_published     = COALESCE(${fields.is_published ?? null}, is_published),
        updated_at       = NOW()
      WHERE id = ${req.params.id} AND cook_id = ${cooks[0].id}
      RETURNING *
    `;
    if (!updated) return res.status(404).json({ error: 'Course not found' });
    res.json({ course: updated });
  } catch (err) {
    console.error('course update:', err);
    res.status(500).json({ error: 'Failed to update course' });
  }
});

// ── POST /api/courses/:id/enroll — enroll after payment ──────────────────────
router.post('/:id/enroll', authenticate, async (req, res) => {
  try {
    const { tx_ref } = req.body;
    const courses = await sql`SELECT * FROM courses WHERE id = ${req.params.id} AND is_published = true`;
    if (!courses.length) return res.status(404).json({ error: 'Course not found' });
    const course = courses[0];

    // Require a verified payment for paid courses, spent only on this one.
    const isPaid = !course.is_free && parseFloat(course.price ?? 0) > 0;
    const currency = course.currency_code ?? 'NGN';
    let paidMinor = null;
    if (isPaid) {
      if (!tx_ref) return res.status(400).json({ error: 'tx_ref required for paid courses' });
      const already = await sql`
        SELECT * FROM course_enrollments WHERE course_id = ${req.params.id} AND user_id = ${req.user.id} AND tx_ref = ${tx_ref}
      `;
      if (already.length) return res.json({ enrollment: already[0], already_applied: true });
      ({ paidMinor } = await verifyPayment({
        reference: tx_ref, userId: req.user.id, currency, amountMinor: toMinor(course.price, currency),
      }));
    }

    const [enroll] = await sql.begin(async sql => {
      if (isPaid) {
        await consumeClaim(sql, { reference: tx_ref, purpose: 'course', userId: req.user.id, currency, paidMinor, useMinor: paidMinor });
        await recordSale(sql, {
          cookId: course.cook_id, sourceType: 'course', sourceId: course.id,
          buyerId: req.user.id, txRef: tx_ref, price: course.price, currency,
        });
      }
      return sql`
        INSERT INTO course_enrollments (course_id, user_id, tx_ref, amount_paid)
        VALUES (${req.params.id}, ${req.user.id}, ${isPaid ? tx_ref : null}, ${isPaid ? course.price : 0})
        ON CONFLICT (course_id, user_id) DO UPDATE SET tx_ref = EXCLUDED.tx_ref, amount_paid = EXCLUDED.amount_paid
        RETURNING *
      `;
    });

    await sql`UPDATE courses SET enrollment_count = enrollment_count + 1 WHERE id = ${req.params.id}`;

    // Notify cook of new enrollment (fire-and-forget)
    const [cookOwner] = await sql`SELECT cp.user_id, u.full_name AS student_name
      FROM courses c
      JOIN cook_profiles cp ON cp.id = c.cook_id
      JOIN users u ON u.id = ${req.user.id}
      WHERE c.id = ${req.params.id}`.catch(() => []);
    if (cookOwner) {
      notifyAndPush(
        cookOwner.user_id,
        'course_enrollment',
        msg('course.enrolled.title'),
        msg('course.enrolled.body', { name: cookOwner.student_name ?? msg('common.someone'), course: course.title }),
        { course_id: req.params.id, student_id: req.user.id },
      ).catch(() => {});
    }

    res.status(201).json({ enrollment: enroll });
  } catch (err) {
    if (err instanceof PaymentError) return res.status(err.status).json({ error: err.message });
    res.status(500).json({ error: 'Failed to enroll' });
  }
});

// ── GET /api/courses/:id/my-progress — enrolled user progress ────────────────
router.get('/:id/my-progress', authenticate, async (req, res) => {
  try {
    const rows = await sql`
      SELECT * FROM course_enrollments
      WHERE course_id = ${req.params.id} AND user_id = ${req.user.id}
    `;
    if (!rows.length) return res.status(404).json({ error: 'Not enrolled' });
    res.json({ enrollment: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch progress' });
  }
});

// ── PATCH /api/courses/:id/progress — update lesson progress ─────────────────
router.patch('/:id/progress', authenticate, async (req, res) => {
  try {
    const { lessons_completed, total_lessons } = req.body;
    if (lessons_completed == null) return res.status(400).json({ error: 'lessons_completed required' });

    const course = await sql`SELECT lesson_count FROM courses WHERE id = ${req.params.id}`;
    const totalLessons = total_lessons ?? course[0]?.lesson_count ?? 1;
    const progressPct  = Math.min(100, Math.round((lessons_completed / totalLessons) * 100));
    const isComplete   = progressPct >= 100;

    const [updated] = await sql`
      UPDATE course_enrollments SET
        lessons_completed = ${lessons_completed},
        progress_pct      = ${progressPct},
        completed_at      = CASE WHEN ${isComplete} AND completed_at IS NULL THEN NOW() ELSE completed_at END
      WHERE course_id = ${req.params.id} AND user_id = ${req.user.id}
      RETURNING *
    `;
    if (!updated) return res.status(404).json({ error: 'Enrollment not found' });
    res.json({ enrollment: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update progress' });
  }
});

// ── POST /api/courses/:id/certificate — issue certificate on completion ────────
router.post('/:id/certificate', authenticate, async (req, res) => {
  try {
    const enrollment = await sql`
      SELECT ce.*, c.title AS course_title, u.full_name, cp.display_name AS cook_name
      FROM course_enrollments ce
      JOIN courses c ON c.id = ce.course_id
      JOIN users u ON u.id = ce.user_id
      JOIN cook_profiles cp ON cp.id = c.cook_id
      WHERE ce.course_id = ${req.params.id} AND ce.user_id = ${req.user.id}
    `;
    if (!enrollment.length) return res.status(404).json({ error: 'Enrollment not found' });
    const e = enrollment[0];

    if (e.progress_pct < 100) {
      return res.status(400).json({ error: 'Course not yet completed — certificate unavailable' });
    }
    if (e.certificate_issued) {
      return res.json({ enrollment: e, message: 'Certificate already issued' });
    }

    // Generate a certificate URL — in production this would call a PDF/image generator
    // For now we construct a verifiable deep-link URL
    const certToken = jwt.sign(
      { course_id: e.course_id, user_id: e.user_id },
      process.env.JWT_SECRET,
      { noTimestamp: false }
    );
    const certificateUrl = `${process.env.APP_BASE_URL ?? 'https://foodsbyme-production.up.railway.app'}/certificate/${certToken}`;

    const [updated] = await sql`
      UPDATE course_enrollments SET
        certificate_issued    = true,
        certificate_url       = ${certificateUrl},
        certificate_issued_at = NOW()
      WHERE course_id = ${req.params.id} AND user_id = ${req.user.id}
      RETURNING *
    `;
    res.json({ enrollment: updated, certificate_url: certificateUrl });
  } catch (err) {
    res.status(500).json({ error: 'Failed to issue certificate' });
  }
});

// ── GET /api/courses/:id/students — cook sees enrolled students ───────────────
router.get('/:id/students', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });

    const { limit = 50, offset = 0 } = req.query;
    const students = await sql`
      SELECT ce.*, u.full_name, u.avatar_url, u.phone
      FROM course_enrollments ce
      JOIN users u ON u.id = ce.user_id
      JOIN courses c ON c.id = ce.course_id
      WHERE ce.course_id = ${req.params.id} AND c.cook_id = ${cooks[0].id}
      ORDER BY ce.enrolled_at DESC
      LIMIT ${Math.min(+limit, 100)} OFFSET ${+offset}
    `;
    const total = await sql`
      SELECT COUNT(*) FROM course_enrollments ce
      JOIN courses c ON c.id = ce.course_id
      WHERE ce.course_id = ${req.params.id} AND c.cook_id = ${cooks[0].id}
    `;
    res.json({ students, total: parseInt(total[0].count, 10) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch students' });
  }
});

// ── GET /api/courses/my/enrolled — customer sees their enrolled courses ────────
router.get('/my/enrolled', authenticate, async (req, res) => {
  try {
    const enrollments = await sql`
      SELECT ce.*, c.title, c.cover_image, c.difficulty_level, c.duration_hours,
             cp.display_name AS cook_name, cp.avatar_url AS cook_avatar
      FROM course_enrollments ce
      JOIN courses c ON c.id = ce.course_id
      JOIN cook_profiles cp ON cp.id = c.cook_id
      WHERE ce.user_id = ${req.user.id}
      ORDER BY ce.enrolled_at DESC
    `;
    res.json({ enrollments });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch enrolled courses' });
  }
});

// ── GET /api/courses/my/certificates — customer's earned certificates ──────────
router.get('/my/certificates', authenticate, async (req, res) => {
  try {
    const certs = await sql`
      SELECT ce.certificate_url, ce.certificate_issued_at, c.title,
             cp.display_name AS cook_name, cp.brand_logo AS cook_logo
      FROM course_enrollments ce
      JOIN courses c ON c.id = ce.course_id
      JOIN cook_profiles cp ON cp.id = c.cook_id
      WHERE ce.user_id = ${req.user.id} AND ce.certificate_issued = true
      ORDER BY ce.certificate_issued_at DESC
    `;
    res.json({ certificates: certs });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch certificates' });
  }
});

module.exports = router;
