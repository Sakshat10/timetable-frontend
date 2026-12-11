/**
 * How an administrator is named on screen. An administrator who registered with the school's registration code gave only an email and a
 * password (`name` is null), so the email stands in: never an invented name.
 */
export function adminDisplayName(admin: { name: string | null; email: string }): string {
  return admin.name && admin.name.trim() !== "" ? admin.name : admin.email;
}
