import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { hashPassword, signToken, verifyPassword, type AuthUser } from '../../lib/auth.js';
import { nowIso } from '../../lib/dates.js';
import { conflict, parse, unauthorized } from '../../lib/http.js';
import { emailField, nameField } from '../../lib/schemas.js';

const registerSchema = z.object({
  email: emailField,
  name: nameField(80),
  password: z
    .string()
    .min(8)
    // bcrypt silently ignores everything past 72 bytes.
    .refine((value) => Buffer.byteLength(value) <= 72, 'Password must be at most 72 bytes'),
});

const loginSchema = z.object({ email: emailField, password: z.string().min(1).max(200) });

export function authRoutes({ db, config }: AppContext): Router {
  const router = Router();
  const emailTaken = db.prepare('SELECT 1 FROM users WHERE email = ?');
  // Compared against when the email is unknown, so that timing does not reveal it.
  const dummyHash = hashPassword(randomUUID(), config.bcryptRounds);

  router.post('/register', async (req, res) => {
    const body = parse(registerSchema, req.body);
    if (emailTaken.get(body.email)) throw conflict('Email is already registered');
    const passwordHash = await hashPassword(body.password, config.bcryptRounds);

    const user: AuthUser = {
      id: randomUUID(), email: body.email, name: body.name, createdAt: nowIso(),
    };
    const { changes } = db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (email) DO NOTHING`,
      )
      .run(user.id, user.email, user.name, passwordHash, user.createdAt);
    // A concurrent request may have taken the email while we were hashing.
    if (changes === 0) throw conflict('Email is already registered');
    res.status(201).json({ token: signToken(user.id, config.jwtSecret), user });
  });

  router.post('/login', async (req, res) => {
    const body = parse(loginSchema, req.body);
    const row = db
      .prepare<[string], AuthUser & { passwordHash: string }>(
        `SELECT id, email, name, created_at AS createdAt, password_hash AS passwordHash
         FROM users WHERE email = ?`,
      )
      .get(body.email);
    const valid = await verifyPassword(body.password, row?.passwordHash ?? (await dummyHash));
    if (!row || !valid) throw unauthorized('Incorrect email or password');
    const { passwordHash: _hash, ...user } = row;
    res.json({ token: signToken(user.id, config.jwtSecret), user });
  });

  return router;
}
