import * as routeService from '@/domains/route';
import { clearRouteCache } from '@/lib/profile-service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { NextResponse } from 'next/server';

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'routes', 'canEdit');
    if (permissionDenied) return permissionDenied;

    const { id } = await params;

    if (!id) {
      return NextResponse.json({ error: 'Route ID is required' }, { status: 400 });
    }

    const updatedRouteData = await request.json();

    if (updatedRouteData.stops) {
      const stopsValidation = routeService.validateRouteStops(updatedRouteData.stops);
      if (!stopsValidation.valid) {
        return NextResponse.json({ error: stopsValidation.error }, { status: 400 });
      }
    }

    // F-FE-02: Only recompute totalStops when stops array is explicitly supplied on partial update
    const updated: Record<string, any> = {
      ...updatedRouteData,
      updatedAt: new Date().toISOString(),
    };
    if (Array.isArray(updatedRouteData.stops)) {
      updated.totalStops = updatedRouteData.stops.length;
    }

    const success = await routeService.update(id, updated);

    if (!success) {
      return NextResponse.json({ error: 'Route not found or update failed' }, { status: 404 });
    }

    clearRouteCache(id);
    routeService.invalidateRouteCache(id);
    routeService.invalidateRouteCache();

    return NextResponse.json(updated);
  } catch (error) {
    console.error('Error updating route:', error);
    return NextResponse.json({ error: 'Failed to update route' }, { status: 500 });
  }
}
