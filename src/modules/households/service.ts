import type { Db } from '../../db/index.js';
import type { MemberNeed } from '../../lib/diet.js';
import { badRequest } from '../../lib/http.js';

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: 'owner' | 'member';
  joinedAt: string;
}

export function listMembers(db: Db, householdId: string): Member[] {
  return db
    .prepare<[string], Member>(
      `SELECT u.id AS userId, u.name, u.email, m.role, m.joined_at AS joinedAt
       FROM household_members m JOIN users u ON u.id = m.user_id
       WHERE m.household_id = ? ORDER BY m.role DESC, m.joined_at, u.name`,
    )
    .all(householdId);
}

/** Dietary needs of every current member. */
export function listMemberNeeds(db: Db, householdId: string): MemberNeed[] {
  return db
    .prepare<[string], MemberNeed>(
      `SELECT u.id AS userId, u.name AS userName, d.type, d.name
       FROM household_members m
       JOIN users u ON u.id = m.user_id
       JOIN dietary_needs d ON d.user_id = u.id
       WHERE m.household_id = ? ORDER BY m.joined_at, u.id, d.type, d.name`,
    )
    .all(householdId);
}

/** Rejects the request unless every id belongs to a current member. */
export function assertMembers(db: Db, householdId: string, userIds: string[], field: string): void {
  const members = new Set(listMembers(db, householdId).map((member) => member.userId));
  const unknown = userIds.filter((id) => !members.has(id));
  if (unknown.length > 0) {
    throw badRequest(`${field} must only contain household members`, { field, unknown });
  }
}

/** Removes a member along with everything in the household that still points at them. */
export function removeMember(db: Db, householdId: string, userId: string, now: string): void {
  db.transaction(() => {
    db.prepare('DELETE FROM household_members WHERE household_id = ? AND user_id = ?').run(
      householdId, userId,
    );
    db.prepare('UPDATE menu_entries SET cook_id = NULL WHERE household_id = ? AND cook_id = ?').run(
      householdId, userId,
    );
    db.prepare(
      `UPDATE menu_entries
       SET attendee_ids = (SELECT json_group_array(value) FROM json_each(attendee_ids) WHERE value <> @userId)
       WHERE household_id = @householdId AND attendee_ids IS NOT NULL`,
    ).run({ householdId, userId });
    db.prepare(
      `UPDATE shopping_items SET assigned_to = NULL
       WHERE assigned_to = ? AND list_id IN (SELECT id FROM shopping_lists WHERE household_id = ?)`,
    ).run(userId, householdId);
    // Otherwise they could use their own link to walk straight back in.
    db.prepare(
      'UPDATE invites SET revoked_at = ? WHERE household_id = ? AND created_by = ? AND revoked_at IS NULL',
    ).run(now, householdId, userId);
  })();
}
