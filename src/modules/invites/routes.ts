import { randomBytes, randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { currentUser, findMembership, membershipOf, requireMember } from '../../lib/auth.js';
import { nowIso } from '../../lib/dates.js';
import { forbidden, gone, notFound, param, parse } from '../../lib/http.js';
import { emailField } from '../../lib/schemas.js';

const DAY_MS = 86_400_000;

interface InviteRow {
  id: string;
  householdId: string;
  code: string;
  createdBy: string | null;
  email: string | null;
  maxUses: number;
  uses: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

type InviteStatus = 'valid' | 'revoked' | 'expired' | 'used_up';

const COLUMNS = `id, household_id AS householdId, code, created_by AS createdBy, email,
  max_uses AS maxUses, uses, expires_at AS expiresAt, revoked_at AS revokedAt, created_at AS createdAt`;

const createSchema = z.object({
  email: emailField.nullish(),
  maxUses: z.number().int().min(1).max(100).optional(),
  expiresInDays: z.number().int().min(1).max(90).default(7),
});

function statusOf(invite: InviteRow): InviteStatus {
  if (invite.revokedAt) return 'revoked';
  if (Date.parse(invite.expiresAt) <= Date.now()) return 'expired';
  if (invite.uses >= invite.maxUses) return 'used_up';
  return 'valid';
}

const REASONS: Record<Exclude<InviteStatus, 'valid'>, string> = {
  revoked: 'This invite has been revoked',
  expired: 'This invite has expired',
  used_up: 'This invite has already been used',
};

/** Mounted at /households/:id/invites. */
export function householdInviteRoutes(ctx: AppContext): Router {
  const { db, config } = ctx;
  const router = Router({ mergeParams: true });
  router.use(requireMember(ctx));

  const present = (invite: InviteRow) => ({
    ...invite,
    status: statusOf(invite),
    url: `${config.appUrl}/join/${invite.code}`,
  });

  router.get('/', (req, res) => {
    const rows = db
      .prepare<[string], InviteRow>(
        `SELECT ${COLUMNS} FROM invites WHERE household_id = ? ORDER BY created_at DESC, rowid DESC`,
      )
      .all(param(req, 'id'));
    res.json({ invites: rows.map(present) });
  });

  router.post('/', (req, res) => {
    const body = parse(createSchema, req.body);
    const invite: InviteRow = {
      id: randomUUID(),
      householdId: param(req, 'id'),
      code: randomBytes(12).toString('base64url'),
      createdBy: currentUser(req).id,
      email: body.email ?? null,
      maxUses: body.maxUses ?? (body.email ? 1 : 10),
      uses: 0,
      expiresAt: new Date(Date.now() + body.expiresInDays * DAY_MS).toISOString(),
      revokedAt: null,
      createdAt: nowIso(),
    };
    db.prepare(
      `INSERT INTO invites (id, household_id, code, created_by, email, max_uses, expires_at, created_at)
       VALUES (@id, @householdId, @code, @createdBy, @email, @maxUses, @expiresAt, @createdAt)`,
    ).run(invite);
    res.status(201).json({ invite: present(invite) });
  });

  router.delete('/:inviteId', (req, res) => {
    const invite = db
      .prepare<[string, string], InviteRow>(
        `SELECT ${COLUMNS} FROM invites WHERE id = ? AND household_id = ?`,
      )
      .get(param(req, 'inviteId'), param(req, 'id'));
    if (!invite) throw notFound('Invite');
    if (membershipOf(req).role !== 'owner' && invite.createdBy !== currentUser(req).id) {
      throw forbidden('Only the owner or the person who created the invite can revoke it');
    }
    db.prepare('UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(
      nowIso(), invite.id,
    );
    res.status(204).end();
  });

  return router;
}

/** Mounted at /invites. Only the preview is public. */
export function inviteRoutes({ db }: AppContext, auth: RequestHandler): Router {
  const router = Router();

  const findByCode = (code: string): InviteRow => {
    const invite = db
      .prepare<[string], InviteRow>(`SELECT ${COLUMNS} FROM invites WHERE code = ?`)
      .get(code);
    if (!invite) throw notFound('Invite');
    return invite;
  };

  router.get('/:code', (req, res) => {
    const invite = findByCode(param(req, 'code'));
    const info = db
      .prepare<[string, string], { householdName: string; inviterName: string | null; memberCount: number }>(
        `SELECT h.name AS householdName,
           (SELECT name FROM users WHERE id = i.created_by) AS inviterName,
           (SELECT COUNT(*) FROM household_members WHERE household_id = h.id) AS memberCount
         FROM invites i JOIN households h ON h.id = i.household_id
         WHERE i.id = ? AND h.id = ?`,
      )
      .get(invite.id, invite.householdId);
    const status = statusOf(invite);
    res.json({
      invite: {
        ...info,
        expiresAt: invite.expiresAt,
        valid: status === 'valid',
        status,
        // The address itself stays private: this endpoint needs no token.
        emailLocked: invite.email !== null,
      },
    });
  });

  router.post('/:code/accept', auth, (req, res) => {
    const user = currentUser(req);
    const result = db
      .transaction(() => {
        const invite = findByCode(param(req, 'code'));
        if (findMembership(db, invite.householdId, user.id)) {
          return { householdId: invite.householdId, alreadyMember: true };
        }
        const status = statusOf(invite);
        if (status !== 'valid') throw gone(REASONS[status]);
        if (invite.email && invite.email.toLowerCase() !== user.email.toLowerCase()) {
          throw forbidden('This invite is for a different email address');
        }
        db.prepare('UPDATE invites SET uses = uses + 1 WHERE id = ?').run(invite.id);
        db.prepare(
          "INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
        ).run(invite.householdId, user.id, nowIso());
        return { householdId: invite.householdId, alreadyMember: false };
      })
      .immediate();
    res.json(result);
  });

  return router;
}
