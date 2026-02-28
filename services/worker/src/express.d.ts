import { UserRole } from "./auth";

declare global {
  namespace Express {
    interface UserProfile {
      id: string;
      email: string;
      role: UserRole;
      name: string;
    }

    interface Request {
      user?: UserProfile;
    }
  }
}

export {};
