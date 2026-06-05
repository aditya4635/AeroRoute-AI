import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  // Only proxy /api routes
  if (request.nextUrl.pathname.startsWith('/api/')) {
    // Get the backend URL from environment variables
    const backendUrl = process.env.BACKEND_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';
    
    // Construct the destination URL
    const targetUrl = new URL(request.nextUrl.pathname + request.nextUrl.search, backendUrl);
    
    // Proxy the request
    return NextResponse.rewrite(targetUrl);
  }
}

// Only run this middleware for /api paths
export const config = {
  matcher: '/api/:path*',
};
