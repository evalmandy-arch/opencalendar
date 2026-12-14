import { eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { session } from "@/db/schema";

/** Delete every session of one user (suite revoke call and disabled accounts). */
export async function revokeSessionsForUser(db: Database, userId: string): Promise<void> {
  await db.delete(session).where(eq(session.userId, userId));
}
