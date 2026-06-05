import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  // Only apply proxy to /api routes
  if (request.nextUrl.pathname.startsWith('/api/')) {
    // Read the backend URL dynamically at runtime
    // We check NEXT_PUBLIC_API_URL first for backward compatibility, but generic BACKEND_URL is preferred.
    const backendUrl = process.env.BACKEND_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';
    
    // Construct the destination URL
    const targetUrl = new URL(request.nextUrl.pathname + request.nextUrl.search, backendUrl);
    
    // Rewrite proxies the request transparently to the backend
    return NextResponse.rewrite(targetUrl);
  }
}

// Ensure the middleware only runs for /api paths to optimize performance
export const config = {
  matcher: '/api/:path*',
};
