/** Explicit allow-list of user fields that may leave the server (never the password hash). */
export function publicUser(u: {
  id: string;
  username: string;
  email: string;
  role: string;
  timezone: string;
  createdAt: Date;
}) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    role: u.role,
    timezone: u.timezone,
    createdAt: u.createdAt.toISOString(),
  };
}
