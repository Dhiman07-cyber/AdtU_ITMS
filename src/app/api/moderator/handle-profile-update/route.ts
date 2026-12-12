import { processProfileUpdate } from '@/app/api/driver/handle-profile-update/route';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { HandleProfileUpdateSchema } from '@/lib/security/validation-schemas';

/**
 * POST /api/moderator/handle-profile-update
 * 
 * Moderator/Admin workbench endpoint for handling student profile updates.
 * Stored and resolved 100% in PostgreSQL (Zero Firestore).
 */
export const POST = withSecurity(
  async (request, { auth, body }) => {
    const { requestId, action } = body as any;
    const role = (auth as any).role || 'moderator';
    return processProfileUpdate(requestId, action, auth.uid, role);
  },
  {
    requiredRoles: ['moderator', 'admin'],
    schema: HandleProfileUpdateSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);
