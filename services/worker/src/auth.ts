import { NextFunction, Request, Response } from "express";
import jwt, { JwtPayload, SignOptions } from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { pool } from "./db.js";

export type UserRole = "user" | "reviewer";

type AuthUser = {
  id: string;
  email: string;
  role: UserRole;
  name: string;
};

type AuthTokenPayload = JwtPayload & {
  sub: string;
  id: string;
  email: string;
  role: UserRole;
  name: string;
};

type LoginResult = {
  accessToken: string;
  accessTokenExpiresIn: NonNullable<SignOptions["expiresIn"]>;
  refreshToken: string;
  user: AuthUser;
};

type LoginFailure = {
  error: "invalid_credentials" | "account_locked";
  retryAfterSeconds?: number;
};

type LoginResponse =
  | { success: true; data: LoginResult }
  | { success: false; failure: LoginFailure };

const JWT_SECRET = process.env.JWT_SECRET ?? "change-me-in-production";
const ACCESS_TOKEN_EXPIRY = (process.env.JWT_EXPIRY ?? "15m") as NonNullable<SignOptions["expiresIn"]>;
const parsedRefreshTokenDays = Number(process.env.REFRESH_TOKEN_DAYS ?? 7);
const parsedSaltRounds = Number(process.env.PASSWORD_SALT_ROUNDS ?? 10);
const REFRESH_TOKEN_DAYS = Number.isFinite(parsedRefreshTokenDays) && parsedRefreshTokenDays > 0
  ? parsedRefreshTokenDays
  : 7;
const PASSWORD_SALT_ROUNDS = Number.isFinite(parsedSaltRounds) && parsedSaltRounds >= 8
  ? parsedSaltRounds
  : 10;

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  role: UserRole;
  name: string;
  failed_login_count: number;
  locked_until: string | null;
};

const parsedMaxFailedLogins = Number(process.env.MAX_FAILED_LOGINS ?? 5);
const parsedLockoutMinutes = Number(process.env.LOCKOUT_MINUTES ?? 15);
const MAX_FAILED_LOGINS = Number.isFinite(parsedMaxFailedLogins) && parsedMaxFailedLogins >= 3
  ? parsedMaxFailedLogins
  : 5;
const LOCKOUT_MINUTES = Number.isFinite(parsedLockoutMinutes) && parsedLockoutMinutes >= 1
  ? parsedLockoutMinutes
  : 15;

function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function buildAccessToken(user: AuthUser): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    id: user.id,
    email: user.email,
    role: user.role,
    name: user.name
  };

  return jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TOKEN_EXPIRY });
}

async function createRefreshToken(userId: string): Promise<string> {
  const token = `${randomUUID()}.${randomBytes(24).toString("hex")}`;
  const tokenHash = hashRefreshToken(token);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);

  await pool.query(
    `
      INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
      VALUES ($1, $2, $3, $4)
    `,
    [randomUUID(), userId, tokenHash, expiresAt.toISOString()]
  );

  return token;
}

function mapUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    name: row.name
  };
}

function getBearerToken(headerValue?: string): string | null {
  if (!headerValue) {
    return null;
  }

  const [scheme, token] = headerValue.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return null;
  }

  return token;
}

export async function initializeAuthData(): Promise<void> {
  const demoUsers: Array<{ email: string; password: string; role: UserRole; name: string }> = [
    {
      email: process.env.DEMO_REVIEWER_EMAIL ?? "reviewer@demo.local",
      password: process.env.DEMO_REVIEWER_PASSWORD ?? "reviewer123",
      role: "reviewer",
      name: "Demo Reviewer"
    },
    {
      email: process.env.DEMO_USER_EMAIL ?? "user@demo.local",
      password: process.env.DEMO_USER_PASSWORD ?? "user123",
      role: "user",
      name: "Demo User"
    }
  ];

  for (const demoUser of demoUsers) {
    const passwordHash = await bcrypt.hash(demoUser.password, PASSWORD_SALT_ROUNDS);
    await pool.query(
      `
        INSERT INTO users (id, email, password_hash, role, name)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (email)
        DO UPDATE
        SET password_hash = EXCLUDED.password_hash,
            role = EXCLUDED.role,
            name = EXCLUDED.name,
            updated_at = NOW()
      `,
      [randomUUID(), demoUser.email, passwordHash, demoUser.role, demoUser.name]
    );
  }
}

export async function login(email: string, password: string): Promise<LoginResponse> {
  const result = await pool.query<UserRow>(
    `
      SELECT id, email, password_hash, role, name, failed_login_count, locked_until
      FROM users
      WHERE LOWER(email) = LOWER($1)
      LIMIT 1
    `,
    [email]
  );

  if (result.rowCount === 0) {
    return { success: false, failure: { error: "invalid_credentials" } };
  }

  const matched = result.rows[0];
  const now = new Date();
  const lockedUntil = matched.locked_until ? new Date(matched.locked_until) : null;
  if (lockedUntil && lockedUntil > now) {
    const retryAfterSeconds = Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000));
    return { success: false, failure: { error: "account_locked", retryAfterSeconds } };
  }

  const passwordMatches = await bcrypt.compare(password, matched.password_hash);
  if (!passwordMatches) {
    const newFailedCount = (matched.failed_login_count ?? 0) + 1;
    if (newFailedCount >= MAX_FAILED_LOGINS) {
      await pool.query(
        `
          UPDATE users
          SET failed_login_count = 0,
              last_failed_login_at = NOW(),
              locked_until = NOW() + ($2 * INTERVAL '1 minute'),
              updated_at = NOW()
          WHERE id = $1
        `,
        [matched.id, LOCKOUT_MINUTES]
      );

      return {
        success: false,
        failure: {
          error: "account_locked",
          retryAfterSeconds: LOCKOUT_MINUTES * 60
        }
      };
    }

    await pool.query(
      `
        UPDATE users
        SET failed_login_count = $2,
            last_failed_login_at = NOW(),
            updated_at = NOW()
        WHERE id = $1
      `,
      [matched.id, newFailedCount]
    );

    return { success: false, failure: { error: "invalid_credentials" } };
  }

  await pool.query(
    `
      UPDATE users
      SET failed_login_count = 0,
          last_failed_login_at = NULL,
          locked_until = NULL,
          updated_at = NOW()
      WHERE id = $1
    `,
    [matched.id]
  );

  const user = mapUser(matched);
  const accessToken = buildAccessToken(user);
  const refreshToken = await createRefreshToken(user.id);

  return {
    success: true,
    data: {
      accessToken,
      accessTokenExpiresIn: ACCESS_TOKEN_EXPIRY,
      refreshToken,
      user
    }
  };
}

export async function refreshAccessToken(refreshToken: string): Promise<LoginResult | null> {
  const tokenHash = hashRefreshToken(refreshToken);
  const result = await pool.query<UserRow & { token_id: string }>(
    `
      SELECT u.id, u.email, u.password_hash, u.role, u.name, rt.id AS token_id
      FROM refresh_tokens rt
      INNER JOIN users u ON u.id = rt.user_id
      WHERE rt.token_hash = $1
        AND rt.revoked_at IS NULL
        AND rt.expires_at > NOW()
      LIMIT 1
    `,
    [tokenHash]
  );

  if (result.rowCount === 0) {
    return null;
  }

  const record = result.rows[0];
  await pool.query(
    `
      UPDATE refresh_tokens
      SET revoked_at = NOW()
      WHERE id = $1
    `,
    [record.token_id]
  );

  const user = mapUser(record);
  const accessToken = buildAccessToken(user);
  const newRefreshToken = await createRefreshToken(user.id);

  return {
    accessToken,
    accessTokenExpiresIn: ACCESS_TOKEN_EXPIRY,
    refreshToken: newRefreshToken,
    user
  };
}

export async function revokeRefreshToken(refreshToken: string): Promise<void> {
  const tokenHash = hashRefreshToken(refreshToken);
  await pool.query(
    `
      UPDATE refresh_tokens
      SET revoked_at = NOW()
      WHERE token_hash = $1
        AND revoked_at IS NULL
    `,
    [tokenHash]
  );
}

export function decodeAuthHeader(headerValue?: string): AuthTokenPayload | null {
  const token = getBearerToken(headerValue);
  if (!token) {
    return null;
  }

  try {
    return jwt.verify(token, JWT_SECRET) as AuthTokenPayload;
  } catch {
    return null;
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const claims = decodeAuthHeader(req.headers.authorization);
  if (!claims) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }

  req.user = {
    id: claims.id,
    email: claims.email,
    role: claims.role,
    name: claims.name
  };

  next();
}

export function requireRole(allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const role = req.user?.role;
    if (!role || !allowedRoles.includes(role)) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    next();
  };
}
