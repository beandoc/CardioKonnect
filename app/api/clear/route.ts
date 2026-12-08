import { NextResponse } from 'next/server'

export async function GET() {
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json(
      { success: false, error: 'Endpoint disabled in production.' },
      { status: 403 }
    )
  }
  console.log('[API /clear] Clear endpoint triggered — server clears nothing. Client handles localStorage.')
  return NextResponse.json({
    success: true,
    message: 'Clear signal received. Client will clear its local data.'
  })
}
