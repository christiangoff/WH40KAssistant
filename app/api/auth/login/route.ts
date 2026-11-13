import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import getDb from "@/lib/db";
import { createSession, SESSION_COOKIE, COOKIE_OPTIONS } from "@/lib/auth";
import { clearLoginFailures, clientIp, loginRetryAfter, recordLoginFailure } from "@/lib/loginThrottle";

export async function POST(request: NextRequest) {
  try {
    const { username, password } = await request.json();
    if (!username || !password) {
      return NextResponse.json({ error: "Username and password required" }, { status: 400 });
    }

    const name = String(username).trim();
    const ip = clientIp(request.headers);
    const retryAfter = loginRetryAfter(name, ip);
    if (retryAfter > 0) {
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${Math.ceil(retryAfter / 60)} minute(s).` },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const db = getDb();
    const user = db
      .prepare("SELECT * FROM users WHERE username = ?")
      .get(name) as { id: number; password_hash: string; username: string; role: string } | undefined;

    if (!user || !(await bcrypt.compare(String(password), user.password_hash))) {
      recordLoginFailure(name, ip);
      return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
    }

    clearLoginFailures(name);
    const token = createSession(user.id);
    const response = NextResponse.json({ id: user.id, username: user.username, role: user.role });
    response.cookies.set(SESSION_COOKIE, token, COOKIE_OPTIONS);
    return response;
  } catch (error) {
    console.error("POST /api/auth/login error:", error);
    return NextResponse.json({ error: "Login failed" }, { status: 500 });
  }
}
