import { isLikelyValidEmail } from "@/lib/utils";

export interface PickedContact {
  name?: string;
  emails: string[];
  phones: string[];
}

/** A picker failure that keeps the browser's own error name (for example SecurityError). */
export class ContactPickerError extends Error {
  reason: string;
  constructor(reason: string) {
    super("Couldn't open your contacts.");
    this.name = "ContactPickerError";
    this.reason = reason;
  }
}

export function isContactPickerSupported(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;
  return "contacts" in navigator && "ContactsManager" in window;
}

/** Shared duplicate key for emails: trimmed and lowercased. */
export function emailKey(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

// Android often returns one number several times in different formats, e.g.
// "(760) 219-5213", "760-219-5213" and "+1 760-219-5213". Compare on digits only
// so the same number counts once.
export function phoneKey(raw: string | null | undefined): string {
  let digits = (raw ?? "").replace(/[^0-9]/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    digits = digits.slice(1);
  }
  return digits;
}

/**
 * Find a saved person who is the same as this one: email first, then phone.
 * Returns the first match, so two matching rows never cause an error.
 */
export function findExistingRecipient<T extends { email: string | null; phone: string | null }>(
  rows: T[],
  target: { email?: string | null; phone?: string | null },
): T | null {
  const ek = emailKey(target.email);
  if (ek) {
    const byEmail = rows.find((r) => emailKey(r.email) === ek);
    if (byEmail) return byEmail;
  }
  const pk = phoneKey(target.phone);
  if (pk) {
    const byPhone = rows.find((r) => phoneKey(r.phone) === pk);
    if (byPhone) return byPhone;
  }
  return null;
}

/** First email that looks complete and first phone that has digits. */
export function firstUsable(picked: Pick<PickedContact, "emails" | "phones">): { email: string; phone: string } {
  const email = picked.emails.find((e) => isLikelyValidEmail(e)) ?? "";
  const phone = picked.phones.find((p) => phoneKey(p).length > 0) ?? "";
  return { email, phone };
}

function normalizeList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const v = raw.trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

function normalizePhones(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const v = raw.trim();
    if (!v) continue;
    const key = phoneKey(v);
    if (!key) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizePicked(c: any): PickedContact {
  const name = (Array.isArray(c?.name) ? c.name.find((n: unknown) => typeof n === "string" && n.trim()) : undefined)?.trim() || undefined;
  return { name, emails: normalizeList(c?.email), phones: normalizePhones(c?.tel) };
}

function isCancel(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "AbortError" || /cancel/i.test(err.message);
}

function errorReason(err: unknown): string {
  if (err instanceof Error) return err.name && err.name !== "Error" ? err.name : err.message || "Error";
  return typeof err === "string" ? err : "UnknownError";
}

async function select(multiple: boolean): Promise<PickedContact[] | null> {
  if (!isContactPickerSupported()) {
    throw new ContactPickerError("NotSupported");
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const results = await (navigator as any).contacts.select(["name", "email", "tel"], { multiple });
    if (!results || results.length === 0) return null;
    return (results as unknown[]).map(normalizePicked);
  } catch (err: unknown) {
    // User dismiss/cancel varies by browser — treat AbortError as cancel.
    if (isCancel(err)) return null;
    console.error("Contact picker failed:", err);
    throw new ContactPickerError(errorReason(err));
  }
}

export async function pickContact(): Promise<PickedContact | null> {
  const list = await select(false);
  return list ? list[0] : null;
}

export async function pickContacts(): Promise<PickedContact[] | null> {
  return select(true);
}

export function pickerErrorReason(err: unknown): string {
  if (err instanceof ContactPickerError) return err.reason;
  return errorReason(err);
}
