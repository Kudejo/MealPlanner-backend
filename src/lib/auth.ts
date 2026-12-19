import bcrypt from 'bcryptjs';
import type { Request, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import type { AppContext } from '../context.js';
import type { Db } from '../db/index.js';
import { forbidden, notFound, param, unauthorized } from './http.js';

const TOKEN_TTL = '7d';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  createdAt: string;
}

export interface Membership {
  householdId: string;
  role: 'owner' | 'member';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      membership?: Membership;
    }
  }
}

export const hashPassword = (password: string, rounds: number) => bcrypt.hash(password, rounds);
export const verifyPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

export const signToken = (userId: string, secret: string): string =>
  jwt.sign({}, secret, { subject: userId, expiresIn: TOKEN_TTL, algorithm: 'HS256' });

function readToken(token: string, secret: string): string | undefined {
  try {
    const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    return typeof payload === 'string' ? undefined : payload.sub;
  } catch {
    return undefined;
  }
}

/** Requires a valid bearer token whose user still exists. */
export function requireAuth({ db, config }: AppContext): RequestHandler {
  const findUser = db.prepare<[string], AuthUser>(
    'SELECT id, email, name, created_at AS createdAt FROM users WHERE id = ?',
  );
  return (req, _res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw unauthorized();
    const userId = readToken(token, config.jwtSecret);
    const user = userId ? findUser.get(userId) : undefined;
    if (!user) throw unauthorized('Invalid or expired token');
    req.user = user;
    next();
  };
}

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export function findMembership(db: Db, householdId: string, userId: string): Membership | undefined {
  return db
    .prepare<[string, string], Membership>(
      `SELECT household_id AS householdId, role FROM household_members
       WHERE household_id = ? AND user_id = ?`,
    )
    .get(householdId, userId);
}

/** Non-members get 404, so that a household's existence is not revealed. */
export function requireMember({ db }: AppContext): RequestHandler {
  return (req, _res, next) => {
    const membership = findMembership(db, param(req, 'id'), currentUser(req).id);
    if (!membership) throw notFound('Household');
    req.membership = membership;
    next();
  };
}

/** The membership that a membership middleware attached to this request. */
export function membershipOf(req: Request): Membership {
  if (!req.membership) throw new Error('Route is missing its membership middleware');
  return req.membership;
}

export const requireOwner: RequestHandler = (req, _res, next) => {
  if (membershipOf(req).role !== 'owner') throw forbidden('Only the household owner can do this');
  next();
};
